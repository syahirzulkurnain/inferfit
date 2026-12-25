// Reads the controls and draws the results. Calculation is in assess.js, rules in insights.js, sentences in words.js.
import { GIB, TASKS, findProblems, memoryBudget, memoryParts, recommend } from './assess.js';
import {
  READING_PACE, compareTasks, countLevels, levelOf, lighterChoice, smallestFirst, upgrades,
} from './insights.js';
import {
  LEVELS, OUTCOMES, PUBLISHERS, SUITABLE_WORDS, TASK_NAMES, computerText, gib, headline, insights, paceText, sentence,
  speedText, unknownSpeedText, upgradeText, verdictsFor, waitText,
} from './words.js';

// Shown until the visitor chooses a computer, and always labelled as an example.
const EXAMPLE = { type: 'apple', device: 'm4', ramGiB: 16 };

const SYMBOLS = { good: '✓', mixed: '!', bad: '✕', unknown: '?', off: '–' };
const PACE_SAMPLE = 'This is roughly how fast the words of an answer would appear. It uses the slow end of our estimate, so a real answer may come faster. If you can read along without waiting, the model is quick enough for you.';

const SOURCE_NAMES = {
  file: 'Model file',
  card: 'Model card',
  vision: 'Image file',
  ollama: 'Ollama tags',
  llamaArch: 'llama.cpp source code',
  cuda: 'NVIDIA speeds, llama.cpp community',
  rocm: 'AMD card memory, llama.cpp community',
  vulkan: 'AMD and laptop speeds, llama.cpp community',
  apple: 'Apple speeds, llama.cpp community',
  nvidia4060: 'RTX 4060 memory, NVIDIA',
  referenceModel: 'Reference model file',
};

const form = document.querySelector('#form');
const byId = (id) => document.getElementById(id);
const results = byId('results');
let catalogue;
let announceTimer;
let paceTimer;

// Builds an element. Text is always added as text, never as HTML.
function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  node.append(...children.flat().filter((child) => child !== null));
  return node;
}

// Controls

function chosen(name) {
  return form.querySelector(`input[name="${name}"]:checked`)?.value ?? null;
}

function numberFrom(input) {
  return input.value.trim() === '' ? NaN : Number(input.value);
}

// Undefined means the person has not chosen yet. Null means the device has no figures.
function readDevice() {
  const id = chosen('device');
  if (byId('device-field').hidden || id === 'not-listed') return null;
  return catalogue.devices.find((device) => device.id === id);
}

function readComputer() {
  return {
    type: chosen('type'),
    device: readDevice(),
    gpuGiB: numberFrom(byId('gpu')),
    ramGiB: numberFrom(byId('ram')),
    ramType: chosen('ram-type') || null,
  };
}

function devicePill(id, name, text) {
  return el('label', { class: 'pill' },
    el('input', { type: 'radio', name: 'device', value: id, 'aria-label': name }), el('span', {}, text));
}

// "NVIDIA RTX 4070 Ti SUPER" goes under "RTX 40 series", "AMD RX 7800 XT" under "RX 7000 series".
function seriesOf({ kind, name }) {
  const number = name.match(/\d+/)[0];
  if (kind === 'nvidia') return `RTX ${number.slice(0, 2)} series`;
  return kind === 'amd' ? `RX ${number[0]}000 series` : `M${number}`;
}

function showFieldsFor(type) {
  const devices = catalogue.devices.filter((device) => device.kind === type);
  const series = [...new Set(devices.map(seriesOf))];
  byId('device-label').textContent = type === 'apple' ? 'Which chip?' : 'Which card?';
  byId('devices').replaceChildren(
    ...series.map((name) => el('div', { class: 'series' },
      type === 'apple' ? null : el('p', {}, name),
      el('div', { class: 'pills' },
        devices.filter((device) => seriesOf(device) === name).map((device) =>
          devicePill(device.id, device.name, device.name.replace(/^(NVIDIA RTX|AMD RX|Apple) /, '')))))),
    el('div', { class: 'pills' }, devicePill('not-listed', 'Not listed', 'Not listed')),
  );
  byId('device-field').hidden = devices.length === 0;
  byId('gpu-field').hidden = type === 'apple' || type === 'none';
  byId('ram-field').hidden = false;
  byId('ram-type-field').hidden = type === 'apple';
  byId('laptop-note').hidden = type === 'apple';
  delete byId('gpu').dataset.visited;
  showDevice();
}

