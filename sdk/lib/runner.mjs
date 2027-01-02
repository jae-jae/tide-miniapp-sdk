import fs from 'node:fs';
import path from 'node:path';
import { launchHeadlessChrome } from './chrome.mjs';
import { startSimulatorServer } from './dev-server.mjs';
import { chromeArgsFor, describeOriginMap, routeChrome } from './origin-map.mjs';
import { SCREEN_SIZES } from './screen-size.mjs';
import { summarizeImages } from './images-report.mjs';
import { checkSteps, matchesWhen } from './steps.mjs';

const KEY_DEFS = {
  Enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  Escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  Tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  Space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  ' ': { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
};

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function evalInSession(client, sessionId, expression, contextId = undefined) {
  const params = {
    expression,
    awaitPromise: true,
    returnByValue: true,
  };
  if (contextId !== undefined) params.contextId = contextId;
  const res = await client.send('Runtime.evaluate', params, sessionId);
  if (res.exceptionDetails) {
    const desc =
      res.exceptionDetails.exception?.description ||
      res.exceptionDetails.text ||
      'Evaluation failed';
    throw new Error(desc);
  }
  return res.result?.value;
}

async function dispatchMouseTap(client, shellSessionId, x, y) {
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, shellSessionId);
  await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, shellSessionId);
  await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, shellSessionId);
}

/** Wide enough for the phone beside the log, high enough for the phone and what Chrome takes from the height of a window. */
const windowFor = size => `${Math.max(1280, size.width + 456)},${Math.max(1024, size.height + 200)}`;

