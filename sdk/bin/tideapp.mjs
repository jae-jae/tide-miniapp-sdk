#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { checkPackage } from '../lib/manifest.mjs';
import { packPackage } from '../lib/pack.mjs';
import { buildFeed } from '../lib/feed.mjs';
import { parseOriginMap } from '../lib/origin-map.mjs';
import { parseScreenSize } from '../lib/screen-size.mjs';
import { parseNet } from '../lib/system-fetch.mjs';
import { scaffoldApp } from '../lib/templates.mjs';

function printHelp() {
  console.log(`tideapp — Tide mini app desktop SDK

Usage:
  tideapp new <dir> --id <id> --name <name>   Create a mini app from MiniApps/template
  tideapp check <dir|file.tideapp> [--json]   Validate manifest, limits, CSP and paths
  tideapp pack <dir> [-o file.tideapp]        Validate and package into a .tideapp ZIP
  tideapp feed <dir|file.tideapp…> --name <name> [--keep-existing] -o <outDir>
                                              Package several mini apps and write the subscription list
  tideapp dev <dir> [--port N] [--dark] [--lang <language>] [--size <size>] [--map <site>=<server>]
              [--net system] [--open]         Start simulator dev server
  tideapp login <dir> <url> [--until <url>]   Open visible Chrome with SDK profile for login or site check
  tideapp run <dir> --steps <file> --out <dir> [--light|--dark|--both] [--lang <language>]
              [--size <size>] [--map <site>=<server>] [--net system]
                                              Run automated steps in headless Chrome
  tideapp push <dir|file.tideapp> --to <address> [--watch] [--log <seconds>]
                                              Install and open it on a phone in dev mode, then print its log
  tideapp log --to <address> [--watch]        Print what the pushed mini app logged on the phone
  tideapp shot --to <address> [-o file.png]   Take a picture of it on the phone
  <address> is in Tide: More → Mini Apps → Dev Mode. TIDEAPP_DEVICE can hold it instead of --to
  --lang is what Tide would be shown in (zh-Hans, en); without it the default language of i18n.json
  --size is narrow (320x693), small (375x667), default (402x874), large (440x956) or any <width>x<height>
  --map answers a site and its subdomains from a server on this computer, such as site.example=http://127.0.0.1:4000;
  repeat it for more sites. It takes a temporary profile without your logins. See docs/MOCK.md
  --net system (macOS only, off by default) sends tide.fetch through the network of macOS, as Tide does on the phone: for sites that
  answer the simulator with a plain 403 and the phone normally. hosts, redirects, cookies and limits stay the same
`);
}

function parseFlags(args) {
  const positionals = [];
  const flags = {};
  const set = (key, value) => {
    if (key === 'map') (flags.map ??= []).push(value);
    else flags[key] = value;
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq !== -1) {
        set(arg.slice(2, eq), arg.slice(eq + 1));
      } else {
        const key = arg.slice(2);
        const next = args[i + 1];
        if (['json', 'dark', 'light', 'both', 'open', 'help', 'watch', 'keep-existing'].includes(key) || !next || next.startsWith('-')) {
          set(key, true);
        } else {
          set(key, next);
          i++;
        }
      }
    } else if (arg.startsWith('-') && arg.length === 2) {
      const key = arg.slice(1);
      const next = args[i + 1];
      if (key === 'h') {
        flags.help = true;
      } else if (next && !next.startsWith('-')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positionals.push(arg);
    }
  }
  return { positionals, flags };
}