function showDevice() {
  const device = readDevice();
  byId('gpu').value = device?.memoryGiB.value ?? '';
  byId('device-note').textContent = device?.generateTps.note ?? '';
  showSize('gpu');
}

// Marks the size button that matches the typed amount, if there is one.
function showSize(id) {
  for (const button of form.querySelectorAll(`input[name="${id}-size"]`)) {
    button.checked = button.value === byId(id).value;
  }
}

// An empty field is only marked as wrong once the person has left it.
function showFieldErrors(problems) {
  for (const id of ['gpu', 'ram']) {
    const input = byId(id);
    const problem = problems.find(({ field }) => field === id);
    const visible = problem && (input.value !== '' || input.dataset.visited);
    byId(`${id}-error`).textContent = visible ? problem.message : '';
    input.setAttribute('aria-invalid', String(Boolean(visible)));
  }
}

// Shared pieces

function badge([word, tone]) {
  return el('span', { class: `badge ${tone}` }, el('span', { 'aria-hidden': 'true' }, SYMBOLS[tone]), ` ${word}`);
}

function statusTag(status) {
  return el('span', { class: `status ${status}` }, status);
}

// The status is left out when the value itself is "Unknown".
function valueWithStatus(text, status) {
  return [text, ' ', text === 'Unknown' ? null : statusTag(status)];
}

function sourceLink(figure, sources) {
  const url = sources[figure.source];
  return url ? el('a', { href: url }, SOURCE_NAMES[figure.source]) : '(no source)';
}

function verdictList(result, task, computer) {
  return el('ul', { class: 'verdicts' }, verdictsFor(result, task, computer).map(([question, words, reason]) =>
    el('li', {}, el('h4', {}, question), badge(words), el('p', {}, reason))));
}

function partsFor(result, task) {
  const parts = memoryParts(result.model, TASKS[task].context, task);
  return [
    ['file', 'Model file', parts.file],
    ['vision', 'Image file', parts.vision],
    ['conversation', 'Conversation', parts.conversation],
    ['working', 'Working space', parts.working],
  ].filter(([, , bytes]) => bytes > 0);
}

function downloadSize(result, task) {
  const { file, vision } = memoryParts(result.model, TASKS[task].context, task);
  return gib(file + vision);
}

// Memory and speed pictures

function place(node, start, end) {
  node.style.left = `${start * 100}%`;
  if (end !== undefined) node.style.width = `${(end - start) * 100}%`;
  return node;
}

// A tape measure from 0 to `end` bytes, with about eight numbers at most.
function ruler(end) {
  const step = [1, 2, 4, 8, 16, 32, 64, 128, 256].find((size) => end / GIB / size <= 8);
  const tape = el('div', { class: 'ruler', 'aria-hidden': 'true' });
  for (let mark = 0; mark * GIB <= end; mark += step) {
    const hasRoomForNumber = mark * GIB <= end * 0.9;
    tape.append(place(el('span', {}, hasRoomForNumber ? String(mark) : ''), (mark * GIB) / end));
  }
  return tape;
}

// What the model needs, laid against what the computer has.
function memoryPicture(result, computer, task) {
  const total = result.run.budget;
  const parts = partsFor(result, task);
  const bar = el('div', { class: 'memory-bar', 'aria-hidden': 'true' });
  let start = 0;
  for (const [kind, , bytes] of parts) {
    bar.append(place(el('span', { class: `part ${kind}` }), start / total, (start + bytes) / total));
    start += bytes;
  }
  if (result.run.where === 'split') {
    bar.append(place(el('span', { class: 'card-edge' }), memoryBudget(computer).gpu / total));
  }
  return el('figure', { class: 'picture' },
    el('figcaption', {}, el('strong', {}, 'Memory'),
      ` ${gib(result.need)} of the ${gib(total)} available, or ${Math.round((result.need / total) * 100)}%.`,
      result.run.where === 'split' ? ' The dark line marks where the graphics card is full.' : null),
    bar,
    ruler(total),
    el('ul', { class: 'legend' }, parts.map(([kind, label, bytes]) =>
      el('li', {}, el('span', { class: `swatch ${kind}`, 'aria-hidden': 'true' }), `${label} ${gib(bytes)}`))));
}

