// Two real Chromium pages with fake cameras against a running `wrangler dev`.
// Usage: node tests/call/browser/run.mjs <baseUrl> <outDir>
// Drives Chrome over the DevTools protocol with Node's built-in WebSocket,
// so no browser-automation package is needed.
import { spawn } from 'node:child_process';
import { mkdirSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const base = process.argv[2] ?? 'http://127.0.0.1:8787';
const outDir = process.argv[3] ?? 'scratch';
mkdirSync(outDir, { recursive: true });

const localAppData = process.env.LOCALAPPDATA;
const shellRoot = join(localAppData, 'ms-playwright');
const dir = readdirSync(shellRoot).find((d) => d.startsWith('chromium_headless_shell-'));
const exe = join(shellRoot, dir, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe');
if (!existsSync(exe)) throw new Error('headless shell not found: ' + exe);

const port = 9333 + Math.floor(Math.random() * 500);
const profile = join(outDir, 'profile-' + port);
const chrome = spawn(
  exe,
  [
    `--remote-debugging-port=${port}`,
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
    '--no-first-run',
    `--user-data-dir=${profile}`,
    '--window-size=1280,900',
    'about:blank',
  ],
  { stdio: 'ignore' },
);

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, timeoutMs, label) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      if (await fn()) return true;
    } catch {
      // page still loading
    }
    await sleep(400);
  }
  console.log('timeout waiting for', label);
  return false;
}

let browserWs;
let nextId = 1;
const pending = new Map();
const sessions = new Map();

function send(method, params = {}, sessionId) {
  const id = nextId++;
  const msg = { id, method, params };
  if (sessionId) msg.sessionId = sessionId;
  browserWs.send(JSON.stringify(msg));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}

async function connectBrowser() {
  for (let i = 0; i < 60; i++) {
    try {
      const v = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
      return v.webSocketDebuggerUrl;
    } catch {
      await sleep(250);
    }
  }
  throw new Error('chrome did not start');
}

class Page {
  constructor(sessionId, label) {
    this.sid = sessionId;
    this.label = label;
  }
  async eval(expr) {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, this.sid);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
    return r.result.value;
  }
  async clickButton(text) {
    for (let i = 0; i < 40; i++) {
      if (await this.clickOnce(text)) return true;
      await sleep(250);
    }
    return false;
  }
  async clickOnce(text) {
    return this.eval(`(() => { const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()===${JSON.stringify(text)}); if(!b) return false; b.click(); return true; })()`);
  }
  async hasText(text) {
    return this.eval(`document.body.innerText.includes(${JSON.stringify(text)})`);
  }
  async navigate(url) {
    await send('Page.navigate', { url }, this.sid);
  }
  async setViewport(w, h) {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 600 }, this.sid);
  }
  async shot(file) {
    const r = await send('Page.captureScreenshot', { format: 'png' }, this.sid);
    const { writeFileSync } = await import('node:fs');
    writeFileSync(file, Buffer.from(r.data, 'base64'));
  }
  async remoteFrameSum() {
    return this.eval(`(() => {
      const v = document.querySelector('video[aria-label="Other person"]');
      if (!v || v.readyState < 2 || !v.videoWidth) return null;
      const c = document.createElement('canvas'); c.width = 64; c.height = 48;
      const g = c.getContext('2d'); g.drawImage(v, 0, 0, 64, 48);
      const d = g.getImageData(0, 0, 64, 48).data; let s = 0;
      for (let i = 0; i < d.length; i += 4) s += d[i] + d[i+1] + d[i+2];
      return s;
    })()`);
  }
}

async function newPage(url) {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Page.enable', {}, sessionId);
  await send('Runtime.enable', {}, sessionId);
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  const p = new Page(sessionId, url);
  await p.navigate(url);
  await sleep(1500);
  return p;
}

let exitCode = 0;
try {
  browserWs = new WebSocket(await connectBrowser());
  await new Promise((r, j) => {
    browserWs.onopen = r;
    browserWs.onerror = j;
  });
  browserWs.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error.message));
      else p.resolve(m.result);
    }
  };

  const a = await newPage(base + '/call');
  await a.setViewport(1280, 900);
  check('start page shows Start', await waitFor(() => a.hasText('Start a call') || a.hasText('Start'), 15000, 'start'));
  await a.clickButton('Start');
  await sleep(800);
  const roomUrl = await a.eval('location.href');
  check('Start creates a room link', /\/call\/[A-Za-z0-9_-]{22}$/.test(roomUrl), roomUrl);
  await a.clickButton('Join call');

  const b = await newPage(roomUrl);
  await b.setViewport(1280, 900);
  await b.clickButton('Join call');

  check('both join: A sees the other person', await waitFor(async () => (await a.remoteFrameSum()) !== null, 40000, 'A remote'));
  check('both join: B sees the other person', await waitFor(async () => (await b.remoteFrameSum()) !== null, 40000, 'B remote'));

  const a1 = await a.remoteFrameSum();
  const b1 = await b.remoteFrameSum();
  await sleep(1200);
  const a2 = await a.remoteFrameSum();
  const b2 = await b.remoteFrameSum();
  check('A receives moving video from B', a1 !== null && a2 !== null && a1 !== a2, `${a1} -> ${a2}`);
  check('B receives moving video from A', b1 !== null && b2 !== null && b1 !== b2, `${b1} -> ${b2}`);
  await a.shot(join(outDir, 'call-1280-a.png'));
  await a.setViewport(375, 812);
  await sleep(500);
  await a.shot(join(outDir, 'call-375-a.png'));
  await a.setViewport(1280, 900);

  // Reload B and check it recovers into the call.
  await b.eval('location.reload()');
  await sleep(2000);
  await b.clickButton('Join call');
  check('reload: B rejoins and A sees video again', await waitFor(async () => {
    const v = await a.remoteFrameSum();
    return v !== null && (await b.remoteFrameSum()) !== null;
  }, 40000, 'reload recovery'));

  // The third person is refused.
  const c = await newPage(roomUrl);
  await c.clickButton('Join call');
  check('third person: refused with room full', await waitFor(() => c.hasText('already has two people'), 20000, 'room_full'));
  // B leaves; A is told.
  await b.clickButton('Leave');
  check('leave: A is told the other person left', await waitFor(() => a.hasText('The other person left'), 15000, 'peer_left'));

} catch (err) {
  console.error('ERROR', err);
  exitCode = 1;
} finally {
  try {
    chrome.kill();
  } catch {
    // already gone
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  if (failed || exitCode) process.exit(1);
  process.exit(0);
}
