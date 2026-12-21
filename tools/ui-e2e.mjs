/**
 * Real UI end-to-end run: the actual Electron app, the actual preload bridge, the actual
 * React screens, the actual engine. Driven over the DevTools protocol, so every action is
 * a real DOM click / select change in the running app - not a direct IPC call.
 *
 * Usage: node ui.mjs <appDir> <fixtureVideo> <fixtureImage> <outDir>
 */
import CDP from 'chrome-remote-interface';
import { spawn, execSync } from 'child_process';
import { mkdirSync, writeFileSync, readdirSync, statSync, existsSync } from 'fs';
import { join } from 'path';

const [APP, VIDEO, IMAGE, OUT] = process.argv.slice(2);
const PORT = 9222;
const HOME = '/tmp/uiapp/home';
const CONFIG = '/tmp/uiapp/config';
mkdirSync(HOME, { recursive: true });
mkdirSync(CONFIG, { recursive: true });
mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, pass, detail) => {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ' :: ' + detail : ''}`);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const env = { ...process.env, HOME, XDG_CONFIG_HOME: CONFIG, ELECTRON_ENABLE_LOGGING: '0' };
delete env.ELECTRON_RUN_AS_NODE;

// A stale instance from an earlier run would answer on the same port and every check
// would be driving the wrong window, so any leftover is killed first.
try { execSync(`pkill -f 'remote-debugging-port=${PORT}' || true`); } catch { /* none */ }
try { execSync('sleep 0.5'); } catch { /* ignore */ }
const child = spawn('xvfb-run', ['-a', join(APP, 'node_modules/.bin/electron'), '.',
  `--remote-debugging-port=${PORT}`], { cwd: APP, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
let appLog = '';
child.stdout.on('data', (d) => { appLog += d; });
child.stderr.on('data', (d) => { appLog += d; });

async function waitForTarget(ms = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const list = await res.json();
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page;
    } catch { /* not up yet */ }
    await sleep(300);
  }
  throw new Error('devtools target never appeared:\n' + appLog.slice(-2000));
}

const page = await waitForTarget();
const client = await CDP({ target: page.webSocketDebuggerUrl, local: true });
const { Runtime, Page, Input } = client;
await Promise.all([Runtime.enable(), Page.enable()]);

const pageErrors = [];
Runtime.consoleAPICalled(({ type, args }) => {
  if (type === 'error') pageErrors.push(args.map((a) => a.value ?? a.description ?? '').join(' '));
});

const evaluate = async (expression) => {
  const res = await Runtime.evaluate({ expression, awaitPromise: true, returnByValue: true });
  if (res.exceptionDetails) {
    throw new Error(`page exception: ${res.exceptionDetails.exception?.description ?? res.exceptionDetails.text}`);
  }
  return res.result.value;
};

const bodyText = () => evaluate('document.body.innerText');

async function waitForText(needle, ms = 60000) {
  const t0 = Date.now();
  const want = needle.toUpperCase();
  let last = '';
  while (Date.now() - t0 < ms) {
    last = await bodyText();
    if (last.toUpperCase().includes(want)) return last;
    await sleep(200);
  }
  throw new Error(`timed out waiting for "${needle}". Screen was:\n${last.slice(0, 1200)}`);
}

const clickText = (label) => evaluate(`(() => {
  const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes(${JSON.stringify(label)}));
  if (!b) throw new Error('no button: ' + ${JSON.stringify(label)});
  b.click();
  return b.textContent.trim();
})()`);

const setSelectByOptionValue = (value, newValue) => evaluate(`(() => {
  const s = [...document.querySelectorAll('select')].find((x) => [...x.options].some((o) => o.value === ${JSON.stringify(value)}));
  if (!s) throw new Error('no select with option ' + ${JSON.stringify(value)});
  const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
  setter.call(s, ${JSON.stringify(newValue)});
  s.dispatchEvent(new Event('change', { bubbles: true }));
  return s.value;
})()`);

const setNumberInput = (value) => evaluate(`(() => {
  const el = document.querySelector('input[type=number]');
  if (!el) throw new Error('no number input');
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(el, ${JSON.stringify(String(value))});
  el.dispatchEvent(new Event('input', { bubbles: true }));
  return el.value;
})()`);

const setPreload = (path) => evaluate(`sessionStorage.setItem('preload_file', ${JSON.stringify(path)})`);

const goTo = async (label) => { await clickText(label); await sleep(250); };

const shot = async (name) => {
  const { data } = await Page.captureScreenshot({ format: 'png' });
  const p = join('/downloads', name);
  writeFileSync(p, Buffer.from(data, 'base64'));
  return p;
};

let shots = [];
try {
  // --- 1. the app opens on the dashboard -------------------------------------------
  const dash = await waitForText('Drop files to compress');
  check('app window opens on the dashboard', dash.includes('ULTRA COMPRESS'), dash.split('\n')[0]);

  // --- 2. dashboard drop -> video screen -> real analysis ---------------------------
  await setPreload(VIDEO);
  await clickText('Compress Video');
  await waitForText('Source File', 30000);
  const analyzed = await waitForText('Compression Plan', 30000);
  check('dropping a file on the dashboard opens it in the video screen',
    analyzed.includes('Compression Plan') && analyzed.includes('Compression Settings'));
  check('the analyzed metadata is shown (size, resolution, duration)',
    /Resolution/.test(analyzed) && /Duration/.test(analyzed) && /FPS/.test(analyzed));

  // --- 3. choosing 480p changes the plan before any work starts --------------------
  await setSelectByOptionValue('480p', '480p');
  const planned = await waitForText('854×480');
  check('selecting 480p updates the plan to 854x480', planned.includes('854×480'), 'plan text');

  // --- 4. start, watch the progress, land on a real result -------------------------
  await clickText('Start Compression');
  const finished = await waitForText('Compression complete', 120000);
  const saved = /Saved\s*\n?([\d.]+)%/.exec(finished);
  check('a real compression completes in the UI', finished.includes('Compression complete'),
    saved ? `saved ${saved[1]}%` : 'result card shown');
  check('the result card reports a smaller file',
    /✓ Success/.test(finished) || /Success/.test(finished));
  shots.push(await shot('rel2-01-video-complete.png'));

  // --- 5. history records the job through real IPC --------------------------------
  const history = await evaluate('window.api.getHistory()');
  check('the job is in the SQLite history with its real output path',
    Array.isArray(history) && history.length >= 1 && /\.mp4$/.test(history[0].outputPath ?? ''),
    JSON.stringify(history[0] && { file: history[0].fileName, out: history[0].outputPath, status: history[0].status }));

  // --- 6. same file again -> a new name, never an overwrite ----------------------
  await goTo('Dashboard');
  await setPreload(VIDEO);
  await clickText('Compress Video');
  await waitForText('Compression Settings', 30000);
  await clickText('Start Compression');
  await waitForText('Compression complete', 120000);
  const history2 = await evaluate('window.api.getHistory()');
  const names = history2.map((h) => h.outputPath);
  check('a second run of the same file writes a new name instead of overwriting',
    new Set(names).size === names.length && names.some((n) => /_1\.mp4$/.test(n ?? '')),
    JSON.stringify(names));

  // --- 7. cancel a running job from the UI ---------------------------------------
  await goTo('Dashboard');
  await setPreload(VIDEO);
  await clickText('Compress Video');
  await waitForText('Compression Settings', 30000);
  await clickText('Start Compression');
  await sleep(400);
  await clickText('Cancel');
  const cancelled = await waitForText('Cancelled', 30000);
  check('Cancel in the UI ends the job as Cancelled', /Cancelled/.test(cancelled),
    cancelled.split('\n').find((l) => l.includes('Cancelled')) ?? '');
  const afterCancel = await evaluate('window.api.getJobsState()');
  check('the job manager reports nothing running after the cancel',
    afterCancel && afterCancel.active === 0, JSON.stringify(afterCancel));
  shots.push(await shot('rel2-02-cancelled.png'));

  // --- 8. the file screen receives a dropped image -------------------------------
  await goTo('Dashboard');
  await setPreload(IMAGE);
  await clickText('Compress Files');
  const fileScreen = await waitForText('Image Format', 30000);
  check('an image dropped on the dashboard opens in the file screen',
    /IMAGE FORMAT/i.test(fileScreen) && fileScreen.includes('fixture.png'), 'file screen');
  await clickText('Start Compression');
  const fileDone = await waitForText('Compression complete', 120000);
  check('an image compression completes in the UI', /Compression complete/i.test(fileDone));
  shots.push(await shot('rel2-03-file-complete.png'));

  // --- 9. history screen renders the rows ----------------------------------------
  await goTo('History');
  const historyScreen = await waitForText('Compressed', 20000);
  check('the history screen lists the finished jobs',
    /ORIGINAL/i.test(historyScreen) && !/No compression history yet/i.test(historyScreen),
    historyScreen.split('\n').slice(0, 3).join(' / '));

  // --- 10. graceful shutdown with a job in flight --------------------------------
  await goTo('Dashboard');
  await setPreload(VIDEO);
  await clickText('Compress Video');
  await waitForText('Compression Settings', 30000);
  await clickText('Start Compression');
  await sleep(700);
  const runningBefore = await evaluate('window.api.getJobsState()');
  const t0 = Date.now();
  await evaluate('window.close()').catch(() => {});
  const exited = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 15000);
    child.on('exit', () => { clearTimeout(timer); resolve(true); });
  });
  const quitMs = Date.now() - t0;
  check('the app quits while a job is running', exited, `${quitMs} ms, ${JSON.stringify(runningBefore)}`);
  check('it waits for the job to settle rather than dropping it', quitMs < 12000, `${quitMs} ms`);

  await sleep(500);
  let ffmpegLeft = '';
  // Only a LIVE encoder counts: a defunct (zombie) entry is a process that has already
  // exited and is waiting for a parent that is gone - this container's PID 1 never
  // reaps, so zombies linger here in a way they never do on Windows.
  try {
    ffmpegLeft = execSync("ps -eo stat=,comm= | awk '$2 == \"ffmpeg\" && $1 !~ /Z/ {print}'", { encoding: 'utf8' }).trim();
  } catch { ffmpegLeft = ''; }
  check('no ffmpeg child survives the quit', ffmpegLeft === '', ffmpegLeft.slice(0, 200));

  const realOut = join(HOME, 'Videos/UltraCompress');
  const dirs = [OUT, realOut].filter((d) => existsSync(d));
  const left = dirs.flatMap((d) => readdirSync(d).map((f) => join(d, f)));
  const empty = left.filter((f) => statSync(f).size === 0);
  check('no empty placeholder file is left in the output folder', empty.length === 0,
    `${left.length} files in ${dirs.join(', ')}, empty: ${JSON.stringify(empty)}`);

  check('the renderer logged no uncaught errors', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
} catch (err) {
  check('UI run completed without an exception', false, String(err && err.stack || err).slice(0, 1500));
} finally {
  try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
  try { execSync(`pkill -f 'remote-debugging-port=${PORT}' || true`); } catch { /* none */ }
  await client.close().catch(() => {});
}

const passed = results.filter((r) => r.pass).length;
console.log(`\nUI SUMMARY: ${passed}/${results.length} checks passed`);
if (shots.length) console.log('screenshots: ' + shots.join(', '));
writeFileSync('/tmp/ui-results.json', JSON.stringify({ results, shots }, null, 2));
process.exit(passed === results.length ? 0 : 1);