// Speeds from 1 to 100 tokens a second. Each step along the scale multiplies the speed.
function pacePicture({ speed }) {
  const position = (tokens) => Math.log(Math.min(Math.max(tokens, 1), 100)) / Math.log(100);
  const slow = Math.min(position(speed.slow), 0.97);
  const sample = el('p', { class: 'sample', 'aria-hidden': 'true' });
  const button = el('button', { type: 'button', class: 'show-pace' }, 'Show me this pace');
  button.addEventListener('click', () => playPace(sample, speed));
  return el('figure', { class: 'picture' },
    el('figcaption', {}, el('strong', {}, 'Writing speed'), ` ${paceText(speed)}.`),
    el('div', { class: 'pace-bar', 'aria-hidden': 'true' },
      place(el('span', { class: 'pace-range' }), slow, Math.max(position(speed.fast), slow + 0.03)),
      place(el('span', { class: 'reading-mark' }), position(READING_PACE))),
    el('div', { class: 'pace-labels', 'aria-hidden': 'true' },
      el('span', {}, 'Slower'),
      place(el('span', { class: 'reading-label' }, 'Reading pace'), position(READING_PACE)),
      el('span', {}, 'Faster')),
    button,
    sample);
}

function playPace(sample, speed) {
  clearInterval(paceTimer);
  const words = PACE_SAMPLE.split(' ');
  const wordsPerSecond = speed.slow * 0.75;
  let shown = 0;
  paceTimer = setInterval(() => {
    shown += 1;
    sample.textContent = words.slice(0, shown).join(' ');
    if (shown === words.length) clearInterval(paceTimer);
  }, 1000 / wordsPerSecond);
}

// Technical detail

function figureTable(caption, rows, sources) {
  return el('table', {},
    el('caption', {}, caption),
    el('thead', {}, el('tr', {}, ['Figure', 'Value, status and source'].map((name) => el('th', { scope: 'col' }, name)))),
    el('tbody', {}, rows.map(([name, figure, text]) =>
      el('tr', {},
        el('th', { scope: 'row' }, name),
        el('td', {}, valueWithStatus(text, figure.status), ' ', sourceLink(figure, sources),
          figure.note ? el('small', {}, figure.note) : null)))));
}

function modelFigures(model, task) {
  const number = (figure) => figure.value.toLocaleString('en');
  const cache = model.cache;
  const reasoning = { on: 'On by default', off: 'Off by default', optional: 'Optional', none: 'Not available' };
  return figureTable(`Figures for ${model.name}`, [
    ['Licence', model.licence, model.licence.value],
    ['File size', model.fileBytes, gib(model.fileBytes.value)],
    ['Compression', model.quantisation, model.quantisation.value],
    ['Image file', model.visionBytes, model.visionBytes.value ? gib(model.visionBytes.value) : 'None'],
    ['Parameters', model.parameters, number(model.parameters)],
    ['Parameters used per token', model.activeParameters, number(model.activeParameters)],
    ['Bytes read per token', model.readBytesPerToken, number(model.readBytesPerToken)],
    ['Longest context', model.maxContext, `${number(model.maxContext)} tokens`],
    ['Full cache, bytes per token', cache.fullBytesPerToken, number(cache.fullBytesPerToken)],
    ['Sliding cache, bytes per token', cache.slidingBytesPerToken, number(cache.slidingBytesPerToken)],
    ['Sliding window', cache.slidingWindow, cache.slidingWindow.value ? `${number(cache.slidingWindow)} tokens` : 'None'],
    ['Fixed state', cache.fixedStateBytes, `${number(cache.fixedStateBytes)} bytes`],
    ['Suits this task', model.tasks[task].level, SUITABLE_WORDS[model.tasks[task].level.value][0]],
    ['Hidden reasoning', model.thinking, reasoning[model.thinking.value] ?? 'Unknown'],
    ['Released', model.released, model.released.value],
    ['llama.cpp', model.runtimes['llama.cpp'], 'Supported'],
    ['Ollama', model.runtimes.ollama, model.runtimes.ollama.value],
    ['LM Studio', model.runtimes.lmStudio, 'Unknown'],
  ], { ...catalogue.sources, ...model.sources });
}

