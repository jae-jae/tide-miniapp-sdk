(() => {
  'use strict';

  const config = JSON.parse(document.getElementById('sim-config').textContent);
  const $ = id => document.getElementById(id);

  const iframe = $('app-frame');
  const statusBar = $('status-bar');
  const phoneScreen = $('phone-screen');
  const playerDock = $('player-dock');
  const video = $('player-video');
  const playerTitle = $('player-title');
  const playerTime = $('player-time');
  const playerScrubber = $('player-scrubber');
  const playerPlay = $('player-play');
  const playerMute = $('player-mute');
  const playerNext = $('player-next');
  const playerClose = $('player-close');
  const playerLoading = $('player-loading');
  const playerLoadingText = $('player-loading-text');
  const playerCountdown = $('player-countdown');
  const countdownTitle = $('countdown-title');
  const countdownCancel = $('countdown-cancel');
  const countdownNow = $('countdown-now');
  const playerNotice = $('player-notice');
  const playerNoticeTitle = $('player-notice-title');
  const playerNoticeUrl = $('player-notice-url');
  const playerInfoStrip = $('player-info-strip');
  const callsList = $('calls-list');
  const logsList = $('logs-list');
  const callsCount = $('calls-count');
  const logsCount = $('logs-count');
  const loginBanner = $('login-banner');
  const loginBannerUrl = $('login-banner-url');
  const toastBanner = $('toast-banner');

  let dark = Boolean(config.dark);
  let manifest = config.manifest || {};
  let activePort = null;
  let sourceSeq = 0;
  const sourcePending = new Map();
  let lastCallsCount = 0;
  let lastLogsCount = 0;

  // Player state
  let queue = null; // { list, title, titles, index, position, audio, pendingSeek }
  let playRunId = 0;
  let hasStartedPlaying = false;
  let episodeFailed = false;
  let progressTimer = null;
  let countdownTimer = null;
  let countdownRemaining = null;
  let isScrubbing = false;
  let preloaded = new Map(); // index -> { proxyUrl, url, isHls, ... }
  let preloading = new Map(); // index -> Promise
  let currentSourceMeta = null;

  function fmtClock(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
  }

  function showToast(msg) {
    toastBanner.textContent = msg;
    toastBanner.classList.remove('hidden');
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => toastBanner.classList.add('hidden'), 3000);
  }

  function isDarkHex(hex) {
    const m = String(hex || '').match(/^#([0-9a-f]{6})$/i);
    if (!m) return null;
    const n = parseInt(m[1], 16);
    const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    return (0.299 * r + 0.587 * g + 0.114 * b) < 140;
  }

  /** The page's own <meta name="theme-color">, which may change while it runs. */
  let pageColor = null;

  function applyTheme() {
    document.documentElement.classList.toggle('dark', dark);
    iframe.style.colorScheme = dark ? 'dark' : 'light';
    $('btn-theme').textContent = dark ? 'Light Mode' : 'Dark Mode';
    const bg = pageColor || (dark ? manifest.background?.dark : manifest.background?.light);
    if (bg) {
      phoneScreen.style.backgroundColor = bg;
      if (!statusBar.classList.contains('player-open')) {
        statusBar.style.backgroundColor = bg;
        const darkBg = isDarkHex(bg);
        statusBar.style.color = darkBg === null ? '' : (darkBg ? '#f9fafb' : '#111827');
      }
    } else {
      phoneScreen.style.backgroundColor = '';
      if (!statusBar.classList.contains('player-open')) {
        statusBar.style.backgroundColor = '';
        statusBar.style.color = '';
      }
    }
  }

  function renderManifest() {
    $('meta-name').textContent = manifest.name || 'Tide Mini App';
    $('meta-version').textContent = `v${manifest.version || '0.0.0'}`;
    $('meta-id').textContent = manifest.id || '';
    const chips = [];
    for (const h of manifest.hosts || []) chips.push(`host: ${h}`);
    for (const c of manifest.capabilities || []) chips.push(`cap: ${c}`);
    for (const [site, origin] of Object.entries(config.mocked || {})) chips.push(`mock data: ${site} → ${origin}`);
    $('meta-hosts').innerHTML = chips.map(c => `<span class="chip">${escapeHtml(c)}</span>`).join('');
    $('menu-meta').textContent = `${manifest.name || ''} ${manifest.version || ''} · ${(manifest.hosts || []).join(', ') || 'No network access'}`;
    applyTheme();
  }

  function renderLanguages({ locale, all }) {
    $('language').innerHTML = all.map(l => `<option value="${escapeHtml(l)}" ${l === locale ? 'selected' : ''}>${escapeHtml(l)}</option>`).join('');
  }

  function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  }

  async function apiPost(endpoint, payload) {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Tide-Token': config.apiToken,
      },
      body: JSON.stringify(payload),
    });
    return res.json();
  }

  async function apiGet(endpoint) {
    const res = await fetch(endpoint, {
      headers: { 'X-Tide-Token': config.apiToken },
    });
    return res.json();
  }

  function appendCallEntry(entry) {
    const div = document.createElement('div');
    div.className = `entry ${entry.ok ? 'ok' : 'error'}`;
    div.innerHTML =
      `<div class="entry-head"><span>${escapeHtml(entry.op)}</span><span>${entry.durationMs ?? 0}ms · ${entry.ok ? 'ok' : escapeHtml(entry.code)}</span></div>` +
      `<div class="entry-body">${escapeHtml(entry.summary || '')}</div>`;
    callsList.prepend(div);
    lastCallsCount++;
    callsCount.textContent = String(lastCallsCount);
  }

  function appendLogEntry(entry) {
    const div = document.createElement('div');
    div.className = `entry ${entry.level === 'error' ? 'error' : entry.level === 'warn' ? 'warn' : ''}`;
    div.innerHTML =
      `<div class="entry-head"><span>${escapeHtml(entry.level)}</span><span>${escapeHtml(entry.at?.slice(11, 19) || '')}</span></div>` +
      `<div class="entry-body">${escapeHtml(entry.message)}</div>`;
    logsList.prepend(div);
    lastLogsCount++;
    logsCount.textContent = String(lastLogsCount);
  }

  // ----- Player logic -----
  function emitPlayerState(state, extra = {}) {
    if (!queue) return;
    let payload;
    if (state === 'loading') {
      payload = { state: 'loading', index: queue.index };
    } else if (state === 'failed') {
      payload = { state: 'failed', index: queue.index, message: String(extra.message || 'Playback failed') };
    } else {
      payload = {
        state,
        index: queue.index,
        position: Number.isFinite(extra.position) ? extra.position : (video.currentTime || 0),
        duration: Number.isFinite(extra.duration) ? extra.duration : (Number.isFinite(video.duration) ? video.duration : 0),
      };
    }
    if (activePort) {
      activePort.postMessage({ type: 'receive', event: 'player', payload });
    }
    apiPost('/api/player-event', payload).catch(() => {});
  }

  function setAudioMode(enabled) {
    const on = Boolean(enabled);
    playerDock.classList.toggle('audio-mode', on);
    playerDock.dataset.audio = String(on);
    statusBar.classList.toggle('audio-mode', on);
  }

  function syncAudioModeFromVideo() {
    if (!queue || queue.audio || video.readyState < 1) return;
    if (video.videoWidth === 0 && video.videoHeight === 0) {
      setAudioMode(true);
    } else {
      setAudioMode(false);
    }
  }

  function stopTimers() {
    clearInterval(progressTimer);
    progressTimer = null;
    clearInterval(countdownTimer);
    countdownTimer = null;
    countdownRemaining = null;
    playerCountdown.classList.add('hidden');
  }

  function updateControls() {
    if (!queue) return;
    const epTitle = queue.titles[queue.index] || `Episode ${queue.index + 1}`;
    playerTitle.textContent = [queue.title, epTitle].filter(Boolean).join(' · ');
    playerNext.disabled = queue.index + 1 >= queue.titles.length;
    playerPlay.textContent = video.paused ? 'Play' : 'Pause';
    playerMute.textContent = video.muted ? 'Muted' : 'Sound On';
    const dur = Number.isFinite(video.duration) ? video.duration : 0;
    const pos = Number.isFinite(video.currentTime) ? video.currentTime : 0;
    playerTime.textContent = `${fmtClock(pos)} / ${fmtClock(dur)}`;
    if (!isScrubbing && dur > 0) {
      playerScrubber.max = String(dur);
      playerScrubber.value = String(pos);
    }
  }

  function askAppSource(list, index) {
    if (!activePort) return Promise.reject(new Error('App not connected'));
    const id = ++sourceSeq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        sourcePending.delete(id);
        reject(new Error('source(index) timed out'));
      }, 20_000);
      sourcePending.set(id, {
        resolve: val => { clearTimeout(timer); resolve(val); },
        reject: err => { clearTimeout(timer); reject(err); },
      });
      activePort.postMessage({ type: 'source', id, list, index });
    });
  }

  async function resolveEpisodeSource(list, index) {
    if (preloaded.has(index)) return preloaded.get(index);
    if (preloading.has(index)) return preloading.get(index);

    const job = (async () => {
      const reply = await askAppSource(list, index);
      if (!reply?.ok) {
        const err = new Error(reply?.message || reply?.code || 'source(index) failed');
        err.code = reply?.code;
        throw err;
      }
      const val = reply.value;
      let resolved;
      if (val.embed) {
        resolved = await apiPost('/api/resolve-embed', { embed: val.embed, referer: val.referer });
      } else {
        resolved = await apiPost('/api/register-media', { url: val.url, referer: val.referer || '' });
      }
      if (!resolved?.ok) {
        throw new Error(resolved?.message || 'Failed to resolve media');
      }
      preloaded.set(index, resolved);
      return resolved;
    })().finally(() => {
      preloading.delete(index);
    });

    preloading.set(index, job);
    return job;
  }

  function maybePreloadNext() {
    if (!queue) return;
    const nextIdx = queue.index + 1;
    if (nextIdx >= queue.titles.length) return;
    if ((video.currentTime || 0) > 5 && !preloaded.has(nextIdx) && !preloading.has(nextIdx)) {
      resolveEpisodeSource(queue.list, nextIdx).catch(() => {});
    }
  }

  function startCountdown() {
    if (!queue || queue.index + 1 >= queue.titles.length) return;
    clearInterval(countdownTimer);
    countdownRemaining = 5;
    const nextName = queue.titles[queue.index + 1] || `Episode ${queue.index + 2}`;
    countdownTitle.textContent = `${nextName} plays in ${countdownRemaining} s`;
    playerCountdown.classList.remove('hidden');

    countdownTimer = setInterval(() => {
      countdownRemaining -= 1;
      if (countdownRemaining <= 0) {
        clearInterval(countdownTimer);
        countdownTimer = null;
        countdownRemaining = null;
        playerCountdown.classList.add('hidden');
        if (queue && queue.index + 1 < queue.titles.length) {
          loadEpisode(queue.index + 1, 0);
        }
      } else {
        countdownTitle.textContent = `${nextName} plays in ${countdownRemaining} s`;
      }
    }, 1000);
  }

  function reportHostLog(level, message) {
    apiPost('/api/call', { op: 'log', data: { level, message } }).catch(() => {});
  }

  function reportPlaybackFailure(runId, foundUrl, detail) {
    if (runId !== playRunId || !queue || episodeFailed) return;
    episodeFailed = true;
    playerLoading.classList.add('hidden');
    clearInterval(progressTimer);
    progressTimer = null;
    reportHostLog('error', `Player failed (${foundUrl}): ${detail}`);
    playerInfoStrip.classList.remove('hidden');
    playerInfoStrip.textContent = `Playback failed (${foundUrl}): ${detail}`;
    playerNoticeTitle.textContent = `Cannot play the video (${detail}):`;
    playerNoticeUrl.textContent = foundUrl;
    playerNotice.classList.remove('hidden');
    emitPlayerState('failed', { message: detail });
  }

  async function loadEpisode(index, startPosition = 0) {
    if (!queue) return;
    const myRun = ++playRunId;
    hasStartedPlaying = false;
    episodeFailed = false;
    stopTimers();
    queue.index = index;
    currentSourceMeta = null;

    playerDock.classList.remove('hidden');
    setAudioMode(queue.audio);
    statusBar.classList.add('player-open');
    statusBar.style.backgroundColor = '';
    statusBar.style.color = '';
    playerNotice.classList.add('hidden');
    playerLoading.classList.remove('hidden');
    playerLoadingText.textContent = `Opening ${queue.titles[index] || `Episode ${index + 1}`}…`;
    video.pause();
    video.removeAttribute('src');
    video.load();
    updateControls();
    emitPlayerState('loading');

    try {
      const resolved = await resolveEpisodeSource(queue.list, index);
      if (myRun !== playRunId || !queue) return;
      currentSourceMeta = resolved;

      playerInfoStrip.classList.remove('hidden');
      playerInfoStrip.textContent =
        `Source: ${resolved.url} (${resolved.isHls ? 'HLS' : 'Direct'}${resolved.resolveMs != null ? ` · ${resolved.resolveMs}ms` : ''}${resolved.cached ? ' · cached' : ''})`;

      const canHls = video.canPlayType('application/vnd.apple.mpegurl') !== '';
      if (resolved.isHls && !canHls) {
        playerLoading.classList.add('hidden');
        playerNoticeTitle.textContent = 'The video was found, but this browser cannot play HLS (.m3u8) by itself:';
        playerNoticeUrl.textContent = resolved.url;
        playerNotice.classList.remove('hidden');
        reportHostLog('warn', `HLS playback unsupported natively in this browser: ${resolved.url}`);
        return;
      }

      video.muted = true; // muted by default per spec
      video.src = config.shellOrigin + resolved.proxyUrl;
      const effectiveStart = queue.pendingSeek !== null && queue.pendingSeek !== undefined
        ? queue.pendingSeek
        : (startPosition || 0);
      video.dataset.startPos = String(effectiveStart);
      video.load();
      video.play().catch(err => {
        if (myRun !== playRunId || !queue) return;
        const mediaDetail = video.error
          ? `media code ${video.error.code}${video.error.message ? `: ${video.error.message}` : ''}`
          : '';
        const detail = [err?.name && err?.message ? `${err.name}: ${err.message}` : String(err), mediaDetail]
          .filter(Boolean)
          .join(' — ');
        reportPlaybackFailure(myRun, resolved.url, detail);
      });
    } catch (err) {
      if (myRun !== playRunId || !queue || err?.code === 'cancelled') return;
      const msg = err.message || String(err);
      reportHostLog('error', `Player source failed: ${msg}`);
      playerInfoStrip.classList.remove('hidden');
      playerInfoStrip.textContent = `Not found: ${msg}`;
      playerLoading.classList.add('hidden');
      playerNoticeTitle.textContent = `Could not open: ${msg}`;
      playerNoticeUrl.textContent = '';
      playerNotice.classList.remove('hidden');
      emitPlayerState('failed', { message: msg });
    }
  }

  function closePlayer(notify = true) {
    playRunId++;
    hasStartedPlaying = false;
    episodeFailed = false;
    stopTimers();
    const lastPos = video.currentTime || 0;
    const lastDur = Number.isFinite(video.duration) ? video.duration : 0;
    video.pause();
    video.removeAttribute('src');
    video.load();
    playerDock.classList.add('hidden');
    setAudioMode(false);
    statusBar.classList.remove('player-open');
    playerInfoStrip.classList.add('hidden');
    applyTheme();
    if (notify && queue) {
      emitPlayerState('closed', { position: lastPos, duration: lastDur });
    }
    queue = null;
    preloaded.clear();
    preloading.clear();
  }

  // Video element events
  video.addEventListener('loadedmetadata', () => {
    const startPos = queue && queue.pendingSeek !== null && queue.pendingSeek !== undefined
      ? queue.pendingSeek
      : Number(video.dataset.startPos || '0');
    if (queue) queue.pendingSeek = null;
    if (startPos > 0 && Number.isFinite(video.duration) && video.duration > 0) {
      video.currentTime = Math.min(video.duration, Math.max(0, startPos));
    }
    video.dataset.startPos = '0';
    syncAudioModeFromVideo();
    updateControls();
  });

  video.addEventListener('loadeddata', () => {
    syncAudioModeFromVideo();
  });

  video.addEventListener('seeked', () => {
    if (!queue || !hasStartedPlaying || episodeFailed) return;
    updateControls();
    emitPlayerState(video.ended ? 'ended' : video.paused ? 'paused' : 'playing');
  });

  video.addEventListener('playing', () => {
    if (!queue || episodeFailed) return;
    hasStartedPlaying = true;
    playerLoading.classList.add('hidden');
    playerNotice.classList.add('hidden');
    updateControls();
    emitPlayerState('playing');
    clearInterval(progressTimer);
    progressTimer = setInterval(() => {
      if (!queue || video.paused || video.ended) return;
      updateControls();
      emitPlayerState('playing');
      maybePreloadNext();
    }, 2000);
  });

  video.addEventListener('timeupdate', () => {
    updateControls();
    maybePreloadNext();
  });

  video.addEventListener('pause', () => {
    if (!queue || video.ended || video.error || episodeFailed || !hasStartedPlaying) return;
    clearInterval(progressTimer);
    progressTimer = null;
    updateControls();
    emitPlayerState('paused');
  });

  video.addEventListener('ended', () => {
    if (!queue) return;
    clearInterval(progressTimer);
    progressTimer = null;
    updateControls();
    emitPlayerState('ended');
    startCountdown();
  });

  video.addEventListener('error', () => {
    if (!queue || !video.getAttribute('src')) return;
    const foundUrl = currentSourceMeta?.url || video.src;
    const errDetail = video.error
      ? `media code ${video.error.code}${video.error.message ? `: ${video.error.message}` : ''}`
      : 'media decode/load error';
    reportPlaybackFailure(playRunId, foundUrl, errDetail);
  });

  // Player UI buttons
  playerPlay.addEventListener('click', () => {
    if (!queue) return;
    if (video.paused) {
      video.play().catch(err => {
        reportHostLog('error', `Manual play() failed: ${err?.name}: ${err?.message}`);
      });
    } else {
      video.pause();
    }
  });
  playerMute.addEventListener('click', () => {
    video.muted = !video.muted;
    updateControls();
  });
  playerNext.addEventListener('click', () => {
    if (queue && queue.index + 1 < queue.titles.length) {
      loadEpisode(queue.index + 1, 0);
    }
  });
  playerClose.addEventListener('click', () => closePlayer(true));
  countdownCancel.addEventListener('click', () => {
    clearInterval(countdownTimer);
    countdownTimer = null;
    countdownRemaining = null;
    playerCountdown.classList.add('hidden');
  });
  countdownNow.addEventListener('click', () => {
    if (queue && queue.index + 1 < queue.titles.length) {
      loadEpisode(queue.index + 1, 0);
    }
  });
  playerScrubber.addEventListener('input', () => {
    isScrubbing = true;
    const t = Number(playerScrubber.value);
    if (Number.isFinite(t)) video.currentTime = t;
  });
  playerScrubber.addEventListener('change', () => {
    isScrubbing = false;
  });

  // ----- Capsule & Toolbar controls -----
  $('capsule-menu-btn').addEventListener('click', () => {
    $('capsule-menu').classList.toggle('hidden');
  });
  $('menu-reload').addEventListener('click', () => {
    $('capsule-menu').classList.add('hidden');
    reloadApp();
  });
  $('capsule-close-btn').addEventListener('click', () => {
    closePlayer(true);
    reloadApp();
    showToast('Mini app reset');
  });
  $('btn-reload').addEventListener('click', reloadApp);
  $('btn-resume').addEventListener('click', () => {
    if (!activePort) return;
    activePort.postMessage({ type: 'receive', event: 'resume', payload: { away: 600_000 } });
    showToast('Reopened as after 10 minutes');
  });
  $('btn-clear-cache').addEventListener('click', async () => {
    await apiPost('/api/cache/clear', {}).catch(() => {});
    showToast('Cache cleared');
  });
  $('login-done-btn').addEventListener('click', () => {
    apiPost('/api/login/resolve', { action: 'complete' }).catch(() => {});
  });
  $('login-cancel-btn').addEventListener('click', () => {
    apiPost('/api/login/resolve', { action: 'cancel' }).catch(() => {});
  });
  for (const button of document.querySelectorAll('[data-page]')) {
    button.addEventListener('click', () => apiPost('/api/page', { action: button.dataset.page }).catch(() => {}));
  }
  $('language').addEventListener('change', () => apiPost('/api/language', { locale: $('language').value }));

  $('btn-theme').addEventListener('click', async () => {
    dark = !dark;
    applyTheme();
    await apiPost('/api/theme', { dark }).catch(() => {});
    if (activePort) {
      activePort.postMessage({ type: 'theme', dark });
    }
  });
  $('btn-copy-report').addEventListener('click', async () => {
    const state = await apiGet(`/api/state?token=${encodeURIComponent(config.apiToken)}`);
    const text = [
      `Mini App: ${manifest.name} (${manifest.id}) v${manifest.version}`,
      `Errors/Logs (${state.logs.length}):`,
      ...state.logs.map(l => `[${l.at}] [${l.level}] ${l.message}`),
    ].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      showToast('Error report copied');
    } catch {
      showToast('No access to the clipboard');
    }
  });

  function reloadApp() {
    closePlayer(false);
    activePort = null;
    iframe.src = `${config.appOrigin}/?t=${Date.now()}`;
  }

  // ----- tide.embed: a plain area where the phone shows the content of the site's page -----
  let embed = null;

  function tellEmbed(payload) {
    if (embed) activePort?.postMessage({ type: 'receive', event: 'embed', payload: { id: embed.id, ...payload } });
  }

  function placeEmbed(frame) {
    const [, , width, height] = frame;
    embed.frame = frame;
    embed.isPlaced = width >= 200 && height >= 200; // any smaller is not shown on the phone either
    drawEmbed();
  }

  function drawEmbed() {
    const el = $('embed-view');
    el.classList.toggle('hidden', !embed?.isPlaced || embed.state === 'loading');
    const expanded = Boolean(embed && embed.overlay && embed.state === 'ready');
    el.classList.toggle('expanded', expanded);
    if (!embed) return;
    if (expanded) {
      Object.assign(el.style, { left: '0px', top: '0px', width: '100%', height: '100%' });
    } else if (embed.frame) {
      const [x, y, width, height] = embed.frame;
      Object.assign(el.style, { left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px` });
    }
  }

  function setEmbed(state, url = embed.url, overlay = embed.overlay) {
    const nextOverlay = state === 'ready' ? Boolean(overlay) : false;
    Object.assign(embed, { state, url, overlay: nextOverlay });
    $('embed-site').textContent = `${new URL(url).hostname}${state === 'ready' ? (nextOverlay ? ' (overlay)' : '') : ` (${state})`}`;
    drawEmbed();
    tellEmbed({ type: 'change', state, url, overlay: nextOverlay });
  }

  function showEmbed(url) {
    clearTimeout(embed.timer);
    setEmbed('loading', url, false);
    embed.timer = setTimeout(() => {
      if (embed) setEmbed('ready', embed.url, false);
    }, 300);
  }

  function closeEmbed() {
    clearTimeout(embed?.timer);
    embed = null;
    drawEmbed();
  }

  $('embed-view').addEventListener('click', e => {
    const box = $('embed-view').getBoundingClientRect();
    if (embed?.state === 'ready' && !embed.overlay) tellEmbed({ type: 'tap', x: (e.clientX - box.x) / box.width, y: (e.clientY - box.y) / box.height });
  });

  /** For steps: what the page would do by itself. */
  window.__tideSimEmbed = ({ url, state, overlay }) => {
    if (!embed) return 'No page of tide.embed is open.';
    clearTimeout(embed.timer);
    const nextState = overlay !== undefined ? (state ?? embed.state) : (state ?? 'ready');
    const nextOverlay = overlay !== undefined ? overlay : embed.overlay;
    setEmbed(nextState, url ?? embed.url, nextOverlay);
    return null;
  };

  // ----- MessageChannel bridge with app iframe -----
  window.addEventListener('message', event => {
    if (event.origin !== config.appOrigin) return;
    if (event.source !== iframe.contentWindow) return;
    if (event.data?.type !== '__tide_connect__' || event.data?.token !== config.bootstrapToken) return;

    const port = event.ports[0];
    if (!port) return;
    // A new page of the mini app: the one that asked for a page is gone.
    apiPost('/api/page', { action: 'end' }).catch(() => {});
    closeEmbed();
    activePort = port;
    pageColor = null;

    port.onmessage = async msgEvent => {
      const msg = msgEvent.data;
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'theme-color') {
        pageColor = msg.color;
        applyTheme();
        return;
      }

      if (msg.type === 'source-reply') {
        const pending = sourcePending.get(msg.id);
        if (pending) {
          sourcePending.delete(msg.id);
          pending.resolve(msg.result);
        }
        return;
      }

      if (msg.type === 'call') {
        const { id, op, data } = msg;
        let reply;
        if (op === 'embed.frame') {
          if (embed?.id === data.id) placeEmbed(data.frame);
          port.postMessage({ type: 'reply', id, reply: { ok: true } });
          return;
        }
        try {
          reply = await apiPost('/api/call', { op, data });
        } catch (err) {
          reply = { ok: false, code: 'internal', message: err.message || String(err) };
        }

        if (reply?.ok) {
          if (op === 'player.open') {
            queue = {
              list: data.list,
              title: data.title || '',
              titles: data.titles || [],
              index: data.index || 0,
              position: data.position || 0,
              audio: Boolean(data.audio),
              pendingSeek: null,
            };
            setAudioMode(queue.audio);
            preloaded.clear();
            preloading.clear();
            port.postMessage({ type: 'reply', id, reply });
            loadEpisode(queue.index, queue.position);
            return;
          }
          if (op === 'player.go') {
            if (!queue || !Number.isInteger(data?.index) || data.index < 0 || data.index >= queue.titles.length) {
              port.postMessage({ type: 'reply', id, reply: { ok: false, code: 'bad_request', message: 'Invalid episode index' } });
              return;
            }
            queue.pendingSeek = null;
            port.postMessage({ type: 'reply', id, reply });
            loadEpisode(data.index, 0);
            return;
          }
          if (op === 'player.seek') {
            if (!queue) {
              port.postMessage({ type: 'reply', id, reply: { ok: false, code: 'bad_request', message: 'No player is open.' } });
              return;
            }
            if (typeof data?.position !== 'number' || !Number.isFinite(data.position) || data.position < 0) {
              port.postMessage({ type: 'reply', id, reply: { ok: false, code: 'bad_request', message: 'Invalid seek position.' } });
              return;
            }
            clearInterval(countdownTimer);
            countdownTimer = null;
            countdownRemaining = null;
            playerCountdown.classList.add('hidden');
            if (Number.isFinite(video.duration) && video.duration > 0) {
              const target = Math.min(video.duration, Math.max(0, data.position));
              video.currentTime = target;
              updateControls();
              emitPlayerState(video.paused ? 'paused' : 'playing', { position: target, duration: video.duration });
            } else {
              queue.pendingSeek = data.position;
              video.dataset.startPos = String(data.position);
            }
            port.postMessage({ type: 'reply', id, reply: { ok: true, value: true } });
            return;
          }
          if (op === 'player.close') {
            closePlayer(true);
            port.postMessage({ type: 'reply', id, reply });
            return;
          }
          if (op === 'embed.open') {
            closeEmbed();
            embed = { id: data.id, url: data.url, state: 'loading', overlay: false, frame: data.frame, isPlaced: false };
            $('embed-content').textContent = data.content;
            $('embed-view').style.backgroundColor = data.background || '';
            placeEmbed(data.frame);
            showEmbed(data.url);
          }
          if (op === 'embed.load' && embed?.id === data.id) showEmbed(data.url);
          if (op === 'embed.close' && embed?.id === data.id) closeEmbed();
          if (op === 'saveImage') {
            showToast('Saved image (simulated)');
          }
          if (op === 'openURL') {
            showToast(`openURL: ${data?.url || ''}`);
          }
        }

        port.postMessage({ type: 'reply', id, reply });
      }
    };
    port.start();
    window.__tideSimConnected = true;
  });

  // ----- Live reload & stream SSE -----
  const evtSource = new EventSource(`/api/events?token=${encodeURIComponent(config.apiToken)}`);
  evtSource.addEventListener('call', e => appendCallEntry(JSON.parse(e.data)));
  evtSource.addEventListener('log', e => appendLogEntry(JSON.parse(e.data)));
  evtSource.addEventListener('manifest', e => {
    manifest = JSON.parse(e.data);
    renderManifest();
  });
  evtSource.addEventListener('languages', e => renderLanguages(JSON.parse(e.data)));
  evtSource.addEventListener('reload', e => {
    showToast(JSON.parse(e.data).language ? 'Language changed, reopening…' : 'Files changed, reloading…');
    reloadApp();
  });
  evtSource.addEventListener('login-state', e => {
    const state = JSON.parse(e.data);
    if (state.active) {
      loginBannerUrl.textContent = state.url || '';
      loginBanner.classList.remove('hidden');
    } else {
      loginBanner.classList.add('hidden');
      loginBannerUrl.textContent = '';
    }
  });

  evtSource.addEventListener('page-state', e => {
    const { state, site = '' } = JSON.parse(e.data);
    $('page-view').classList.toggle('hidden', state !== 'shown');
    $('page-site').textContent = site;
  });

  // Init
  renderManifest();
  renderLanguages(config.languages);
  apiGet(`/api/state?token=${encodeURIComponent(config.apiToken)}`).then(state => {
    for (const c of state.calls || []) appendCallEntry(c);
    for (const l of state.logs || []) appendLogEntry(l);
  }).catch(() => {});

  iframe.src = `${config.appOrigin}/`;
})();
