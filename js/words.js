// Every sentence that depends on a result. Text only: this file never touches the page.
import { GIB, TASKS, memoryBudget, whyNotLarger } from './assess.js';
import {
  borderlineCauses, compareRamTypes, compareTasks, countLevels, needsRamType, paceOf,
} from './insights.js';

export const TASK_NAMES = {
  chat: 'everyday chat',
  coding: 'coding help',
  documents: 'long documents',
  images: 'understanding images',
};

export const PUBLISHERS = {
  Qwen: 'Qwen', google: 'Google', openai: 'OpenAI', mistralai: 'Mistral AI', 'ibm-granite': 'IBM',
};

// Each verdict word has a tone, which sets its colour and symbol.
export const LEVELS = {
  well: ['Should work well', 'good'],
  try: ['Worth a try', 'mixed'],
  unknown: ['Speed unknown', 'unknown'],
  slow: ['Too slow', 'bad'],
  big: ['Too big', 'bad'],
  unsuited: ['Not for this task', 'off'],
};
export const OUTCOMES = {
  recommended: ['Should work well', 'good'],
  'worth trying': ['Worth a try', 'mixed'],
  'speed unknown': ['Speed unknown', 'unknown'],
  'none usable': ['No good fit', 'bad'],
  'none fit': ['Too little memory', 'bad'],
};
const FIT_WORDS = { yes: ['Yes', 'good'], tight: ['Tight', 'mixed'], no: ['No', 'bad'] };
const USABLE_WORDS = {
  comfortable: ['Comfortable', 'good'],
  acceptable: ['Acceptable', 'good'],
  borderline: ['Borderline', 'mixed'],
  no: ['Too slow', 'bad'],
  unknown: ['Unknown', 'unknown'],
  'not reached': ['Not reached', 'unknown'],
};
export const SUITABLE_WORDS = { strong: ['Yes', 'good'], partial: ['Partly', 'mixed'], none: ['No', 'bad'] };

// Numbers and lists

// Rounds a value, with extra decimals if rounding would move it onto or across a limit it is compared with.
function rounded(value, digits, limits) {
  const text = value.toFixed(digits);
  const isTrue = limits.every((limit) => Math.sign(Number(text) - limit) === Math.sign(value - limit));
  return isTrue || digits === 6 ? text : rounded(value, digits + 1, limits);
}
const short = (value, ...limits) => rounded(value, value < 10 ? 1 : 0, limits);
export const gib = (bytes, ...limits) =>
  `${rounded(bytes / GIB, bytes < 10 * GIB ? 2 : 1, limits.map((limit) => limit / GIB))} GiB`;
const count = (number, noun) => `${number} ${noun}${number === 1 ? '' : 's'}`;
const list = (items) => new Intl.ListFormat('en').format(items);
export const sentence = (text) => text[0].toUpperCase() + text.slice(1);

export function speedText(speed, task) {
  if (!speed) return 'Unknown';
  if (speed.slow > 100) return 'Over 100 tokens a second';
  const limits = [TASKS[task].minSpeed, TASKS[task].comfortableSpeed, 100];
  const fast = speed.fast > 100 ? 'over 100' : short(speed.fast, ...limits);
  return `${short(speed.slow, ...limits)} to ${fast} tokens a second`;
}

export function waitText(wait, task) {
  if (!wait) return 'Unknown';
  if (wait.longest < 1) return 'Under 1 second';
  const [shortest, longest] = [wait.shortest, wait.longest].map((value) => short(value, TASKS[task].maxWait));
  return shortest === '0.0' ? `Up to ${longest} seconds` : `${shortest} to ${longest} seconds`;
}

export function unknownSpeedText(computer) {
  return needsRamType(computer)
    ? 'The speed depends on your RAM type. Choose it if you know it.'
    : 'We have no speed figure for this hardware, so we do not guess.';
}

