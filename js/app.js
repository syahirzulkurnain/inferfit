// Reads the form and draws the results. All calculation is in assess.js.
import { GIB, TASKS, findProblems, memoryBudget, memoryParts, recommend, whyNotLarger } from './assess.js';

const TASK_NAMES = {
  chat: 'everyday chat and writing',
  coding: 'coding help',
  documents: 'long documents',
  images: 'understanding images',
};

// Each verdict word has a tone, which sets its colour and symbol.
const FIT_WORDS = { yes: ['Yes', 'good'], tight: ['Tight', 'mixed'], no: ['No', 'bad'] };
const USABLE_WORDS = {
  comfortable: ['Comfortable', 'good'],
  acceptable: ['Acceptable', 'good'],
  borderline: ['Borderline', 'mixed'],
  no: ['Too slow', 'bad'],
  unknown: ['Unknown', 'unknown'],
  'not reached': ['Not reached', 'unknown'],
};
const SUITABLE_WORDS = { strong: ['Yes', 'good'], partial: ['Partly', 'mixed'], none: ['No', 'bad'] };
const SYMBOLS = { good: '✓', mixed: '!', bad: '✕', unknown: '?' };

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

// Builds an element. Text is always added as text, never as HTML.
function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  node.append(...children.flat().filter((child) => child !== null));
  return node;
}

// Form

function chosen(name) {
  return form.querySelector(`input[name="${name}"]:checked`)?.value ?? null;
}

function numberFrom(input) {
  return input.value.trim() === '' ? NaN : Number(input.value);
}

// Undefined means the person has not chosen yet. Null means the device has no figures.
function readDevice() {
  const id = byId('device').value;
  if (byId('device-field').hidden || id === 'not-listed') return null;
  return catalogue.devices.find((device) => device.id === id);
}

function readComputer() {
  return {
    type: chosen('type'),
    device: readDevice(),
    gpuGiB: numberFrom(byId('gpu')),
    ramGiB: numberFrom(byId('ram')),
    ramType: byId('ram-type').value || null,
  };
}

function showFieldsFor(type) {
  const devices = catalogue.devices.filter((device) => device.kind === type);
  byId('device-label').textContent = type === 'apple' ? 'Chip' : 'Graphics card';
  byId('device').replaceChildren(
    el('option', { value: '' }, 'Choose one'),
    ...devices.map((device) => el('option', { value: device.id }, device.name)),
    el('option', { value: 'not-listed' }, 'Not listed'),
  );
  byId('device-field').hidden = devices.length === 0;
  byId('gpu-field').hidden = type === 'apple' || type === 'none';
  byId('ram-field').hidden = false;
  byId('ram-type-field').hidden = type === 'apple';
  byId('laptop-note').hidden = type === 'apple';
  delete byId('device').dataset.visited;
  showDevice();
}

function showDevice() {
  const device = readDevice();
  byId('gpu').value = device?.memoryGiB.value ?? '';
  byId('device-note').textContent = device?.generateTps.note ?? '';
}

// An empty field is only marked as wrong once the person has left it.
function showFieldErrors(problems) {
  for (const id of ['device', 'gpu', 'ram']) {
    const input = byId(id);
    const problem = problems.find(({ field }) => field === id);
    const visible = problem && (input.value !== '' || input.dataset.visited);
    byId(`${id}-error`).textContent = visible ? problem.message : '';
    input.setAttribute('aria-invalid', String(Boolean(visible)));
  }
}

// Wording

const gib = (bytes) => `${(bytes / GIB).toFixed(bytes < 10 * GIB ? 2 : 1)} GiB`;
const short = (value) => (value < 10 ? value.toFixed(1) : String(Math.round(value)));

function speedText(speed) {
  if (!speed) return 'Unknown';
  if (speed.slow > 100) return 'Over 100 tokens a second';
  const fast = speed.fast > 100 ? 'over 100' : short(speed.fast);
  return `${short(speed.slow)} to ${fast} tokens a second`;
}

function waitText(wait) {
  if (!wait) return 'Unknown';
  if (wait.longest < 1) return 'Under 1 second';
  return `${short(wait.shortest)} to ${short(wait.longest)} seconds`;
}

const PLACES = {
  gpu: 'on the GPU',
  ram: 'in RAM',
  split: 'split between the graphics card and slower RAM',
};

function loadReason({ load }) {
  return load.fit === 'no'
    ? `Even a short conversation needs more than the ${gib(load.budget)} available.`
    : `Fits ${PLACES[load.where]} with a short conversation.`;
}

function runReason({ run, need }) {
  if (run.fit === 'no') return `This task needs ${gib(need)}. You have ${gib(run.budget)} available.`;
  return `This task needs ${gib(need)} of ${gib(run.budget)} available, ${PLACES[run.where]}.`;
}