export async function runStepsCommand({ dir, stepsFile, outDir, dark = false, lang = undefined, size = SCREEN_SIZES.default, profileDir = undefined, testOriginMap = null, net = 'node' } = {}) {
  if (!fs.existsSync(stepsFile)) {
    throw new Error(`Steps file not found: ${stepsFile}`);
  }
  const checkedSteps = checkSteps(fs.readFileSync(stepsFile));
  if (!checkedSteps.ok) {
    throw new Error(checkedSteps.errors.map(e => e.message).join('\n'));
  }
  const { allowErrors, steps } = checkedSteps;

  fs.mkdirSync(outDir, { recursive: true });

  const startedAt = new Date().toISOString();
  const startTime = Date.now();
  const srv = await startSimulatorServer({
    dir,
    port: 0,
    dark,
    lang,
    watchFiles: false,
    devMode: false,
    headless: true,
    profileDir,
    testOriginMap,
    size,
    net,
  });
  const cdpErrors = [];
  let chrome = null;
  let aborted = false;

  const onSignal = () => {
    aborted = true;
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  process.once('SIGHUP', onSignal);

  const stepResults = [];
  let allStepsPassed = true;
  let images = { total: 0, loaded: 0, pending: 0, failed: 0, failures: [] };

  try {
    chrome = await launchHeadlessChrome({ windowSize: windowFor(size), extraArgs: chromeArgsFor(testOriginMap) });
    await routeChrome(chrome, testOriginMap);
    const { targetId } = await chrome.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId: shellSessionId } = await chrome.send('Target.attachToTarget', {
      targetId,
      flatten: true,
    });

    let appSessionId = null;
    let appContextId = undefined;

    const attachListener = chrome.on('Target.attachedToTarget', async params => {
      const info = params.targetInfo || {};
      // Not a worker of the mini app, which has the same origin.
      if (info.type === 'iframe' && (info.url?.startsWith(srv.appOrigin) || !appSessionId)) {
        appSessionId = params.sessionId;
        appContextId = undefined;
        await chrome.send('Runtime.enable', {}, appSessionId).catch(() => {});
        await chrome.send('Log.enable', {}, appSessionId).catch(() => {});
      }
    });

    const ctxCreatedListener = chrome.on('Runtime.executionContextCreated', (params, sid) => {
      const ctx = params.context;
      if (!ctx) return;
      if (ctx.origin === srv.appOrigin && ctx.auxData?.isDefault) {
        appSessionId = sid;
        appContextId = ctx.id;
      }
    });

    const ctxDestroyedListener = chrome.on('Runtime.executionContextDestroyed', (params, sid) => {
      if (sid === appSessionId && params.executionContextId === appContextId) {
        appContextId = undefined;
      }
    });

    const exceptionListener = chrome.on('Runtime.exceptionThrown', (params, sid) => {
      if (sid !== appSessionId && sid !== shellSessionId) return;
      const d = params.exceptionDetails;
      const isApp = (sid === appSessionId && (appContextId === undefined || d?.executionContextId === appContextId));
      const msg = d?.exception?.description || d?.text || 'Uncaught exception';
      cdpErrors.push({ at: new Date().toISOString(), source: isApp ? 'app' : 'shell', message: msg });
    });

    const logListener = chrome.on('Log.entryAdded', (params, sid) => {
      if (sid !== appSessionId && sid !== shellSessionId) return;
      if (params.entry?.level === 'error') {
        cdpErrors.push({ at: new Date().toISOString(), source: 'browser-log', message: params.entry.text || 'Browser error' });
      }
    });

    await chrome.send('Page.enable', {}, shellSessionId);
    await chrome.send('Runtime.enable', {}, shellSessionId);
    await chrome.send('Log.enable', {}, shellSessionId);
    await chrome.send('Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
    }, shellSessionId);

    await chrome.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }],
    }, shellSessionId);

    await chrome.send('Page.navigate', { url: `${srv.shellOrigin}/` }, shellSessionId);

    // Wait for simulator connection and app iframe execution context
    const bootDeadline = Date.now() + 15_000;
    while (Date.now() < bootDeadline) {
      if (aborted) throw new Error('Aborted by signal');
      const ready = await evalInSession(chrome, shellSessionId, 'Boolean(window.__tideSimConnected)').catch(() => false);
      if (ready && appSessionId) {
        const docReady = await evalInSession(chrome, appSessionId, 'document.readyState !== "loading"', appContextId).catch(() => false);
        if (docReady) break;
      }
      await sleep(80);
    }
    if (!appSessionId) {
      throw new Error('Timed out waiting for mini app iframe to initialize.');
    }

    const evalApp = expr => evalInSession(chrome, appSessionId, expr, appContextId);

    async function findInSession(sessionId, contextId, { selector, text, index = 0, timeout = 10_000, scrollIntoView = true }) {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        if (aborted) throw new Error('Aborted by signal');
        const found = await evalInSession(chrome, sessionId, `(() => {
          const selector = ${JSON.stringify(selector ?? null)};
          const text = ${JSON.stringify(text ?? null)};
          const idx = ${JSON.stringify(index)};
          const shouldScroll = ${JSON.stringify(scrollIntoView)};
          const isVisible = el => {
            if (!el) return false;
            const st = getComputedStyle(el);
            if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          };
          let target = null;
          if (selector) {
            const list = [...document.querySelectorAll(selector)].filter(isVisible);
            target = list[idx] || null;
          } else if (text !== null) {
            const candidates = [...document.querySelectorAll('button, a, [role="button"], input[type="submit"], [data-open], [data-tab], [data-ep], .chip, .card, *')].filter(isVisible);
            const exact = candidates.filter(el => (el.innerText || el.textContent || '').trim() === text);
            const pool = exact.length ? exact : candidates.filter(el => (el.innerText || el.textContent || '').includes(text));
            // Prefer deepest/smallest matching element
            pool.sort((a, b) => {
              const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
              return (ra.width * ra.height) - (rb.width * rb.height);
            });
            target = pool[idx] || pool[0] || null;
          }
          if (!target) return null;
          if (shouldScroll) {
            target.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
          }
          const r = target.getBoundingClientRect();
          return { left: r.left, top: r.top, width: r.width, height: r.height };
        })()`, contextId);
        if (found) return found;
        await sleep(100);
      }
      throw new Error(`Element not found (${selector ? `selector="${selector}"` : `text="${text}"`}) within ${timeout}ms`);
    }

    async function getIframeRect() {
      return evalInSession(chrome, shellSessionId, `(() => {
        const r = document.getElementById('app-frame').getBoundingClientRect();
        return { left: r.left, top: r.top, width: r.width, height: r.height };
      })()`);
    }

    let playerEventCursor = 0;

    for (let i = 0; i < steps.length; i++) {
      if (aborted) throw new Error('Aborted by signal');
      const step = steps[i];
      if (step.when) {
        const cond = matchesWhen(step.when, {
          lang: srv.getState().locale,
          theme: dark ? 'dark' : 'light',
          size,
        });
        if (!cond.matched) {
          stepResults.push({ index: i, action: step.action, ok: true, skipped: true, reason: cond.reason, durationMs: 0 });
          continue;
        }
      }
      const stepStart = Date.now();
      const record = { index: i, action: step.action, ok: true };

      try {
        if (step.action === 'tap') {
          playerEventCursor = srv.getState().playerEvents.length;
          const selector = step.selector ?? (typeof step.value === 'string' ? step.value : undefined);
          const text = step.text;
          const timeout = step.timeout ?? 10_000;
          const idx = step.index ?? 0;

          if (step.shell) {
            const rect = await findInSession(shellSessionId, undefined, { selector, text, index: idx, timeout });
            await dispatchMouseTap(chrome, shellSessionId, rect.left + rect.width / 2, rect.top + rect.height / 2);
          } else {
            const rect = await findInSession(appSessionId, appContextId, { selector, text, index: idx, timeout });
            const frame = await getIframeRect();
            const x = frame.left + rect.left + rect.width / 2;
            const y = frame.top + rect.top + rect.height / 2;
            await dispatchMouseTap(chrome, shellSessionId, x, y);
          }
          await sleep(120);
        } else if (step.action === 'player') {
          playerEventCursor = srv.getState().playerEvents.length;
          const btn = step.value || step.button;
          const selector = `[data-testid="player-${btn}"]`;
          const rect = await findInSession(shellSessionId, undefined, { selector, timeout: step.timeout ?? 10_000 });
          await dispatchMouseTap(chrome, shellSessionId, rect.left + rect.width / 2, rect.top + rect.height / 2);
          await sleep(120);
        } else if (step.action === 'type') {
          const text = step.text ?? (typeof step.value === 'string' ? step.value : '');
          if (step.selector) {
            const rect = await findInSession(appSessionId, appContextId, { selector: step.selector, timeout: step.timeout ?? 10_000 });
            const frame = await getIframeRect();
            await dispatchMouseTap(chrome, shellSessionId, frame.left + rect.left + rect.width / 2, frame.top + rect.top + rect.height / 2);
            await sleep(60);
          }
          await chrome.send('Input.insertText', { text }, shellSessionId);
          await sleep(80);
        } else if (step.action === 'press') {
          const keyName = step.key ?? step.value ?? 'Enter';
          const def = KEY_DEFS[keyName] || {
            key: keyName,
            code: keyName.length === 1 ? `Key${keyName.toUpperCase()}` : keyName,
            keyCode: keyName.length === 1 ? keyName.toUpperCase().charCodeAt(0) : 0,
            text: keyName.length === 1 ? keyName : undefined,
          };
          // One keyDown that carries its text. Sent as rawKeyDown and char to the outer page instead, every later
          // tap took 5 s and videos did not start.
          const keyEvent = {
            key: def.key,
            code: def.code,
            windowsVirtualKeyCode: def.keyCode,
            nativeVirtualKeyCode: def.keyCode,
          };
          await chrome.send('Input.dispatchKeyEvent', {
            ...keyEvent,
            type: def.text ? 'keyDown' : 'rawKeyDown',
            ...(def.text ? { text: def.text, unmodifiedText: def.text } : {}),
          }, appSessionId);
          await chrome.send('Input.dispatchKeyEvent', { ...keyEvent, type: 'keyUp' }, appSessionId);
          await sleep(80);
        } else if (step.action === 'scroll') {
          const deltaX = Number(step.x ?? 0);
          const deltaY = Number(step.y ?? 300);
          const frame = await getIframeRect();
          let x = frame.left + frame.width / 2;
          let y = frame.top + frame.height / 2;
          if (step.selector) {
            const rect = await findInSession(appSessionId, appContextId, { selector: step.selector, timeout: step.timeout ?? 10_000 });
            x = frame.left + rect.left + rect.width / 2;
            y = frame.top + rect.top + rect.height / 2;
          }
          await chrome.send('Input.dispatchMouseEvent', {
            type: 'mouseWheel',
            x,
            y,
            deltaX,
            deltaY,
          }, shellSessionId);
          await sleep(150);
        } else if (step.action === 'wait') {
          if (typeof step.value === 'number' || typeof step.ms === 'number') {
            await sleep(step.ms ?? step.value);
          } else if (step.player || step.state) {
            const desired = step.player ?? step.state;
            const desiredIndex = step.episodeIndex;
            const timeout = step.timeout ?? 35_000;
            const deadline = Date.now() + timeout;
            let matched = false;
            while (Date.now() < deadline) {
              if (aborted) throw new Error('Aborted by signal');
              const events = srv.getState().playerEvents.slice(playerEventCursor);
              for (const ev of events) {
                playerEventCursor++;
                if (ev.state === desired && (desiredIndex === undefined || ev.index === desiredIndex)) {
                  matched = true;
                  record.playerEvent = ev;
                  break;
                }
                if (ev.state === 'failed' && desired !== 'failed') {
                  throw new Error(`Player failed while waiting for "${desired}": ${ev.message || 'unknown error'}`);
                }
              }
              if (matched) break;
              await sleep(120);
            }
            if (!matched) {
              throw new Error(`Timed out waiting for player state "${desired}" after ${timeout}ms`);
            }
          } else if (step.selector || typeof step.value === 'string' || step.text) {
            const selector = step.selector ?? (typeof step.value === 'string' ? step.value : undefined);
            await findInSession(appSessionId, appContextId, { selector, text: step.text, timeout: step.timeout ?? 15_000, scrollIntoView: false });
          } else {
            throw new Error(`Invalid wait step: ${JSON.stringify(step)}`);
          }
        } else if (step.action === 'screenshot') {
          const rawName = String(step.name ?? step.value ?? `step-${i + 1}`);
          const safeName = rawName.replace(/[^a-zA-Z0-9._-]/g, '_');
          const fileName = safeName.endsWith('.png') ? safeName : `${safeName}.png`;
          const clip = await evalInSession(chrome, shellSessionId, `(() => {
            const el = document.getElementById('phone-frame');
            const r = el.getBoundingClientRect();
            return { x: r.left + window.scrollX, y: r.top + window.scrollY, width: r.width, height: r.height, scale: 1 };
          })()`);
          const shot = await chrome.send('Page.captureScreenshot', { format: 'png', clip }, shellSessionId);
          const outPath = path.join(outDir, fileName);
          fs.writeFileSync(outPath, Buffer.from(shot.data, 'base64'));
          record.file = outPath;
        } else if (step.action === 'eval') {
          const expr = step.expression ?? step.value;
          record.result = await evalApp(expr);
        } else if (step.action === 'expect') {
          const least = step.countMin ?? 1;
          const count = `[...document.querySelectorAll(${JSON.stringify(step.selector)})].filter(n => n.getClientRects().length).length`;
          const expr = step.expression ?? step.value
            ?? (step.selector ? `${count} >= ${least}` : step.text ? `document.body.innerText.includes(${JSON.stringify(step.text)})` : undefined);
          if (expr === undefined) throw new Error(`Invalid expect step: ${JSON.stringify(step)}`);
          // The page may still be drawing: give it a moment before calling it a failure.
          const deadline = Date.now() + (step.timeout ?? 5_000);
          let val = await evalApp(expr);
          while (!val && Date.now() < deadline) {
            await sleep(100);
            val = await evalApp(expr);
          }
          record.result = val;
          if (!val) {
            throw new Error(step.message || `Expectation falsy: ${expr}`);
          }
        } else if (step.action === 'login') {
          if (typeof step.value !== 'boolean') throw new Error('A login step is true or false: { "login": true }');
          srv.setNextLogin(step.value);
        } else if (step.action === 'saveImage') {
          if (typeof step.value !== 'boolean') throw new Error('A saveImage step is true or false: { "saveImage": true }');
          srv.setSaveImage(step.value);
        } else if (step.action === 'translation') {
          srv.setTranslation(step);
        } else if (step.action === 'page') {
          if (step.value !== 'close') throw new Error('A page step closes the page: { "page": "close" }. tide.openPage opens it without asking the user.');
          const rect = await findInSession(shellSessionId, undefined, { selector: `[data-testid="page-${step.value}"]`, timeout: step.timeout ?? 10_000 });
          await dispatchMouseTap(chrome, shellSessionId, rect.left + rect.width / 2, rect.top + rect.height / 2);
          await sleep(120);
        } else if (step.action === 'embed') {
          const view = { selector: '[data-testid="embed-view"]', timeout: step.timeout ?? 10_000 };
          if (step.value === 'tap') {
            const rect = await findInSession(shellSessionId, undefined, view);
            await dispatchMouseTap(chrome, shellSessionId, rect.left + rect.width * (step.x ?? 0.5), rect.top + rect.height * (step.y ?? 0.5));
          } else if (step.url || ['page', 'failed', 'ready'].includes(step.state) || typeof step.overlay === 'boolean') {
            const problem = await evalInSession(chrome, shellSessionId, `window.__tideSimEmbed(${JSON.stringify({ url: step.url, state: step.state, overlay: step.overlay })})`);
            if (problem) throw new Error(problem);
          } else {
            throw new Error('An embed step is "tap", { "url": "https://…" }, { "state": "ready" | "page" | "failed" } or { "overlay": true | false }: { "embed": "tap" }');
          }
          await sleep(120);
        } else if (step.action === 'resume') {
          const away = Number(step.away ?? (typeof step.value === 'number' ? step.value : 600_000));
          if (!Number.isFinite(away) || away < 0) {
            throw new Error(`Invalid resume away duration: ${String(step.away ?? step.value)}`);
          }
          await evalApp(`window.__tideReceive?.('resume', { away: ${away} })`);
          record.away = away;
          await sleep(120);
        } else {
          throw new Error(`Unsupported step action: ${step.action}`);
        }
      } catch (err) {
        record.ok = false;
        record.error = err.message || String(err);
        allStepsPassed = false;
        record.durationMs = Date.now() - stepStart;
        stepResults.push(record);
        break;
      }

      record.durationMs = Date.now() - stepStart;
      stepResults.push(record);
    }

    if (appSessionId && !aborted) {
      const imgRecords = await evalApp(`(() => [...document.querySelectorAll('img')].map(img => ({
        src: img.currentSrc || img.getAttribute('src') || '',
        complete: img.complete,
        naturalWidth: img.naturalWidth,
      })))()`).catch(() => null);
      if (Array.isArray(imgRecords)) {
        images = summarizeImages(imgRecords, srv.appOrigin);
      }
    }

    attachListener();
    ctxCreatedListener();
    ctxDestroyedListener();
    exceptionListener();
    logListener();
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    process.off('SIGHUP', onSignal);
    if (chrome) {
      await chrome.close().catch(() => {});
    }
    await srv.close().catch(() => {});
  }

  const state = srv.getState();
  const pageErrors = [
    ...cdpErrors,
    ...state.logs.filter(l => l.level === 'error' && l.category !== 'call'),
  ];
  const ok = allStepsPassed && (allowErrors || pageErrors.length === 0) && !aborted;

  const report = {
    ok,
    theme: dark ? 'dark' : 'light',
    lang: state.locale,
    size: { width: size.width, height: size.height },
    // Not the real site: where the requests went instead.
    mocked: testOriginMap,
    net,
    allowErrors,
    app: {
      id: state.manifest?.id || '',
      name: state.manifest?.name || '',
      version: state.manifest?.version || '',
    },
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - startTime,
    steps: stepResults,
    calls: state.calls,
    verificationCalls: state.verificationCalls,
    blockedCalls: state.blockedCalls,
    simulatedPages: state.simulatedPages,
    simulatedEmbeds: state.simulatedEmbeds,
    simulatedTranslations: state.simulatedTranslations,
    simulatedSavedImages: state.simulatedSavedImages,
    playerEvents: state.playerEvents,
    media: state.media,
    images,
    errors: pageErrors,
    logs: state.logs,
  };

  const reportPath = path.join(outDir, 'report.json');
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8');

  const skippedCount = stepResults.filter(s => s.skipped).length;
  const passedCount = stepResults.filter(s => s.ok && !s.skipped).length;
  const stepSummary = skippedCount > 0
    ? `${passedCount}/${steps.length} steps (${skippedCount} skipped)`
    : `${passedCount}/${steps.length} steps`;
  const screen = size === SCREEN_SIZES.default ? '' : `, ${size.width}×${size.height}`;
  console.log(`Run [${report.theme}${screen}] ${ok ? 'PASSED' : 'FAILED'}${testOriginMap ? ' with mock data' : ''}${net === 'system' ? ' through the network of macOS' : ''}: ${stepSummary}, ${pageErrors.length} error(s)${allowErrors ? ' (allowErrors)' : ''}, ${state.verificationCalls} fetch call(s) returned verification. Report: ${reportPath}`);
  if (images.failed > 0 || images.pending > 0) {
    const sample = images.failures.length > 0
      ? ` (${images.failures.slice(0, 3).map(f => `${f.host}${f.path}`).join(', ')})`
      : '';
    console.log(`  Images: ${images.loaded}/${images.total} loaded, ${images.pending} pending, ${images.failed} failed${sample}`);
  }
  if (testOriginMap) console.log(`  Mock data: ${describeOriginMap(testOriginMap)}. This run says nothing about the real site.`);
  if (state.blockedCalls) {
    console.log(`  ${state.blockedCalls} fetch call(s) got a plain 403 or 503 from Cloudflare (\`blockedCalls\` in the report):`);
    for (const message of new Set(state.logs.filter(l => l.category === 'call' && l.message.includes('through Cloudflare')).map(l => l.message))) console.log(`    ${message}`);
  }
  if (state.simulatedPages) console.log(`  ${state.simulatedPages} page(s) of tide.openPage were simulated: no site was opened. Try them on the phone.`);
  if (state.simulatedEmbeds) console.log(`  ${state.simulatedEmbeds} page(s) of tide.embed were simulated: no site was opened. Whether \`content\` finds the right part shows only on the phone.`);
  if (state.simulatedTranslations) console.log(`  ${state.simulatedTranslations} call(s) of tide.translate were simulated: texts are only marked, such as "[zh-Hans] …". Real translations show only on the phone.`);
  if (state.simulatedSavedImages) console.log(`  ${state.simulatedSavedImages} image(s) of tide.saveImage were simulated: verified download, not written to Photos.`);
  if (!ok) {
    for (const s of stepResults.filter(x => !x.ok)) {
      console.error(`  Step #${s.index + 1} (${s.action}) failed: ${s.error}`);
    }
    if (!allowErrors) {
      for (const e of pageErrors) {
        console.error(`  Page error: ${e.message}`);
      }
    }
  }
  const loginHints = state.logs
    .filter(l => l.category === 'call' && String(l.message).includes('tideapp login'))
    .map(l => l.message);
  if (loginHints.length > 0) {
    for (const hint of new Set(loginHints)) {
      console.log(`  Hint: ${hint}`);
    }
  }
  return ok ? 0 : 1;
}

export async function runThemesCommand({ dir, stepsFile, outDir, themes = ['light'], lang = undefined, size = undefined, profileDir = undefined, testOriginMap = null, net = 'node' } = {}) {
  if (themes.length === 1) {
    return runStepsCommand({ dir, stepsFile, outDir, dark: themes[0] === 'dark', lang, size, profileDir, testOriginMap, net });
  }
  fs.mkdirSync(outDir, { recursive: true });
  const results = {};
  let allOk = true;
  for (const theme of themes) {
    const subOut = path.join(outDir, theme);
    const code = await runStepsCommand({ dir, stepsFile, outDir: subOut, dark: theme === 'dark', lang, size, profileDir, testOriginMap, net });
    if (code !== 0) allOk = false;
    try {
      results[theme] = JSON.parse(fs.readFileSync(path.join(subOut, 'report.json'), 'utf8'));
    } catch {
      results[theme] = { ok: code === 0 };
    }
  }
  const combinedPath = path.join(outDir, 'report.json');
  fs.writeFileSync(combinedPath, JSON.stringify({ ok: allOk, mocked: testOriginMap, net, ...results }, null, 2) + '\n', 'utf8');
  return allOk ? 0 : 1;
}