export function paceText(speed) {
  const { timesReading } = paceOf(speed);
  if (timesReading > 10) return 'More than 10 times as fast as most people read';
  if (timesReading >= 3) return `At least ${Math.floor(timesReading)} times as fast as most people read`;
  if (timesReading >= 1.2) return `At least ${(Math.floor(timesReading * 10) / 10).toFixed(1)} times as fast as most people read`;
  if (timesReading >= 1) return 'About as fast as most people read';
  return 'At times slower than most people read';
}

// Reads well after "on" and "for".
export function computerText({ type, device, gpuGiB, ramGiB }) {
  if (type === 'apple') return `${device?.name ?? 'a Mac'} with ${ramGiB} GB of memory`;
  if (type === 'none') return `a computer with ${ramGiB} GB of RAM and no separate graphics card`;
  return `${device?.name ?? 'a graphics card'} with ${gpuGiB} GB of its own memory, and ${ramGiB} GB of RAM`;
}

// The headline

export function headline({ outcome, results }, who) {
  const counts = countLevels(results);
  const total = results.length;
  switch (outcome) {
    case 'recommended':
      return `${counts.well} of ${total} models should work well on ${who}.`;
    case 'worth trying':
      return `No sure fit on ${who}, but ${count(counts.try, 'model')} ${counts.try === 1 ? 'is' : 'are'} worth a try.`;
    case 'speed unknown':
      return `${count(counts.unknown, 'model')} would fit on ${who}, but we cannot say how fast.`;
    case 'none usable':
      return `None of these models would work well on ${who} for this task.`;
    default:
      return `These models need more memory than ${who} can spare.`;
  }
}

// The four questions

const PLACES = {
  gpu: 'on the GPU',
  ram: 'in RAM',
  split: 'split between the graphics card and slower RAM',
};

const CAUSES = {
  'uses RAM': ({ run }) => (run.where === 'split'
    ? 'part of it would run from slower RAM'
    : 'it would run from RAM instead of a faster graphics card'),
  'may write slowly': () => 'it may write more slowly than this task needs',
  'unknown wait': () => 'we do not know how long it would take to start',
  'may wait long': (result, task) =>
    `it could take up to ${short(result.wait.longest, TASKS[task].maxWait)} seconds to start, over our limit of ${TASKS[task].maxWait}`,
};

export function borderlineText(result, task) {
  const causes = borderlineCauses(result, task).map((cause) => CAUSES[cause](result, task));
  return `It is borderline because ${list(causes)}.`;
}

const availableText = ({ budget }) => (budget > 0
  ? `There is ${gib(budget)} available.`
  : 'After leaving room for the system, there is none.');

function loadReason({ load }) {
  return load.fit === 'no'
    ? `Even a short conversation needs more than this computer has. ${availableText(load)}`
    : `Fits ${PLACES[load.where]} with a short conversation.`;
}

function runReason({ run, need }) {
  if (run.fit === 'no') return `This task needs ${gib(need, run.budget)}. ${availableText(run)}`;
  return `This task needs ${gib(need)} of ${gib(run.budget)} available, ${PLACES[run.where]}.`;
}

function usableReason(result, task, computer) {
  const { usable, speed, wait } = result;
  if (usable === 'not reached') return 'It cannot run, so speed does not matter.';
  if (usable === 'unknown') return unknownSpeedText(computer);
  const { minSpeed, maxWait } = TASKS[task];
  const parts = [`It would write at ${speedText(speed, task).toLowerCase()}. This task needs at least ${minSpeed}.`];
  if (task === 'images') parts.push('The wait before it starts was not assessed.');
  else if (wait) parts.push(`Wait before it starts: ${waitText(wait, task).toLowerCase()}. Our limit is ${maxWait}.`);
  else parts.push('The wait before it starts is unknown.');
  if (usable === 'borderline') parts.push(borderlineText(result, task));
  return parts.join(' ');
}

function suitableReason({ model, suitable }, task) {
  if (task === 'images' && model.visionBytes.value === null) return 'It has no image file, so we treat it as text only.';
  const evidence = model.tasks[task];
  if (evidence.quote) return `The publisher says: “${evidence.quote.replaceAll('**', '')}”.`;
  return suitable === 'none' ? 'The publisher does not name this kind of task as an intended use.' : evidence.level.note;
}