function usableReason({ usable, speed, wait }, task) {
  if (usable === 'not reached') return 'It cannot run, so speed does not matter.';
  if (usable === 'unknown') return 'We have no speed figure for this hardware, so we do not guess.';
  const { minSpeed, maxWait } = TASKS[task];
  const first = `Writes at ${speedText(speed).toLowerCase()}. This task needs at least ${short(minSpeed)}.`;
  if (task === 'images') return `${first} The wait for the first word was not assessed.`;
  if (!wait) return `${first} The wait for the first word is unknown.`;
  return `${first} Wait for the first word: ${waitText(wait).toLowerCase()}. Our limit is ${maxWait}.`;
}

function suitableReason({ model, suitable }, task) {
  if (task === 'images' && model.visionBytes.value === null) return 'It has no image file, so we treat it as text only.';
  const evidence = model.tasks[task];
  if (evidence.quote) return `The publisher says: “${evidence.quote.replaceAll('**', '')}”.`;
  return suitable === 'none' ? 'The publisher does not name this kind of task as an intended use.' : evidence.level.note;
}

function largerModelText(larger, pick, task) {
  const name = larger.model.name;
  switch (whyNotLarger(larger, pick)) {
    case 'cannot run':
      return `${name} loads, but this task needs ${gib(larger.need)} and you have ${gib(larger.run.budget)} available.`;
    case 'speed unknown':
      return `${name} loads, but we have no speed figure for the way it would run. Choose your RAM type if you know it.`;
    case 'not usable':
      return `${name} loads, but it would be too slow. ${usableReason(larger, task)}`;
    case 'not suitable':
      return `${name} loads, but it does not suit this task. ${suitableReason(larger, task)}`;
    case 'less usable':
      return larger.run.where === 'split'
        ? `${name} loads, but it needs ${gib(larger.need)}. That is more than your graphics card can hold, so part of it would run from slower RAM.`
        : `${name} loads, but it would be less comfortable to use. ${usableReason(larger, task)}`;
    case 'weaker evidence':
      return `${name} would run, but its publisher says less about this task than the publisher of ${pick.model.name} does.`;
    case 'tight memory':
      return `${name} would run, but it would leave almost no spare memory.`;
    default:
      return `${name} would run, but more slowly. ${usableReason(larger, task)}`;
  }
}

// Shared pieces

function badge([word, tone]) {
  return el('span', { class: `badge ${tone}` }, el('span', { 'aria-hidden': 'true' }, SYMBOLS[tone]), ` ${word}`);
}

function statusTag(status) {
  return el('span', { class: `status ${status}` }, status);
}

function sourceLink(figure, sources) {
  const url = sources[figure.source];
  return url ? el('a', { href: url }, SOURCE_NAMES[figure.source]) : '(no source)';
}

function verdictsFor(result, task) {
  return [
    ['Load', FIT_WORDS[result.load.fit], loadReason(result)],
    ['Run', FIT_WORDS[result.run.fit], runReason(result)],
    ['Usable', USABLE_WORDS[result.usable], usableReason(result, task)],
    ['Suitable', SUITABLE_WORDS[result.suitable], suitableReason(result, task)],
  ];
}

