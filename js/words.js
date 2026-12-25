// Every sentence that depends on a result. Text only: this file never touches the page.
import { GIB, TASKS, memoryBudget, whyNotLarger } from './assess.js';
import {
  borderlineCauses, compareRamTypes, compareTasks, countLevels, paceOf,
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

export const gib = (bytes) => `${(bytes / GIB).toFixed(bytes < 10 * GIB ? 2 : 1)} GiB`;
const short = (value) => (value < 10 ? value.toFixed(1) : String(Math.round(value)));
const count = (number, noun) => `${number} ${noun}${number === 1 ? '' : 's'}`;
const list = (items) => new Intl.ListFormat('en').format(items);
export const sentence = (text) => text[0].toUpperCase() + text.slice(1);

export function speedText(speed) {
  if (!speed) return 'Unknown';
  if (speed.slow > 100) return 'Over 100 tokens a second';
  const fast = speed.fast > 100 ? 'over 100' : short(speed.fast);
  return `${short(speed.slow)} to ${fast} tokens a second`;
}

export function waitText(wait) {
  if (!wait) return 'Unknown';
  if (wait.longest < 1) return 'Under 1 second';
  return `${short(wait.shortest)} to ${short(wait.longest)} seconds`;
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
  'unknown wait': () => 'we do not know how long you would wait for the first word',
  'may wait long': (result, task) =>
    `the first word could take up to ${Math.ceil(result.wait.longest)} seconds, over our limit of ${TASKS[task].maxWait}`,
};

export function borderlineText(result, task) {
  const causes = borderlineCauses(result, task).map((cause) => CAUSES[cause](result, task));
  return `It is borderline because ${list(causes)}.`;
}

function loadReason({ load }) {
  return load.fit === 'no'
    ? `Even a short conversation needs more than the ${gib(load.budget)} available.`
    : `Fits ${PLACES[load.where]} with a short conversation.`;
}

function runReason({ run, need }) {
  if (run.fit === 'no') return `This task needs ${gib(need)}. There is ${gib(run.budget)} available.`;
  return `This task needs ${gib(need)} of ${gib(run.budget)} available, ${PLACES[run.where]}.`;
}

function usableReason(result, task) {
  const { usable, speed, wait } = result;
  if (usable === 'not reached') return 'It cannot run, so speed does not matter.';
  if (usable === 'unknown') return 'We have no speed figure for this hardware, so we do not guess.';
  const { minSpeed, maxWait } = TASKS[task];
  const parts = [`Writes at ${speedText(speed).toLowerCase()}. This task needs at least ${short(minSpeed)}.`];
  if (task === 'images') parts.push('The wait for the first word was not assessed.');
  else if (wait) parts.push(`Wait for the first word: ${waitText(wait).toLowerCase()}. Our limit is ${maxWait}.`);
  else parts.push('The wait for the first word is unknown.');
  if (usable === 'borderline') parts.push(borderlineText(result, task));
  return parts.join(' ');
}

function suitableReason({ model, suitable }, task) {
  if (task === 'images' && model.visionBytes.value === null) return 'It has no image file, so we treat it as text only.';
  const evidence = model.tasks[task];
  if (evidence.quote) return `The publisher says: “${evidence.quote.replaceAll('**', '')}”.`;
  return suitable === 'none' ? 'The publisher does not name this kind of task as an intended use.' : evidence.level.note;
}

export function verdictsFor(result, task) {
  return [
    ['Can it load?', FIT_WORDS[result.load.fit], loadReason(result)],
    ['Can it run?', FIT_WORDS[result.run.fit], runReason(result)],
    ['Is it usable?', USABLE_WORDS[result.usable], usableReason(result, task)],
    ['Is it suitable?', SUITABLE_WORDS[result.suitable], suitableReason(result, task)],
  ];
}

// Insights: what the results mean for the person. Each is { title, text }.

function paceInsight(pick, task) {
  const { shortest, longest } = paceOf(pick.speed);
  const answer = `${paceText(pick.speed)}. A 300-word answer would take ${
    longest < 5 ? 'under 5 seconds' : `about ${Math.round(shortest)} to ${Math.round(longest)} seconds`} to write.`;
  if (pick.usable === 'borderline') {
    const causes = borderlineCauses(pick, task);
    const mayBeSlow = causes.includes('may write slowly') || causes.includes('may wait long');
    return {
      title: mayBeSlow ? 'It may test your patience' : 'We cannot promise it will feel quick',
      text: `${answer} ${borderlineText(pick, task)}`,
    };
  }
  const wait = pick.wait
    ? ` Expect the first word within ${Math.max(1, Math.ceil(pick.wait.longest))} second${pick.wait.longest > 1 ? 's' : ''} of a typical request.`
    : ' We could not estimate the wait before the first word for images.';
  return { title: 'Answers should come faster than you read them', text: answer + wait };
}

function memoryInsight({ model, need, run }) {
  const spare = gib(run.budget - need);
  if (run.fit === 'tight') {
    return {
      title: 'It is a tight squeeze',
      text: `${model.name} would leave only ${spare} of the memory available to it. Close large programs before you start it.`,
    };
  }
  const where = {
    gpu: 'It would run from the fastest memory in this computer.',
    ram: 'It shares RAM with your other programs, so close large ones if it slows down.',
    split: `About ${Math.round(run.ramShare * 100)}% of it would sit in slower RAM, which holds the speed back.`,
  }[run.where];
  return {
    title: 'It fits, with room to spare',
    text: `${model.name} would leave ${spare} of the memory available to it unused. ${where}`,
  };
}

function largerInsight(largest, pick, task) {
  const { name } = largest.model;
  if (largest === pick) {
    return { title: 'This is already the biggest', text: `${name} is the largest model in our list that would load here.` };
  }
  const text = {
    'cannot run': () => `it needs ${gib(largest.need)} for this task and there is ${gib(largest.run.budget)} available.`,
    'speed unknown': () => 'we have no speed figure for the way it would run. Choose your RAM type if you know it.',
    'not usable': () => `it would be too slow. ${usableReason(largest, task)}`,
    'not suitable': () => `it does not suit this task. ${suitableReason(largest, task)}`,
    'less usable': () => `it would be less comfortable to use. ${borderlineText(largest, task)}`,
    'weaker evidence': () => `its publisher says less about this task than the publisher of ${pick.model.name} does.`,
    'tight memory': () => 'it would leave almost no spare memory.',
    slower: () => `it would write more slowly, at ${speedText(largest.speed).toLowerCase()}.`,
  }[whyNotLarger(largest, pick)]();
  return { title: 'Bigger is not better here', text: `${name} is the largest model that would load, but ${text}` };
}

export function tasksInsight(tasks, task) {
  const others = tasks.filter((entry) => entry.task !== task);
  const named = (...outcomes) => others
    .filter(({ outcome }) => outcomes.includes(outcome))
    .map((entry) => TASK_NAMES[entry.task]);
  const good = named('recommended');
  const stretch = named('worth trying');
  const poor = named('none usable', 'none fit');
  const parts = [];
  if (good.length) parts.push(`Models here should also work well for ${list(good)}.`);
  if (stretch.length) parts.push(`${sentence(list(stretch))} would be a stretch: worth a try, but not a sure fit.`);
  if (poor.length) parts.push(`We found no usable model for ${list(poor)}.`);
  return { title: good.length ? 'It can do more than this' : 'Other tasks are not easier', text: parts.join(' ') };
}

function blockedInsight(results) {
  const { big, slow, unsuited } = countLevels(results);
  const parts = [
    big ? `${big} need more memory than there is` : null,
    slow ? `${slow} would write too slowly or keep you waiting too long` : null,
    unsuited ? `${unsuited} would run, but their publishers do not offer them for this task` : null,
  ].filter(Boolean);
  return { title: 'What stands in the way', text: `Of ${results.length} models, ${list(parts)}.` };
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
    text: computer.type === 'none'
      ? 'Speed depends on your RAM type. Choose it if you know it.'
      : 'We have no published speed for this hardware, so we do not guess. Memory is all we can check.',
  };
}