export function verdictsFor(result, task, computer) {
  return [
    ['Can it load?', FIT_WORDS[result.load.fit], loadReason(result)],
    ['Can it run?', FIT_WORDS[result.run.fit], runReason(result)],
    ['Is it usable?', USABLE_WORDS[result.usable], usableReason(result, task, computer)],
    ['Is it suitable?', SUITABLE_WORDS[result.suitable], suitableReason(result, task)],
  ];
}

// Insights: what the results mean for the person. Each is { title, text }.

function paceInsight(pick, task) {
  const { timesReading, shortest, longest } = paceOf(pick.speed);
  const answer = `${paceText(pick.speed)}. A 300-word answer would take ${
    longest < 5 ? 'under 5 seconds' : `about ${Math.round(shortest)} to ${Math.round(longest)} seconds`} to write.`;
  const hidden = pick.model.thinking.value === 'none' ? '' : ' and any hidden reasoning before the answer';
  const leftOut = pick.wait ? ` The wait leaves out loading the model${hidden}.` : '';
  if (pick.usable === 'borderline') {
    const causes = borderlineCauses(pick, task);
    const mayBeSlow = causes.includes('may write slowly') || causes.includes('may wait long');
    return {
      title: mayBeSlow ? 'It may test your patience' : 'We cannot promise it will feel quick',
      text: `${answer} ${borderlineText(pick, task)}${leftOut}`,
    };
  }
  const wait = pick.wait
    ? ` Expect it to start within ${count(Math.max(1, Math.ceil(pick.wait.longest)), 'second')} of a typical request.${leftOut}`
    : ' We could not estimate the wait before it starts for images.';
  const title = timesReading < 1.2 ? 'Answers should keep up with your reading' : 'Answers should come faster than you read them';
  return { title, text: answer + wait };
}

function memoryInsight({ model, need, run }) {
  const spareBytes = run.budget - need;
  const spare = gib(spareBytes);
  if (run.fit === 'tight') {
    return {
      title: 'It is a tight squeeze',
      text: `${model.name} would use over 90% of the memory available to it, leaving ${spare}. Close large programs before you start it.`,
    };
  }
  const where = {
    gpu: 'It would run from the fastest memory in this computer.',
    ram: 'It shares RAM with your other programs, so close large ones if it slows down.',
    split: `${run.ramShare < 0.01 ? 'Less than 1%' : `About ${Math.round(run.ramShare * 100)}%`} of it would sit in slower RAM, which holds the speed back.`,
  }[run.where];
  return {
    title: spareBytes < GIB ? 'It fits, with a little to spare' : 'It fits, with room to spare',
    text: `${model.name} would leave ${spare} of the memory available to it unused. ${where}`,
  };
}

// A larger model can be less comfortable without being borderline.
function lessUsableText(largest, task) {
  if (largest.usable === 'borderline') return borderlineText(largest, task);
  return `It would write at ${speedText(largest.speed, task).toLowerCase()}. The slow end is below ${TASKS[task].comfortableSpeed}, where we start to call it comfortable for this task.`;
}

function largerInsight(largest, pick, task, computer) {
  const { name } = largest.model;
  const reason = whyNotLarger(largest, pick);
  if (largest === pick) {
    return { title: 'This is already the biggest', text: `${name} is the largest model in our list that would load here.` };
  }
  const text = {
    'cannot run': () => `it needs ${gib(largest.need, largest.run.budget)} for this task and there is ${gib(largest.run.budget)} available.`,
    'speed unknown': () => `we cannot say how fast it would be. ${unknownSpeedText(computer)}`,
    'not usable': () => `it would be too slow. ${usableReason(largest, task, computer)}`,
    'not suitable': () => `it does not suit this task. ${suitableReason(largest, task)}`,
    'less usable': () => `it would be less comfortable to use. ${lessUsableText(largest, task)}`,
    'weaker evidence': () => `its model card supports this task less directly than the one for ${pick.model.name}.`,
    'tight memory': () => 'it would use over 90% of the memory available to it.',
    slower: () => `it would write more slowly, at ${speedText(largest.speed, task).toLowerCase()}.`,
  }[reason]();
  const title = reason === 'speed unknown' ? 'We cannot judge the biggest' : 'Bigger is not better here';
  return { title, text: `${name} is the largest model that would load, but ${text}` };
}