function verdictList(result, task) {
  return el('ul', { class: 'verdicts' }, verdictsFor(result, task).map(([question, words, reason]) =>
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

// The tape measure: what the model needs, laid against what the computer has.
function tape(result, computer, task) {
  const total = result.run.budget;
  const percent = (bytes) => `${(bytes / total) * 100}%`;
  const parts = partsFor(result, task);
  const step = [1, 2, 4, 8, 16, 32, 64, 128, 256].find((size) => total / GIB / size <= 8);

  const bar = el('div', { class: 'tape-bar', 'aria-hidden': 'true' });
  for (const [kind, , bytes] of parts) {
    const segment = el('span', { class: `part ${kind}` });
    segment.style.width = percent(bytes);
    bar.append(segment);
  }
  const ruler = el('div', { class: 'tape-ruler', 'aria-hidden': 'true' });
  for (let mark = 0; mark * GIB <= total; mark += step) {
    const hasRoomForNumber = mark * GIB <= total * (mark < 100 ? 0.91 : 0.88);
    const tick = el('span', {}, hasRoomForNumber ? String(mark) : '');
    tick.style.left = percent(mark * GIB);
    ruler.append(tick);
  }
  if (result.run.where === 'split') {
    const edge = el('span', { class: 'gpu-edge' });
    edge.style.left = percent(memoryBudget(computer).gpu);
    bar.append(edge);
  }
  const share = Math.round((result.need / total) * 100);
  return el('figure', { class: 'tape' },
    el('figcaption', {}, `Uses ${gib(result.need)} of the ${gib(total)} available, or ${share}%.`,
      result.run.where === 'split' ? ' The dark line marks where your graphics card is full.' : null),
    bar,
    ruler,
    el('ul', { class: 'legend' }, parts.map(([kind, label, bytes]) =>
      el('li', {}, el('span', { class: `swatch ${kind}`, 'aria-hidden': 'true' }), `${label} ${gib(bytes)}`))));
}

// The status is left out when the value itself is "Unknown".
function valueWithStatus(text, status) {
  return [text, ' ', text === 'Unknown' ? null : statusTag(status)];
}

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

// Results

// Waits until typing stops, so a screen reader hears one message per change.
function announce(message) {
  clearTimeout(announceTimer);
  announceTimer = setTimeout(() => { byId('announce').textContent = message; }, 700);
}

function computerText(computer) {
  const parts = [];
  if (computer.device) parts.push(computer.device.name);
  if (!byId('gpu-field').hidden) parts.push(`${computer.gpuGiB} GB of graphics memory`);
  parts.push(`${computer.ramGiB} GB of ${computer.type === 'apple' ? 'memory' : 'RAM'}`);
  return parts.join(', ');
}

// The Ollama command runs a shorter conversation than the result assumes, unless told otherwise.
function ollamaSteps(model, task) {
  const context = TASKS[task].context;
  const thinking = {
    on: 'This model reasons in hidden text before it answers',
    optional: 'Ollama may turn on hidden reasoning for this model',
    off: 'Ollama may turn on hidden reasoning for this model',
  }[model.thinking.value];
  const [option, effect] = model.publisher === 'openai'
    ? ['--think=low', 'shorten it']
    : ['--think=false', 'turn it off'];
  return el('section', { class: 'try' },
    el('h4', {}, 'Try it with Ollama'),
    el('ol', {},
      el('li', {}, 'Start the model: ', el('code', {}, `ollama run ${model.runtimes.ollama.value}`)),
      el('li', {}, 'Before your first message, set the conversation length this result assumes: ',
        el('code', {}, `/set parameter num_ctx ${context}`))),
    el('p', {}, 'Without step 2, Ollama may use a shorter conversation and lose part of your text. Ollama’s copy may also be larger than the file above and need more memory.'),
    thinking
      ? el('p', { class: 'aside' }, `${thinking}, so answers can take longer than these figures suggest. To ${effect}, add `,
        el('code', {}, option), ' to the command in step 1.')
      : null);
}

function pickCard(result, computer, task, title) {
  const { model } = result;
  const fact = (name, figure, value) =>
    el('div', {}, el('dt', {}, name), el('dd', {}, valueWithStatus(value, figure.status)));
  const estimated = { status: 'estimated' };
  return el('article', { class: 'panel pick' },
    el('p', { class: 'pick-title' }, `${title} for ${TASK_NAMES[task]}`),
    el('h3', {}, model.name),
    el('p', {}, `For ${computerText(computer)}.`,
      computer.device?.generateTps.note ? ` ${computer.device.generateTps.note}` : null),
    verdictList(result, task),
    tape(result, computer, task),
    el('dl', { class: 'facts' },
      fact('Writing speed', estimated, speedText(result.speed)),
      fact('Wait for first word', estimated, waitText(result.wait)),
      fact('Model file size', model.fileBytes, gib(partsFor(result, task)
        .filter(([kind]) => kind === 'file' || kind === 'vision')
        .reduce((sum, [, , bytes]) => sum + bytes, 0))),
      fact('Licence', model.licence, model.licence.value)),
    ollamaSteps(model, task),
    el('p', {}, 'For other apps, download the ', el('a', { href: model.sources.file }, 'model file'),
      '. The publisher describes it in the ', el('a', { href: model.sources.card }, 'model card'), '.'));
}

function largerPanel(largest, pick, task) {
  return el('section', { class: 'panel larger' },
    el('h3', {}, 'Why not something bigger?'),
    el('p', {}, largest === pick
      ? `${pick.model.name} is already the largest model in our list that your computer can load.`
      : largerModelText(largest, pick, task)));
}

function alternativesPanel(alternatives) {
  return el('section', { class: 'alternatives' },
    el('h3', {}, 'Also worth a look'),
    el('ul', {}, alternatives.map((result) =>
      el('li', { class: 'panel' },
        el('h4', {}, result.model.name),
        badge(USABLE_WORDS[result.usable]),
        el('p', {}, `${speedText(result.speed)}, using ${gib(result.need)}.`)))));
}

function messagePanel(title, text, models = []) {
  return el('section', { class: 'panel' },
    el('h3', {}, title),
    el('p', {}, text),
    models.length ? el('ul', {}, models.map((result) =>
      el('li', {}, `${result.model.name}, needs ${gib(result.need)}`))) : null);
}

function allModels(all, task) {
  return el('section', { class: 'all' },
    el('h3', {}, `All ${all.length} models`),
    el('p', {}, 'Open a model to see its calculation, figures and sources.'),
    all.map((result) => el('details', {},
      el('summary', {},
        el('span', { class: 'model-name' }, result.model.name),
        verdictsFor(result, task).map(([question, words]) =>
          el('span', {}, el('span', { class: 'cell-name' }, `${question} `), badge(words)))),
      el('div', { class: 'model-body' },
        verdictList(result, task),
        el('p', {}, `Memory for this task: ${partsFor(result, task)
          .map(([, label, bytes]) => `${label.toLowerCase()} ${gib(bytes)}`).join(' + ')} = ${gib(result.need)}.`),
        modelFigures(result.model, task)))));
}

function showResults(computer, task) {
  const { outcome, results: all, ranked, largest, unknown } = recommend(catalogue, computer, task);
  const panels = [];
  let summary;
  if (ranked.length) {
    const title = outcome === 'recommended' ? 'Recommended' : 'Worth trying';
    const [pick, ...others] = ranked;
    summary = `${title}: ${pick.model.name}. Uses ${gib(pick.need)} of ${gib(pick.run.budget)}.`;
    panels.push(pickCard(pick, computer, task, title), largerPanel(largest, pick, task));
    if (others.length) panels.push(alternativesPanel(others.slice(0, 2)));
  } else if (outcome === 'speed unknown') {
    summary = 'These models should run, but their speed is unknown.';
    panels.push(messagePanel(summary,
      `We have no speed figure for this hardware, so there is no top pick.${computer.type === 'none' ? ' Choose your RAM type if you know it.' : ''} Smaller models are usually faster. These fit in memory:`, unknown));
  } else if (outcome === 'none usable') {
    summary = 'Nothing here would work well for this task.';
    panels.push(messagePanel(summary,
      `Your computer can load up to ${largest.model.name}, but no suitable model would both fit this task and run fast enough. Try a lighter task, such as everyday chat.`));
  } else {
    summary = 'Your memory is too small for these models.';
    const { gpu, ram } = memoryBudget(computer);
    panels.push(messagePanel(summary,
      `After leaving room for the system, ${gib(gpu + ram)} is available. Even the smallest model here needs more.`));
  }
  if (computer.device) panels.push(el('details', { class: 'panel' },
    el('summary', {}, `Speed figures used for ${computer.device.name}`), deviceFigures(computer.device)));
  panels.push(allModels(all, task));
  results.replaceChildren(...panels);
  announce(`For ${computerText(computer)}, ${TASK_NAMES[task]}: ${summary}`);
}

function showWaiting(message) {
  results.replaceChildren(el('div', { class: 'panel waiting' },
    el('p', {}, message),
    el('ul', {}, ['Can it load?', 'Can it run?', 'Is it usable?', 'Is it suitable?'].map((question) =>
      el('li', {}, question)))));
  announce(message);
}

function update() {
  const computer = readComputer();
  const task = chosen('task');
  if (!computer.type) return showWaiting('Choose your computer to begin. We will answer four questions about every model.');
  const problems = findProblems(computer);
  showFieldErrors(problems);
  if (problems.length) return showWaiting(problems.map((problem) => problem.message).join(' '));
  if (!task) return showWaiting('Now choose a task.');
  return showResults(computer, task);
}

function showReference() {
  byId('checked').textContent = catalogue.checked;
  byId('status-meanings').replaceChildren(...Object.entries(catalogue.statusMeaning).flatMap(([status, meaning]) =>
    [el('dt', {}, statusTag(status)), el('dd', {}, meaning)]));
  byId('shared-sources').replaceChildren(...Object.entries(catalogue.sources).map(([key, url]) =>
    el('li', {}, el('a', { href: url }, SOURCE_NAMES[key]))));
}

async function start() {
  try {
    const response = await fetch('data/catalogue.json');
    if (!response.ok) throw new Error(`Catalogue returned ${response.status}`);
    catalogue = await response.json();
  } catch (error) {
    console.error(error);
    results.replaceChildren(messagePanel('The model list did not load.',
      'Reload the page. If you opened the file directly, serve the folder with a local web server instead.'));
    return;
  }
  showReference();
  if (chosen('type')) showFieldsFor(chosen('type'));
  form.addEventListener('input', (event) => {
    if (event.target.name === 'type') showFieldsFor(event.target.value);
    if (event.target.id === 'device') showDevice();
    update();
  });
  form.addEventListener('focusout', (event) => {
    if (!['device', 'gpu', 'ram'].includes(event.target.id)) return;
    event.target.dataset.visited = 'true';
    showFieldErrors(findProblems(readComputer()));
  });
  form.addEventListener('submit', (event) => event.preventDefault());
  update();
}

start();