// Without a speed figure, where a model fits is still known.
function placeInsight(unknown, computer) {
  if (computer.type === 'apple' || computer.type === 'none') return null;
  const onCard = unknown.filter(({ run }) => run.where === 'gpu').length;
  return {
    title: 'Start with models that fit on the card',
    text: `${onCard} of these ${unknown.length} models would fit entirely on the graphics card. The rest would spill into slower RAM.`,
  };
}

export function insights(catalogue, computer, task, { outcome, results, ranked, largest, unknown }) {
  const tasks = tasksInsight(compareTasks(catalogue, computer), task);
  if (ranked.length) {
    const [pick] = ranked;
    return [paceInsight(pick, task), memoryInsight(pick), largerInsight(largest, pick, task), tasks];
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

export function upgradeText({ part, computer, effect, from, to, pick, isNewPick }, task) {
  const name = part === 'card'
    ? `${computer.device.name} with ${computer.gpuGiB} GB`
    : `${computer.ramGiB} GB of ${computer.type === 'apple' ? 'memory' : 'RAM'}`;
  const pickText = pick
    ? ` The ${to.well ? 'best match' : 'first one to try'} would ${isNewPick ? 'be' : 'still be'} ${pick.name}.`
    : '';
  const [answer, tone, text] = {
    more: ['Would help', 'good', `${count(to.well, 'model')} should work well instead of ${from.well}.${pickText}`],
    fewer: ['Would be worse', 'bad', `Only ${count(to.well, 'model')} should work well instead of ${from.well}.${pickText}`],
    'other pick': ['Would change the choice', 'mixed', `The number that should work well stays at ${to.well}.${pickText}`],
    'more to try': ['Would help a little', 'mixed',
      `${count(to.try, 'model')} would be worth a try instead of ${from.try}. The number that should work well stays at ${to.well}.${pickText}`],
    same: ['Would not help', 'unknown', `The number that should work well stays at ${to.well}.${pickText}`],
    unknown: ['Cannot say', 'unknown', `${count(to.unknown, 'model')} would fit, but their speed is unknown.`],
  }[effect];
  let caveat = 'Check that your computer accepts more memory.';
  if (part === 'card') caveat = 'For desktop computers. Check that the card fits and that the power supply is strong enough.';
  else if (computer.type === 'apple') caveat = 'For choosing another Mac: memory cannot be added later, and not every chip is sold with this much.';
  return { name, answer, tone, text: `For ${TASK_NAMES[task]}: ${text}`, caveat };
}

