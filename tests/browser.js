// Checks the page in real Chrome, using the keyboard only. Needs Node 22 and Chrome, and no packages.
// Run: node tests/browser.js [folder for screenshots]
// Chrome is driven through its DevTools protocol: https://chromedevtools.github.io/devtools-protocol/
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const screenshots = process.argv[2] ?? 'screenshots';
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const WIDTHS = { desktop: 1280, tablet: 1000, phone: 360 };
const CASES = [
  {
    name: 'recommended',
    type: 'nvidia', device: 'rtx-3060', ram: '32', ramType: 'ddr4', task: 'chat',
    expected: ['Recommended for everyday chat', 'Ministral 3 14B', '/set parameter num_ctx 8192'],
  },
  {
    name: 'worth-trying',
    type: 'none', ram: '16', ramType: 'ddr4', task: 'chat',
    expected: ['Worth trying for everyday chat', 'Gemma 4 E2B'],
  },
  { name: 'invalid-zero', type: 'apple', device: 'm1', ram: '0', task: 'chat', invalid: true },
  { name: 'invalid-text', type: 'apple', device: 'm1', ram: 'e', task: 'chat', invalid: true },
];

// Web server for the page

const TYPES = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml',
};
const server = createServer((request, response) => {
  const { pathname } = new URL(request.url, 'http://localhost');
  const file = pathname === '/' ? 'index.html' : pathname.slice(1);
  try {
    const body = readFileSync(join(root, file));
    response.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'text/plain' }).end(body);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const site = `http://127.0.0.1:${server.address().port}`;

// Chrome, sending and receiving JSON messages that end with a zero byte

const profile = mkdtempSync(join(tmpdir(), 'inferfit-chrome-'));
const chrome = spawn(process.env.CHROME ?? 'google-chrome', [
  '--headless', '--remote-debugging-pipe', '--no-first-run', `--user-data-dir=${profile}`, 'about:blank',
], { stdio: ['ignore', 'ignore', 'inherit', 'pipe', 'pipe'] });
const chromeClosed = new Promise((resolve) => chrome.once('close', resolve));
chrome.once('error', (error) => { console.error(error.message); process.exit(1); });

const waiting = new Map();
const problems = [];
const requests = [];
let lastId = 0;
let isClosed = false;
chromeClosed.then(() => {
  isClosed = true;
  waiting.forEach(({ reject }) => reject(new Error('Chrome closed')));
});
let session;
let unread = '';
chrome.stdio[4].setEncoding('utf8').on('data', (text) => {
  const messages = (unread + text).split('\0');
  unread = messages.pop();
  for (const message of messages) receive(JSON.parse(message));
});

function receive({ id, result, error, method, params }) {
  if (id) {
    const { resolve, reject } = waiting.get(id);
    waiting.delete(id);
    return error ? reject(new Error(error.message)) : resolve(result);
  }
  if (method === 'Network.requestWillBeSent') requests.push(params.request.url);
  if (method === 'Runtime.exceptionThrown') problems.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
  if (method === 'Runtime.consoleAPICalled' && ['error', 'assert'].includes(params.type)) {
    problems.push(params.args.map((argument) => argument.value ?? argument.description).join(' '));
  }
  if (method === 'Log.entryAdded' && params.entry.level === 'error') problems.push(params.entry.text);
}

function send(method, params = {}) {
  if (isClosed) return Promise.reject(new Error('Chrome closed'));
  lastId += 1;
  chrome.stdio[3].write(`${JSON.stringify({ id: lastId, method, params, sessionId: session })}\0`);
  return new Promise((resolve, reject) => waiting.set(lastId, { resolve, reject }));
}

async function evaluate(expression) {
  const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (exceptionDetails) throw new Error(`${expression}: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
  return result.value;
}

async function waitFor(expression) {
  for (let tries = 0; tries < 100; tries += 1) {
    // The page may still be changing, so an error here means "not yet".
    if (await evaluate(expression).catch(() => false)) return;
    await pause(100);
  }
  throw new Error(`Waited 10 seconds for: ${expression}`);
}

// Keyboard

const KEYS = { Tab: ['Tab', 9], ArrowDown: ['ArrowDown', 40], ' ': ['Space', 32] };

async function press(key) {
  const [code, number] = KEYS[key] ?? [undefined, key.toUpperCase().charCodeAt(0)];
  const details = { key, code, windowsVirtualKeyCode: number };
  const text = key.length === 1 ? { text: key } : {};
  await send('Input.dispatchKeyEvent', { type: key.length === 1 ? 'keyDown' : 'rawKeyDown', ...details, ...text });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...details });
}

// Presses a key until a condition holds, and fails if it never does.
async function pressUntil(key, expression) {
  for (let presses = 0; presses < 60; presses += 1) {
    if (await evaluate(expression)) return;
    await press(key);
  }
  throw new Error(`Pressed ${key} 60 times without reaching: ${expression}`);
}

async function tabTo(selector) {
  await pressUntil('Tab', `document.activeElement.matches('${selector}')`);
  const focusIsVisible = await evaluate(`(() => {
    const element = document.activeElement;
    const shown = element.type === 'radio' ? element.closest('label') : element;
    return element.matches(':focus-visible') && getComputedStyle(shown).outlineStyle !== 'none';
  })()`);
  assert.ok(focusIsVisible, `Keyboard focus cannot be seen on ${selector}`);
}

async function pickRadio(name, value) {
  await tabTo(`input[name="${name}"]`);
  await press(' ');
  await pressUntil('ArrowDown', `document.querySelector('input[name="${name}"]:checked')?.value === '${value}'`);
}

async function pickOption(id, value) {
  await tabTo(`#${id}`);
  await pressUntil('ArrowDown', `document.getElementById('${id}').value === '${value}'`);
}

async function fillForm(example) {
  await pickRadio('type', example.type);
  if (example.device) await pickOption('device', example.device);
  await tabTo('#ram');
  for (const digit of example.ram) await press(digit);
  if (example.ramType) await pickOption('ram-type', example.ramType);
  await pickRadio('task', example.task);
}

// Checks

async function checkResult({ expected, invalid }) {
  const resultText = "document.querySelector('#results').innerText";
  if (invalid) {
    await waitFor("document.querySelector('#ram-error').textContent.startsWith('Enter your computer memory')");
    assert.equal(await evaluate("document.querySelector('#ram').getAttribute('aria-invalid')"), 'true');
    assert.equal(await evaluate("document.querySelector('.pick')"), null);
    return;
  }
  await waitFor("document.querySelector('.pick') !== null");
  const text = await evaluate(resultText);
  for (const phrase of expected) assert.ok(text.includes(phrase), `The result does not say "${phrase}"`);
  assert.ok(await evaluate("[...document.querySelectorAll('.pick .part')].every((part) => part.offsetWidth > 0)"),
    'The memory bar is not drawn');
  await waitFor(`document.querySelector('#announce').textContent.includes('${expected[1]}')`);
}

async function checkWidth(width, when) {
  const pageWidth = await evaluate('document.documentElement.scrollWidth');
  assert.ok(pageWidth <= width, `The page scrolls sideways ${when}: ${pageWidth} px wide in a ${width} px window`);
}

// Chrome cannot capture much more than 16,000 px at once, so very long pages are cut there.
async function saveScreenshot(name, width) {
  const { cssContentSize } = await send('Page.getLayoutMetrics');
  const { data } = await send('Page.captureScreenshot', {
    captureBeyondViewport: true,
    clip: { x: 0, y: 0, width, height: Math.min(cssContentSize.height, 16000), scale: 1 },
  });
  writeFileSync(join(screenshots, `${name}.png`), Buffer.from(data, 'base64'));
}

async function checkCase(example, size, width) {
  await send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: size === 'phone' });
  await send('Page.navigate', { url: `${site}/?${example.name}-${size}` });
  await waitFor(`location.search === '?${example.name}-${size}' && document.querySelector('.waiting') !== null`);
  await fillForm(example);
  await checkResult(example);
  await saveScreenshot(`${example.name}-${size}`, width);
  await checkWidth(width, 'with details closed');
  await evaluate("document.querySelectorAll('details').forEach((details) => { details.open = true; })");
  await checkWidth(width, 'with details open');
  if (example.name === 'recommended') await saveScreenshot(`details-open-${size}`, width);
}

