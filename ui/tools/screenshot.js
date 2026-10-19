// Screenshot an app route with headless Chrome or Edge via the DevTools protocol, for checking
// layout without a display. Real viewport emulation, so phone widths are honest.
//   node tools/screenshot.js y/2019 out.png [width] [height] [light|dark]
// The route is given without "#/" (Git Bash rewrites arguments that look like /paths). Needs Node 22+ (built-in WebSocket).
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const [route = '', out = 'shot.png', width = '1280', height = '1400', theme = ''] = process.argv.slice(2);
const base = process.env.SOULDOX_URL || 'http://127.0.0.1:7778/';
const url = `${base}${theme ? `?theme=${theme}` : ''}#/${route.replace(/^#?\/?/, '')}`;
const candidates = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/opt/pw-browsers/chromium'];
const bin = candidates.find((p) => fs.existsSync(p));
if (!bin) { console.error('no Chrome or Edge found'); process.exit(1); }
// A fresh profile per run: no sign-in, filters or theme left over from the previous shot.
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'souldox-shot-'));
process.on('exit', () => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch {} });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const chrome = spawn(bin, ['--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const port = await new Promise((resolve, reject) => {
    let buf = '';
    chrome.stderr.on('data', (d) => { buf += d; const m = buf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/); if (m) resolve(m[1]); });
    chrome.on('exit', () => reject(new Error('browser exited early')));
    setTimeout(() => reject(new Error('browser did not start')), 20000);
  });
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const page = targets.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0; const pending = new Map(); const events = [];
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } else if (m.method) events.push(m.method); };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  try {
    await send('Page.enable');
    // SOULDOX_COOKIE="souldox=<token>" signs the headless browser in (copy the Set-Cookie value from /api/login).
    if (process.env.SOULDOX_COOKIE) {
      const [name, ...rest] = process.env.SOULDOX_COOKIE.split('=');
      await send('Network.setCookie', { name: name.trim(), value: rest.join('='), url: base });
    }
    await send('Emulation.setDeviceMetricsOverride', { width: +width, height: +height, deviceScaleFactor: 1, mobile: +width < 600 });
    await send('Page.navigate', { url });
    for (let i = 0; i < 100 && !events.includes('Page.loadEventFired'); i++) await sleep(100);
    await sleep(2500); // let the app fetch and render
    // SOULDOX_CLICK="css selector" clicks something after load (e.g. a "raw" button) before capturing.
    if (process.env.SOULDOX_CLICK) {
      await send('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(process.env.SOULDOX_CLICK)})?.click()` });
      await sleep(Number(process.env.SOULDOX_CLICK_WAIT) || 3000);
    }
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    if (!shot.result) throw new Error(JSON.stringify(shot.error || shot));
    fs.writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
    console.log(`${out} ${fs.statSync(out).size} bytes (${width}x${height})`);
  } finally { ws.close(); chrome.kill(); }
}
main().catch((e) => { console.error(e.message); process.exit(1); });