function deviceFigures(device) {
  return figureTable(`Figures for ${device.name}`, [
    ['Writing speed on the reference model', device.generateTps, `${device.generateTps.value} tokens a second`],
    ['Prompt speed on the reference model', device.promptTps, `${device.promptTps.value} tokens a second`],
    ['Graphics memory', device.memoryGiB, `${device.memoryGiB.value} GB`],
  ].filter(([, figure]) => figure.value !== null), catalogue.sources);
}

function modelDetails(result, task, computer) {
  return el('div', { class: 'model-body' },
    verdictList(result, task, computer),
    el('p', {}, `Memory for this task: ${partsFor(result, task)
      .map(([, label, bytes]) => `${label.toLowerCase()} ${gib(bytes)}`).join(' + ')} = ${gib(result.need)}.`),
    modelFigures(result.model, task));
}

// Opens a model in the list of all models.
function detailsLink({ model }) {
  const link = el('a', { href: `#model-${model.id}` }, 'See the calculation', el('span', { class: 'visually-hidden' }, ` for ${model.name}`));
  link.addEventListener('click', () => { byId(`model-${model.id}`).open = true; });
  return link;
}

// Results, in the order they appear

// Sits above the tasks, because they show results too.
function showExampleNote(computer) {
  byId('example').hidden = false;
  byId('example').replaceChildren(
    el('strong', {}, 'Example only.'),
    ` These results are for ${computerText(computer)}, not your computer. Choose yours to replace them.`);
}

// One square for each model, then the count of each level.
function overview(all, title, computer, task) {
  const counts = countLevels(all);
  const levels = Object.keys(LEVELS).filter((level) => counts[level]);
  return el('section', { class: 'sheet overview' },
    el('h2', {}, title),
    el('p', {}, `${sentence(TASK_NAMES[task])} on ${computerText(computer)}. These are estimates, not tests.`),
    el('div', { class: 'squares', 'aria-hidden': 'true' }, levels.flatMap((level) =>
      Array.from({ length: counts[level] }, () => el('span', { class: `square ${LEVELS[level][1]}` }, SYMBOLS[LEVELS[level][1]])))),
    el('ul', { class: 'counts' }, levels.map((level) =>
      el('li', {}, el('strong', { class: LEVELS[level][1] }, String(counts[level])), ` ${LEVELS[level][0].toLowerCase()}`))));
}

function bestCard(result, computer, task, title) {
  const { model } = result;
  const fact = (name, text, status) => el('div', {}, el('dt', {}, name), el('dd', {}, valueWithStatus(text, status)));
  return el('article', { class: 'sheet pick' },
    el('header', {},
      el('p', { class: 'pick-title' }, `${title} for ${TASK_NAMES[task]}`),
      el('h3', {}, model.name),
      el('p', { class: 'publisher' }, `By ${PUBLISHERS[model.publisher]}`, badge(LEVELS[levelOf(result)]))),
    el('div', { class: 'pictures' }, memoryPicture(result, computer, task), pacePicture(result)),
    el('dl', { class: 'facts' },
      fact('Writing speed', speedText(result.speed, task), 'estimated'),
      fact('Wait before it starts', waitText(result.wait, task), 'estimated'),
      fact('Download', downloadSize(result, task), model.fileBytes.status),
      fact('Licence', model.licence.value, model.licence.status)),
    el('p', {}, detailsLink(result)));
}

function smallCard(result, task, computer) {
  const { model, speed, need, run } = result;
  return el('li', { class: 'sheet' },
    el('h3', {}, model.name),
    el('p', {}, `By ${PUBLISHERS[model.publisher]}`),
    badge(LEVELS[levelOf(result)]),
    el('p', {}, speed ? `${paceText(speed)}.` : unknownSpeedText(computer)),
    el('div', { class: 'mini-bar', 'aria-hidden': 'true' }, place(el('span'), 0, need / run.budget)),
    el('p', { class: 'hint' }, `Uses ${gib(need)} of ${gib(run.budget)}. Download ${downloadSize(result, task)}.`),
    el('p', {}, detailsLink(result)));
}