// Proves that the content policy blocks other sites, and that this script notices when it does.
async function checkPolicyIsWatched() {
  await evaluate("fetch('https://example.com/').catch(() => {})");
  await pause(500);
  assert.ok(problems.some((problem) => problem.includes('Content Security Policy')), 'A blocked request was not noticed');
}

async function run() {
  mkdirSync(screenshots, { recursive: true });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  session = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId;
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  for (const domain of ['Page', 'Runtime', 'Log', 'Network']) await send(`${domain}.enable`);

  for (const example of CASES) {
    for (const [size, width] of Object.entries(WIDTHS)) {
      await checkCase(example, size, width);
      console.log(`Passed: ${example.name}, ${size}`);
    }
  }
  assert.ok(requests.includes(`${site}/data/catalogue.json`), 'The request log is not working');
  assert.deepEqual(requests.filter((url) => new URL(url).origin !== site), [], 'The page contacted another site');
  assert.deepEqual(problems, [], 'Chrome reported errors');
  await checkPolicyIsWatched();
  console.log('Passed: no errors, no requests to other sites, no sideways scroll');
}

try {
  await run();
} catch (error) {
  console.error(error, problems);
  process.exitCode = 1;
  if (session) await saveScreenshot('failure', WIDTHS.desktop).catch(() => {});
} finally {
  chrome.kill();
  await chromeClosed;
  server.close();
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
}