// From worst to best. "None fit" and "none usable" are equally bad for the person.
const rankOf = (outcome) => ['speed unknown', 'worth trying', 'recommended'].indexOf(outcome);

export function tasksInsight(tasks, task) {
  const current = tasks.find((entry) => entry.task === task).outcome;
  const others = tasks.filter((entry) => entry.task !== task);
  const named = (...outcomes) => others
    .filter(({ outcome }) => outcomes.includes(outcome))
    .map((entry) => TASK_NAMES[entry.task]);
  const good = named('recommended');
  const stretch = named('worth trying');
  const unclear = named('speed unknown');
  const poor = named('none usable', 'none fit');
  const parts = [];
  if (good.length) parts.push(`Models here should ${current === 'recommended' ? 'also ' : ''}work well for ${list(good)}.`);
  if (stretch.length) parts.push(`${sentence(list(stretch))} would be a stretch: worth a try, but not a sure fit.`);
  if (unclear.length) parts.push(`Models would fit for ${list(unclear)}, but we cannot say how fast.`);
  if (poor.length) parts.push(`We found no usable model for ${list(poor)}.`);
  let title = 'Other tasks are not easier';
  if (others.some(({ outcome }) => rankOf(outcome) > rankOf(current))) title = 'Another task may suit it better';
  else if (good.length) title = 'It can do more than this';
  else if (unclear.length) title = 'Other tasks are less certain';
  return { title, text: parts.join(' ') };
}

function blockedInsight(results) {
  const { big, slow, unsuited } = countLevels(results);
  const parts = [
    big ? `${big} ${big === 1 ? 'needs' : 'need'} more memory than there is` : null,
    slow ? `${slow} would write too slowly or keep you waiting too long` : null,
    unsuited ? `${unsuited} would run, but the publisher does not offer ${unsuited === 1 ? 'it' : 'them'} for this task` : null,
  ].filter(Boolean);
  const text = parts.length === 1
    ? parts[0].replace(/^(\d+)/, 'All $1 models')
    : `Of ${results.length} models, ${list(parts)}`;
  return { title: 'What stands in the way', text: `${text}.` };
}

function unknownInsight(catalogue, computer, task) {
  const comparison = compareRamTypes(catalogue, computer, task);
  if (comparison) {
    const { ddr4, ddr5, isSame } = comparison;
    return {
      title: 'Your RAM type would settle it',
      text: isSame
        ? `With DDR4 or DDR5, the first model to try would be ${ddr4.name}. Choose your RAM type to see how fast it should be.`
        : `With DDR4, the first model to try would be ${ddr4.name}. With DDR5, it would be ${ddr5.name}.`,
    };
  }
  return {
    title: 'Why there is no best match',
    text: `${unknownSpeedText(computer)}${needsRamType(computer) ? '' : ' Memory is all we can check.'}`,
  };
}

// Without a speed figure, where a model fits is still known.
function placeInsight(unknown, computer) {
  if (computer.type === 'apple') return null;
  const onCard = unknown.filter(({ run }) => run.where === 'gpu').length;
  if (onCard === 0) return null;
  if (onCard === unknown.length) {
    return {
      title: onCard === 1 ? 'It fits on the card' : 'They all fit on the card',
      text: `${onCard === 1 ? 'This model' : `All ${onCard} of these models`} would fit entirely on the graphics card, so none would spill into slower RAM.`,
    };
  }
  return {
    title: 'Start with models that fit on the card',
    text: `${onCard} of these ${unknown.length} models would fit entirely on the graphics card. The rest would spill into slower RAM.`,
  };
}