function cardRow(title, text, chosenResults, task, computer) {
  return el('section', { class: 'cards' },
    el('h2', {}, title),
    text ? el('p', {}, text) : null,
    el('ul', {}, chosenResults.map((result) => smallCard(result, task, computer))));
}

function insightPanel(items) {
  return el('section', { class: 'sheet insights' },
    el('h2', {}, 'What this means'),
    el('ul', {}, items.map(({ title, text }) => el('li', {}, el('h3', {}, title), el('p', {}, text)))));
}

function upgradePanel(options, task) {
  if (!options.length) return null;
  return el('section', { class: 'sheet upgrades' },
    el('h2', {}, 'Would an upgrade help?'),
    el('p', {}, 'We ran the same assessment again with one part changed.'),
    el('ul', {}, options.map((option) => {
      const { name, answer, tone, text, caveat } = upgradeText(option, task);
      return el('li', {}, el('h3', {}, name), badge([answer, tone]), el('p', {}, text), el('p', { class: 'hint' }, caveat));
    })));
}

// Next steps

function command(text) {
  const button = el('button', { type: 'button' }, 'Copy');
  button.setAttribute('aria-label', `Copy ${text}`);
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(text);
      button.textContent = 'Copied';
    } catch {
      button.textContent = 'Copy failed';
    }
  });
  return el('div', { class: 'command' }, el('code', {}, text), button);
}

function thinkingNote(model) {
  const thinking = {
    on: 'This model reasons in hidden text before it answers',
    optional: 'Ollama may turn on hidden reasoning for this model',
    off: 'Ollama may turn on hidden reasoning for this model',
  }[model.thinking.value];
  if (!thinking) return null;
  const [option, effect] = model.publisher === 'openai'
    ? ['--think=low', 'shorten it']
    : ['--think=false', 'turn it off'];
  return el('p', { class: 'aside' }, `${thinking}, so answers can take longer than these figures suggest. To ${effect}, add `,
    el('code', {}, option), ' to the command.');
}

// The Ollama command runs a shorter conversation than the result assumes, unless told otherwise.
function trySteps(result, task, lighter, larger = null) {
  const { model } = result;
  const step = (title, ...content) => el('li', {}, el('h3', {}, title), ...content);
  return el('section', { class: 'sheet steps' },
    el('h2', {}, larger ? `Test your speed with ${model.name}` : `Try ${model.name}`),
    el('ol', {},
      step('Install Ollama', el('p', {}, 'It is an app that downloads and runs models on your own computer. Get it from ',
        el('a', { href: 'https://ollama.com/download' }, 'ollama.com'), '.')),
      step('Start the model', el('p', {}, `Open a terminal and run this. The first time, it downloads about ${downloadSize(result, task)}.`),
        command(`ollama run ${model.runtimes.ollama.value}`), thinkingNote(model)),
      step('Set the conversation length', el('p', {}, 'Type this before your first message. Without it, Ollama may use a shorter conversation and lose part of your text.'),
        command(`/set parameter num_ctx ${TASKS[task].context}`)),
      step('Give it a real job', el('p', {}, 'Ask for something you know well, so you can judge the answer.',
        lighter ? ` If it feels slow, try ${lighter.model.name}, which is smaller and faster:` : null,
        larger ? ` If it writes quickly, move up to the next size, ${larger.model.name}:` : null),
        lighter || larger ? command(`ollama run ${(lighter ?? larger).model.runtimes.ollama.value}`) : null)),
    el('p', { class: 'hint' }, 'Ollama’s copy may be larger than the file we list and need more memory. For other apps, download the ',
      el('a', { href: model.sources.file }, 'model file'), '. The publisher describes it in the ',
      el('a', { href: model.sources.card }, 'model card'), '.'));
}

