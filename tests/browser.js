// Checks the page in real Chrome, using the keyboard only, and measures the contrast of its text. Needs Node 22 and Chrome, and no packages.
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

const WIDTHS = { desktop: 1280, tablet: 800, phone: 360 };
// Each case lists the controls to use, in page order, then what the result must and must not say.
const CASES = [
  {
    name: 'landing',
    steps: [],
    expected: ['Example only.', 'not your computer', 'Best match for everyday chat', 'Choose your own computer'],
    absent: ['ollama run'],
    announced: 'Example.',
    isExample: true,
  },
  {
    name: 'recommended',
    steps: [['type', 'nvidia'], ['device', 'rtx-3060'], ['ram-size', '32'], ['ram-type', 'ddr4']],
    expected: ['10 of 16 models should work well on your computer', 'Best match for everyday chat', 'Ministral 3 14B',
      'ollama run ministral-3:14b', '/set parameter num_ctx 8192', 'NVIDIA RTX 5060 Ti with 16 GB', 'More models', 'All 16 models, compared'],
    absent: ['Example'],
    announced: 'Ministral 3 14B',
  },
  {
    name: 'worth-trying',
    steps: [['type', 'none'], ['ram-size', '16'], ['ram-type', 'ddr4']],
    expected: ['Worth trying first for everyday chat', 'Gemma 4 E2B', 'we do not know how long it would take to start', '--think=false'],
    absent: ['Best match for everyday chat'],
    announced: 'Gemma 4 E2B',
  },
  {
    name: 'documents',
    steps: [['type', 'apple'], ['device', 'm1'], ['ram-size', '16'], ['task', 'documents']],
    expected: ['Worth trying first for long documents', 'it could take up to', 'any hidden reasoning before the answer', '/set parameter num_ctx 32768'],
    absent: ['Example'],
    announced: 'Worth trying first',
  },
  {
    name: 'mac-images',
    steps: [['type', 'apple'], ['device', 'm4'], ['ram-size', '16'], ['task', 'images']],
    expected: ['Ministral 3 14B is the largest model that would load, but it would be less comfortable to use. It would write at 8.2 to 12 tokens a second.'],
    absent: ['Example', 'It is borderline because .'],
    announced: 'Best match',
  },
  {
    name: 'slower-card',
    steps: [['type', 'nvidia'], ['device', 'rtx-5070'], ['ram-size', '32']],
    expected: ['More models, slower', 'It would write more slowly: 31 to 44 tokens a second instead of 43 to 62.',
      'Cannot say', 'The speed depends on your RAM type.'],
    absent: ['Example', 'Would help', 'Would not help'],
    announced: 'Best match',
  },
  {
    name: 'not-listed',
    steps: [['type', 'nvidia'], ['device', 'not-listed'], ['gpu', '12'], ['ram', '16']],
    expected: ['we cannot say how fast', 'speed unknown', 'This is not a ranking', 'would fit entirely on the graphics card',
      'Test your speed with Qwen3.5 2B'],
    absent: ['Best match', 'Worth trying first', 'Would an upgrade help?'],
    announced: 'we cannot say how fast',
  },
  {
    name: 'too-small',
    steps: [['type', 'none'], ['ram', '4'], ['ram-type', 'ddr4']],
    expected: ['need more memory than your computer can spare', 'What you can do', '8 GB of RAM'],
    absent: ['Best match for', 'ollama run'],
    announced: 'need more memory',
  },
  { name: 'invalid-zero', steps: [['type', 'apple'], ['device', 'm1'], ['ram', '0'], ['task', 'coding']], isInvalid: true },
  { name: 'invalid-text', steps: [['type', 'apple'], ['device', 'm1'], ['ram', 'e'], ['task', 'coding']], isInvalid: true },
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

const KEYS = { Tab: ['Tab', 9], ArrowDown: ['ArrowDown', 40], Enter: ['Enter', 13], ' ': ['Space', 32] };

async function press(key) {
  const [code, number] = KEYS[key] ?? [undefined, key.toUpperCase().charCodeAt(0)];
  const details = { key, code, windowsVirtualKeyCode: number };
  const text = key === 'Enter' ? '\r' : key;
  const typed = text.length === 1 ? { type: 'keyDown', text } : { type: 'rawKeyDown' };
  await send('Input.dispatchKeyEvent', { ...details, ...typed });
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

async function useControls(steps) {
  for (const [control, value] of steps) {
    if (['gpu', 'ram'].includes(control)) {
      await tabTo(`#${control}`);
      for (const digit of value) await press(digit);
    } else {
      await pickRadio(control, value);
    }
  }
}

// Checks

async function checkResult({ expected, absent, announced, isInvalid, isExample = false }) {
  if (isInvalid) {
    await waitFor("document.querySelector('#ram-error').textContent.startsWith('Enter your computer memory')");
    assert.equal(await evaluate("document.querySelector('#ram').getAttribute('aria-invalid')"), 'true');
    assert.equal(await evaluate("document.querySelector('.pick')"), null);
    return;
  }
  await waitFor(`document.querySelector('#announce').textContent.includes('${announced}')`);
  const text = await evaluate("document.querySelector('#fit').innerText");
  for (const phrase of expected) assert.ok(text.includes(phrase), `The result does not say "${phrase}"`);
  for (const phrase of absent) assert.ok(!text.includes(phrase), `The result should not say "${phrase}"`);
  if (isExample) await checkExampleComesFirst();
  assert.equal(await evaluate("document.querySelectorAll('.all details').length"), 16);
  assert.ok(await evaluate("[...document.querySelectorAll('.part, .need, .pace-range')].every((bar) => bar.offsetWidth > 0)"),
    'A bar is not drawn');
}

// A new visitor must read that this is an example before any result, on every screen size.
async function checkExampleComesFirst() {
  assert.ok(await evaluate(`(() => {
    const noteEnd = document.querySelector('#example').getBoundingClientRect().bottom;
    return [...document.querySelectorAll('.badge, #results > *')].every((result) => result.getBoundingClientRect().top >= noteEnd);
  })()`), 'A result comes before the example note');
  assert.equal(await evaluate("document.querySelector('#peek').textContent"), 'See an example result');
}

// Opens the first model and plays the pace sample, by keyboard.
async function checkResultControls() {
  await tabTo('.show-pace');
  await press('Enter');
  await waitFor("document.querySelector('.sample').textContent.startsWith('This is roughly how fast')");
  await tabTo('.all summary');
  await press('Enter');
  await waitFor("document.querySelector('.all details').open && document.querySelector('.all details table').offsetHeight > 0");
}

// Text that is wider than its button or label would cover what is next to it.
async function checkOverflow() {
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.tile *, .pill *, .badge')]
    .filter((element) => element.clientWidth > 0 && element.scrollWidth > element.clientWidth)
    .map((element) => element.textContent)`), [], 'Text does not fit in its button or label');
}

// Lists visible text whose contrast with the nearest solid background is below 4.5 to 1.
function findLowContrast() {
  const channels = (color) => color.match(/[\d.]+/g).map(Number);
  const luminance = (color) => {
    const [r, g, b] = channels(color).slice(0, 3)
      .map((value) => value / 255)
      .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const backgroundOf = (element) => {
    const color = getComputedStyle(element).backgroundColor;
    return (channels(color)[3] ?? 1) === 1 ? color : backgroundOf(element.parentElement);
  };
  const low = new Set();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const element = walker.currentNode.parentElement;
    if (!walker.currentNode.data.trim() || !element.checkVisibility()) continue;
    const [dark, light] = [getComputedStyle(element).color, backgroundOf(element)].map(luminance).sort((a, b) => a - b);
    const contrast = (light + 0.05) / (dark + 0.05);
    if (contrast < 4.5) low.add(`${contrast.toFixed(2)}: ${walker.currentNode.data.trim().slice(0, 40)}`);
  }
  return [...low];
}

// Jumps to the end of any movement, so that colours and sizes are final.
async function finishMotion() {
  await evaluate('document.getAnimations().forEach((animation) => animation.finish())');
}

async function checkContrast() {
  await finishMotion();
  assert.deepEqual(await evaluate(`(${findLowContrast})()`), [], 'Text is hard to read');
}

async function checkWidth(width, when) {
  const pageWidth = await evaluate('document.documentElement.scrollWidth');
  assert.ok(pageWidth <= width, `The page scrolls sideways ${when}: ${pageWidth} px wide in a ${width} px window`);
}

// Chrome cannot capture much more than 16,000 px at once, so very long pages are cut there.
async function scrollToView(selector) {
  await evaluate(`document.querySelector('${selector}').scrollIntoView({ block: 'center' });
    new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
}

// What a visitor sees in the window after scrolling, with the controls still in place.
async function saveWindow(name, selector) {
  await finishMotion();
  await scrollToView(selector);
  const { data } = await send('Page.captureScreenshot');
  writeFileSync(join(screenshots, `${name}.png`), Buffer.from(data, 'base64'));
}

async function saveScreenshot(name, width) {
  await finishMotion();
  await scrollToView('.masthead');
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
  await waitFor(`location.search === '?${example.name}-${size}' && document.querySelector('.example:not([hidden])') !== null`);
  await useControls(example.steps);
  await checkResult(example);
  await checkContrast();
  await checkOverflow();
  await saveScreenshot(`${example.name}-${size}`, width);
  await checkWidth(width, 'with details closed');
  if (example.name === 'recommended') {
    await saveWindow(`window-${size}`, '.pictures');
    await checkResultControls();
  }
  await evaluate("document.querySelectorAll('details').forEach((details) => { details.open = true; })");
  await checkWidth(width, 'with details open');
  await checkContrast();
  if (example.name === 'recommended') await saveScreenshot(`details-open-${size}`, width);
}

// With reduced motion, nothing may move after a change.
async function checkReducedMotion() {
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await send('Page.navigate', { url: `${site}/?reduced-motion` });
  await waitFor("location.search === '?reduced-motion' && document.querySelector('.pick') !== null");
  assert.equal(await evaluate('document.getAnimations().length'), 0, 'Something still moves');
  assert.equal(await evaluate("document.querySelector('.show-pace').offsetHeight"), 0);
}

// Proves that the content policy blocks other sites, and that this script notices when it does.
async function checkPolicyIsWatched() {
  await evaluate("fetch('https://example.com/').catch(() => {})");
  await pause(500);
  assert.ok(problems.some((problem) => problem.includes('Content Security Policy')), 'A blocked request was not noticed');
}

// Writes the banner that is uploaded by hand as the social preview on GitHub.
async function saveSocialPreview() {
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 640, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `${site}/docs/social-preview.html` });
  await waitFor("location.pathname === '/docs/social-preview.html' && document.readyState === 'complete'");
  await saveWindow('social-preview', 'svg');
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
  await checkReducedMotion();
  console.log('Passed: reduced motion');
  assert.ok(requests.includes(`${site}/data/catalogue.json`), 'The request log is not working');
  assert.deepEqual(requests.filter((url) => new URL(url).origin !== site), [], 'The page contacted another site');
  assert.deepEqual(problems, [], 'Chrome reported errors');
  await checkPolicyIsWatched();
  console.log('Passed: no errors, no requests to other sites, no sideways scroll');
  await saveSocialPreview();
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