export function insights(catalogue, computer, task, { outcome, results, ranked, largest, unknown }) {
  const tasks = tasksInsight(compareTasks(catalogue, computer), task);
  if (ranked.length) {
    const [pick] = ranked;
    return [paceInsight(pick, task), memoryInsight(pick), largerInsight(largest, pick, task, computer), tasks];
  }
  if (outcome === 'speed unknown') return [unknownInsight(catalogue, computer, task), placeInsight(unknown, computer)].filter(Boolean);
  if (outcome === 'none usable') return [blockedInsight(results), tasks];
  const { gpu, ram } = memoryBudget(computer);
  const left = gpu + ram > 0 ? `${gib(gpu + ram)} is available` : 'no memory is left for a model';
  return [{
    title: 'What stands in the way',
    text: `After leaving room for the system, ${left}. Even the smallest model here needs more.`,
  }];
}

// Upgrades

function speedChangeText({ model, isFaster, ratio, from, to }, isNewPick, task) {
  const subject = isNewPick ? `The current first choice, ${model.name},` : 'It';
  const [before, after] = [from, to].map((speed) => speedText(speed, task).toLowerCase());
  if (before !== after) {
    return `${subject} would write ${isFaster ? 'faster' : 'more slowly'}: ${after} instead of ${before.replace(' tokens a second', '')}.`;
  }
  return isFaster
    ? `${subject} would write about ${ratio.toFixed(1)} times as fast, but it is already ${before}.`
    : `${subject} would write more slowly, but still at ${after}.`;
}

// The verdict names what was compared: how many models, and the speed of the current first choice.
export function upgradeText({ part, computer, effect, from, to, pick, isNewPick, speedChange }, task) {
  const name = part === 'card'
    ? `${computer.device.name} with ${computer.gpuGiB} GB`
    : `${computer.ramGiB} GB of ${computer.type === 'apple' ? 'memory' : 'RAM'}`;
  const pickText = pick
    ? ` The ${to.well ? 'best match' : 'first one to try'} would ${isNewPick
      ? `be ${pick.model.name}, at ${speedText(pick.speed, task).toLowerCase()}`
      : `still be ${pick.model.name}`}.`
    : '';
  const stays = `The number that should work well stays at ${to.well}.`;
  const extra = to.unknown - from.unknown;
  const [answer, tone, text] = {
    more: ['More models', 'good', `${count(to.well, 'model')} should work well instead of ${from.well}.${pickText}`],
    fewer: ['Fewer models', 'bad', `Only ${count(to.well, 'model')} should work well instead of ${from.well}.${pickText}`],
    'other pick': ['A different first choice', 'mixed', `${stays}${pickText}`],
    'more to try': ['More to try', 'mixed',
      `${count(to.try, 'model')} would be worth a try instead of ${from.try}. ${stays}${pickText}`],
    same: ['No extra models', 'off', `${stays}${pickText}`],
    unknown: ['Cannot say', 'unknown',
      `${stays} ${extra} more ${extra === 1 ? 'model' : 'models'} would fit, but we cannot say how fast. ${unknownSpeedText(computer)}${pickText}`],
  }[effect];
  // A new first choice has its own speed, so the verdict keeps to the count.
  let verdict = [answer, tone];
  if (!isNewPick && speedChange?.isFaster) verdict = [`${answer}, faster`, effect === 'same' ? 'good' : tone];
  else if (!isNewPick && speedChange) verdict = [`${answer}, slower`, 'mixed'];
  const speedNote = speedChange ? ` ${speedChangeText(speedChange, isNewPick, task)}` : '';
  let caveat = 'Check that your computer accepts more memory.';
  if (part === 'card') caveat = 'For desktop computers. Check that the card fits and that the power supply is strong enough.';
  else if (computer.type === 'apple') caveat = 'For choosing another Mac: memory cannot be added later, and not every chip is sold with this much.';
  return { name, answer: verdict[0], tone: verdict[1], text: `For ${TASK_NAMES[task]}: ${text[0].toLowerCase()}${text.slice(1)}${speedNote}`, caveat };
}