function noFitSteps(computer, task, hasUpgrades) {
  const easier = compareTasks(catalogue, computer).filter((entry) => entry.task !== task && entry.pick);
  return el('section', { class: 'sheet steps' },
    el('h2', {}, 'What you can do'),
    el('ul', {},
      easier.length ? el('li', {}, `Try another task. For ${TASK_NAMES[easier[0].task]}, start with ${easier[0].pick.model.name}.`) : null,
      hasUpgrades ? el('li', {}, 'Compare the upgrades above.') : null,
      el('li', {}, 'Use an AI service on the web instead. It does not depend on your computer’s memory, but your text leaves your computer.')));
}

function exampleSteps() {
  return el('section', { class: 'sheet steps' },
    el('h2', {}, 'What to do next'),
    el('p', {}, 'Choose your own computer. You will get the commands to try your best match here.'),
    el('p', {}, el('a', { href: '#hardware-title' }, 'Choose your computer')));
}

// Every model as a bar against the same tape. Bars too long for the chart end in a cut edge.
function allModels(all, computer, task) {
  const { gpu, ram } = memoryBudget(computer);
  const total = gpu + ram;
  const largestNeed = Math.max(...all.map((result) => result.need));
  const end = Math.min(largestNeed, Math.max(total, 8 * GIB) * 1.25);
  const room = (kind, bytes) => place(el('span', { class: `room ${kind}` }), 0, Math.min(bytes / end, 1));
  const row = (result) => {
    const [, tone] = LEVELS[levelOf(result)];
    const bar = place(el('span', { class: `need ${tone}${result.need > end ? ' cut' : ''}` }), 0, Math.min(result.need / end, 1));
    return el('details', { id: `model-${result.model.id}` },
      el('summary', {},
        el('span', { class: 'model-name' }, result.model.name),
        el('span', { class: 'track', 'aria-hidden': 'true' }, ram ? room('ram', total) : null, gpu ? room('card', gpu) : null, bar),
        el('span', { class: 'model-need' }, gib(result.need)),
        badge(LEVELS[levelOf(result)])),
      modelDetails(result, task, computer));
  };
  const key = [
    gpu ? ['card', computer.type === 'apple' ? `Memory for models, ${gib(gpu)}` : `Graphics card, ${gib(gpu)}`] : null,
    ram ? ['ram', `${gpu ? 'Plus slower RAM' : 'RAM for models'}, ${gib(total)}${gpu ? ' in all' : ''}`] : null,
  ].filter(Boolean);
  return el('section', { class: 'sheet all' },
    el('h2', {}, `All ${all.length} models, compared`),
    el('p', {}, 'Each bar is the memory a model needs for this task. The shaded part is what this computer can give it. Open a model for its calculation, figures and sources.'),
    el('ul', { class: 'legend' }, key.map(([kind, text]) =>
      el('li', {}, el('span', { class: `swatch room-${kind}`, 'aria-hidden': 'true' }), text))),
    el('div', { class: 'chart-head' }, ruler(end)),
    smallestFirst(all).map(row));
}

function showTasks(computer) {
  for (const { task, outcome, pick } of compareTasks(catalogue, computer)) {
    byId(`task-${task}`).replaceChildren(badge(OUTCOMES[outcome]), pick ? ` ${pick.model.name}` : '');
  }
}

function clearTasks() {
  for (const task in TASKS) byId(`task-${task}`).replaceChildren();
}

function showResults(computer, task, isExample) {
  const assessment = recommend(catalogue, computer, task);
  const { outcome, results: all, ranked, unknown } = assessment;
  const [pick, ...others] = ranked;
  const smallest = smallestFirst(unknown);
  const title = headline(assessment, isExample ? 'this example computer' : 'your computer');
  const pickTitle = outcome === 'recommended' ? 'Best match' : 'Worth trying first';

  const panels = [overview(all, title, computer, task)];
  if (pick) {
    panels.push(bestCard(pick, computer, task, pickTitle));
    if (others.length) panels.push(cardRow('Also worth a look', null, others.slice(0, 2), task, computer));
  } else if (smallest.length === 1) {
    panels.push(cardRow('This one fits in memory', null, smallest, task, computer));
  } else if (smallest.length) {
    panels.push(cardRow('These fit in memory', 'Smallest first, because smaller models are usually faster. This is not a ranking.', smallest.slice(0, 3), task, computer));
  }
  const options = upgrades(catalogue, computer, task);
  panels.push(insightPanel(insights(catalogue, computer, task, assessment)), upgradePanel(options, task));
  if (isExample) panels.push(exampleSteps());
  else if (pick) panels.push(trySteps(pick, task, lighterChoice(ranked)));
  else if (smallest.length) panels.push(trySteps(smallest[0], task, null, smallest[1]));
  else panels.push(noFitSteps(computer, task, options.length > 0));
  panels.push(allModels(all, computer, task));
  if (computer.device) panels.push(el('details', { class: 'sheet' },
    el('summary', {}, `Speed figures used for ${computer.device.name}`), deviceFigures(computer.device)));

  if (isExample) showExampleNote(computer);
  showTasks(computer);
  results.replaceChildren(...panels.filter(Boolean));
  if (isExample) byId('peek').textContent = 'See an example result';
  else byId('peek').textContent = pick ? `${pickTitle}: ${pick.model.name}` : OUTCOMES[outcome][0];
  announce(`${isExample ? 'Example. ' : ''}${title}${pick ? ` ${pickTitle}: ${pick.model.name}.` : ''}`);
}