function formatCheckReport(report, target) {
  const lines = [];
  if (report.manifest) {
    lines.push(`${report.manifest.name || '(unnamed)'} (${report.manifest.id || '?'}) v${report.manifest.version || '?'} — ${report.stats.files} files, ${(report.stats.totalBytes / 1024).toFixed(1)} KB`);
  } else {
    lines.push(`Package: ${target}`);
  }
  if (report.languages) {
    lines.push(`  Languages: ${report.languages.all.map(l => l === report.languages.default ? `${l} (default)` : l).join(', ')}`);
  }
  for (const err of report.errors) {
    const loc = [err.file, err.line ? `L${err.line}` : null, err.field].filter(Boolean).join(':');
    lines.push(`  ERROR [${err.code}]${loc ? ` (${loc})` : ''}: ${err.message}`);
  }
  for (const warn of report.warnings) {
    const loc = [warn.file, warn.line ? `L${warn.line}` : null, warn.field].filter(Boolean).join(':');
    lines.push(`  WARN  [${warn.code}]${loc ? ` (${loc})` : ''}: ${warn.message}`);
  }
  lines.push(`Summary: ${report.errors.length} error(s), ${report.warnings.length} warning(s).`);
  return lines.join('\n');
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === '--help' || cmd === '-h') {
    printHelp();
    process.exit(0);
  }

  const { positionals, flags } = parseFlags(rest);
  if (flags.help) {
    printHelp();
    process.exit(0);
  }

  let simulated = {};
  try {
    if ((flags.map || flags.size !== undefined || flags.net !== undefined) && cmd !== 'dev' && cmd !== 'run') throw new Error('--map, --size and --net only work with dev and run.');
    if (flags['keep-existing'] !== undefined && cmd !== 'feed') throw new Error('--keep-existing only works with feed.');
    simulated = { testOriginMap: parseOriginMap(flags.map), size: parseScreenSize(flags.size), net: parseNet(flags.net) };
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(2);
  }

  if (cmd === 'new') {
    const dir = positionals[0];
    if (!dir) {
      console.error('Usage: tideapp new <dir> --id <id> --name <name>');
      process.exit(2);
    }
    try {
      const res = scaffoldApp({
        targetDir: dir,
        id: typeof flags.id === 'string' ? flags.id : '',
        name: typeof flags.name === 'string' ? flags.name : '',
      });
      console.log(`Created mini app "${res.manifest.name}" (${res.manifest.id}) in ${res.dir}`);
      process.exit(0);
    } catch (err) {
      console.error(`Error: ${err.message}`);
      process.exit(1);
    }
  }

  if (cmd === 'check') {
    const target = positionals[0];
    if (!target) {
      console.error('Usage: tideapp check <dir|file.tideapp> [--json]');
      process.exit(2);
    }
    const report = checkPackage(target);
    if (flags.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatCheckReport(report, target));
    }
    process.exit(report.ok ? 0 : 1);
  }

  if (cmd === 'pack') {
    const dir = positionals[0];
    if (!dir) {
      console.error('Usage: tideapp pack <dir> [-o file.tideapp]');
      process.exit(2);
    }
    const out = typeof flags.o === 'string' ? flags.o : typeof flags.out === 'string' ? flags.out : undefined;
    try {
      const res = packPackage(dir, out);
      if (!res.ok) {
        console.error(formatCheckReport(res.report, dir));
        process.exit(1);
      }
      if (res.report.warnings.length > 0) {
        console.log(formatCheckReport(res.report, dir));
      }
      console.log(`Packed ${res.outPath} (${res.bytes} bytes, ${res.count} files)`);
      if (res.skipped.length) console.log(`Left out (development only): ${res.skipped.join(', ')}`);
      process.exit(0);
    } catch (err) {
      console.error(`Error: ${err.message}`);
      process.exit(1);
    }
  }

  if (cmd === 'feed') {
    const out = typeof flags.o === 'string' ? flags.o : typeof flags.out === 'string' ? flags.out : '';
    if (!positionals.length || !out) {
      console.error('Usage: tideapp feed <dir|file.tideapp…> --name <name> [--description <text>] [--keep-existing] -o <outDir>');
      process.exit(2);
    }
    try {
      const res = buildFeed(positionals, {
        outDir: out,
        name: typeof flags.name === 'string' ? flags.name : undefined,
        description: typeof flags.description === 'string' ? flags.description : undefined,
        keepExisting: Boolean(flags['keep-existing']),
      });
      if (!res.ok) {
        for (const { target, report } of res.failed) console.error(formatCheckReport(report, target));
        process.exit(1);
      }
      const reused = new Set(res.reused ?? []);
      for (const app of res.feed.apps) console.log(`  ${app.name} (${app.id}) v${app.version} → ${app.url}${reused.has(app.id) ? ' (kept existing)' : ''}`);
      for (const warning of res.warnings) console.log(`  WARN  ${warning}`);
      console.log(`Wrote ${res.listPath} with ${res.feed.apps.length} mini app(s).`);
      console.log(`Upload the whole folder to any https host, or serve it over http on a network you trust. The subscription link is the address of ${path.basename(res.listPath)}.`);
      process.exit(0);
    } catch (err) {
      console.error(`Error: ${err.message}`);
      process.exit(1);
    }
  }

  if (cmd === 'dev') {
    const dir = positionals[0];
    if (!dir) {
      console.error('Usage: tideapp dev <dir> [--port <port>] [--dark] [--size <size>] [--map <site>=<server>] [--net system] [--open]');
      process.exit(2);
    }
    const { startDevCommand } = await import('../lib/dev-server.mjs');
    await startDevCommand({
      dir,
      port: flags.port ? Number(flags.port) : 0,
      dark: Boolean(flags.dark),
      open: Boolean(flags.open),
      lang: typeof flags.lang === 'string' ? flags.lang : undefined,
      ...simulated,
    });
    return;
  }

  if (cmd === 'login') {
    const dir = positionals[0];
    const url = positionals[1];
    if (!dir || !url) {
      console.error('Usage: tideapp login <dir> <url> [--until <url>]');
      process.exit(2);
    }
    const { runLoginCommand } = await import('../lib/login-cmd.mjs');
    const code = await runLoginCommand({
      dir,
      url,
      until: typeof flags.until === 'string' ? flags.until : null,
    }).catch(err => {
      console.error(`Error: ${err.message}`);
      return 1;
    });
    process.exit(code);
  }

  if (cmd === 'run') {
    const dir = positionals[0];
    const stepsFile = typeof flags.steps === 'string' ? flags.steps : '';
    const outDir = typeof flags.out === 'string' ? flags.out : '';
    if (!dir || !stepsFile || !outDir) {
      console.error('Usage: tideapp run <dir> --steps <steps.json> --out <outDir> [--dark] [--size <size>] [--map <site>=<server>] [--net system]');
      process.exit(2);
    }
    const { runThemesCommand } = await import('../lib/runner.mjs');
    let themes = ['light'];
    if (flags.both || (flags.light && flags.dark)) {
      themes = ['light', 'dark'];
    } else if (flags.dark) {
      themes = ['dark'];
    }
    const code = await runThemesCommand({
      dir: path.resolve(dir),
      stepsFile: path.resolve(stepsFile),
      outDir: path.resolve(outDir),
      themes,
      lang: typeof flags.lang === 'string' ? flags.lang : undefined,
      ...simulated,
    });
    process.exit(code);
  }

  if (cmd === 'push' || cmd === 'log' || cmd === 'shot') {
    const to = typeof flags.to === 'string' ? flags.to : process.env.TIDEAPP_DEVICE;
    if (cmd === 'push' && !positionals[0]) {
      console.error('Usage: tideapp push <dir|file.tideapp> --to <address> [--watch] [--log <seconds>]');
      process.exit(2);
    }
    const { Device, followLog, runPush } = await import('../lib/device.mjs');
    try {
      if (cmd === 'push') {
        process.exit(await runPush({
          target: positionals[0], to, watch: Boolean(flags.watch), format: formatCheckReport,
          seconds: Number(flags.log) >= 0 ? Number(flags.log) : 3,
        }));
      }
      const device = new Device(to);
      if (cmd === 'log') {
        await followLog(device, { seconds: flags.watch ? Infinity : 0.5 });
      } else {
        const out = path.resolve(typeof flags.o === 'string' ? flags.o : typeof flags.out === 'string' ? flags.out : 'screen.png');
        const png = await device.screenshot();
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, png);
        console.log(`Wrote ${out}`);
      }
      process.exit(0);
    } catch (err) {
      console.error(`Error: ${err.message}`);
      process.exit(1);
    }
  }

  console.error(`Unknown command: ${cmd}`);
  printHelp();
  process.exit(2);
}

main().catch(err => {
  console.error(err?.stack || err?.message || String(err));
  process.exit(1);
});