function showWaiting(problems) {
  const messages = problems.map((problem) => problem.message);
  clearTasks();
  byId('peek').textContent = messages[0];
  results.replaceChildren(el('div', { class: 'sheet waiting' },
    el('h2', {}, 'Almost there'),
    el('ul', {}, messages.map((message) => el('li', {}, message)))));
  announce(messages.join(' '));
}

function showMessage(title, text) {
  results.replaceChildren(el('div', { class: 'sheet' }, el('h2', {}, title), el('p', {}, text)));
}

// Waits until typing stops, so a screen reader hears one message per change.
function announce(message) {
  clearTimeout(announceTimer);
  announceTimer = setTimeout(() => { byId('announce').textContent = message; }, 700);
}

function update() {
  clearInterval(paceTimer);
  const computer = readComputer();
  const task = chosen('task');
  if (!computer.type) {
    const device = catalogue.devices.find(({ id }) => id === EXAMPLE.device);
    return showResults({ ...EXAMPLE, device }, task, true);
  }
  byId('example').hidden = true;
  const problems = findProblems(computer);
  showFieldErrors(problems);
  return problems.length ? showWaiting(problems) : showResults(computer, task, false);
}

function showReference() {
  byId('checked').textContent = catalogue.checked;
  byId('status-meanings').replaceChildren(...Object.entries(catalogue.statusMeaning).flatMap(([status, meaning]) =>
    [el('dt', {}, statusTag(status)), el('dd', {}, meaning)]));
  byId('shared-sources').replaceChildren(...Object.entries(catalogue.sources).map(([key, url]) =>
    el('li', {}, el('a', { href: url }, SOURCE_NAMES[key]))));
}

// Keeps the controls in view while the results scroll. A panel taller than the window stops at its bottom edge.
function placePanel() {
  const panel = byId('hardware');
  panel.style.top = `${Math.min(16, window.innerHeight - panel.offsetHeight - 16)}px`;
}

function handleInput({ target }) {
  if (target.name === 'type') showFieldsFor(target.value);
  if (target.name === 'device') showDevice();
  for (const id of ['gpu', 'ram']) {
    if (target.name === `${id}-size`) byId(id).value = target.value;
    if (target.id === id) showSize(id);
  }
  update();
}

async function start() {
  try {
    const response = await fetch('data/catalogue.json');
    if (!response.ok) throw new Error(`Catalogue returned ${response.status}`);
    catalogue = await response.json();
  } catch (error) {
    console.error(error);
    showMessage('The model list did not load.',
      'Reload the page. If you opened the file directly, serve the folder with a local web server instead.');
    return;
  }
  showReference();
  if (chosen('type')) showFieldsFor(chosen('type'));
  new ResizeObserver(placePanel).observe(byId('hardware'));
  window.addEventListener('resize', placePanel);
  form.addEventListener('input', handleInput);
  form.addEventListener('focusout', ({ target }) => {
    if (!['gpu', 'ram'].includes(target.id)) return;
    target.dataset.visited = 'true';
    showFieldErrors(findProblems(readComputer()));
  });
  form.addEventListener('submit', (event) => event.preventDefault());
  update();
}

start();
