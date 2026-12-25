// Calculation and ranking only. This file never touches the page.
// The method and its assumptions are explained in docs/plan.md.

export const GIB = 2 ** 30;

export const TASKS = {
  chat: { context: 8192, prompt: 500, maxWait: 10, minSpeed: 5.3, comfortableSpeed: 10.6 },
  coding: { context: 16384, prompt: 4000, maxWait: 30, minSpeed: 10.6, comfortableSpeed: 21.2 },
  documents: { context: 32768, prompt: 24000, maxWait: 120, minSpeed: 5.3, comfortableSpeed: 10.6 },
  images: { context: 8192, prompt: null, maxWait: null, minSpeed: 5.3, comfortableSpeed: 10.6 },
};

// Bytes per second: 2 channels × 8 bytes × transfer rate.
export const RAM_RATES = { ddr4: 51.2e9, ddr5: 89.6e9 };

const LOAD_CONTEXT = 4096;
const WORKING_SPACE = 0.5 * GIB;
const GPU_MARGIN = 1 * GIB;
const SYSTEM_RAM = 4 * GIB;
const APPLE_SHARE = 0.7;

const USABLE_ORDER = { comfortable: 3, acceptable: 2, borderline: 1 };
const EVIDENCE_ORDER = { strong: 2, partial: 1 };

// A computer is { type, device, gpuGiB, ramGiB, ramType }.
// type: apple, nvidia, amd, other or none.
// device: a catalogue device, null if not listed, or undefined if not chosen yet.
export function findProblems(computer) {
  const problems = [];
  const hasGpuMemory = ['nvidia', 'amd', 'other'].includes(computer.type);
  if (computer.device === undefined) {
    const part = computer.type === 'apple' ? 'chip' : 'graphics card';
    problems.push({ field: 'device', message: `Choose your ${part}, or "Not listed".` });
  } else if (hasGpuMemory && !isMemorySize(computer.gpuGiB)) {
    problems.push({ field: 'gpu', message: 'Enter your graphics card memory as a number of GB, from 1 to 1024.' });
  }
  if (!isMemorySize(computer.ramGiB)) {
    problems.push({ field: 'ram', message: 'Enter your computer memory as a number of GB, from 1 to 1024.' });
  }
  return problems;
}

function isMemorySize(value) {
  return Number.isFinite(value) && value >= 1 && value <= 1024;
}

// Returns the bytes needed, split into the parts shown on the page.
export function memoryParts(model, context, task) {
  const cache = model.cache;
  const window = cache.slidingWindow.value;
  const slidingCells = window ? Math.min(context, Math.ceil((window + 512) / 256) * 256) : 0;
  return {
    file: model.fileBytes.value,
    vision: task === 'images' ? model.visionBytes.value ?? 0 : 0,
    conversation:
      context * cache.fullBytesPerToken.value +
      slidingCells * cache.slidingBytesPerToken.value +
      cache.fixedStateBytes.value,
    working: WORKING_SPACE,
  };
}

export function memoryNeeded(model, context, task) {
  const parts = memoryParts(model, context, task);
  return parts.file + parts.vision + parts.conversation + parts.working;
}

export function memoryBudget(computer) {
  if (computer.type === 'apple') {
    return { gpu: APPLE_SHARE * computer.ramGiB * GIB, ram: 0 };
  }
  const gpu = computer.type === 'none' ? 0 : computer.gpuGiB * GIB - GPU_MARGIN;
  return { gpu, ram: Math.max(0, computer.ramGiB * GIB - SYSTEM_RAM) };
}

// Fit is yes up to 90% of the budget, tight up to 100%, then no.
export function fitAgainst(need, budget) {
  if (need * 10 <= budget * 9) return 'yes';
  return need <= budget ? 'tight' : 'no';
}

// Tries the GPU first, then GPU and RAM together, or RAM alone without a GPU.
export function placeInMemory(need, budget) {
  const gpuFit = fitAgainst(need, budget.gpu);
  if (gpuFit !== 'no') return { fit: gpuFit, where: 'gpu', ramShare: 0, budget: budget.gpu };

  const total = budget.gpu + budget.ram;
  const fit = fitAgainst(need, total);
  if (fit === 'no') return { fit, where: null, ramShare: 0, budget: total };
  if (budget.gpu === 0) return { fit, where: 'ram', ramShare: 1, budget: total };
  return { fit, where: 'split', ramShare: (need - budget.gpu) / need, budget: total };
}

// Tokens per second as { slow, fast }, or null if a speed figure is missing.
function writingSpeed(model, computer, place, reference) {
  const isMixture = model.mixtureOfExperts.value;
  const readBytes = model.readBytesPerToken.value;
  const deviceRate = computer.device
    ? computer.device.generateTps.value * reference.fileBytes.value
    : null;
  const ramRate = RAM_RATES[computer.ramType] ?? null;
  if (place.ramShare < 1 && !deviceRate) return null;
  if (place.ramShare > 0 && !ramRate) return null;

  const speed = (gpuFactor, ramFactor) => {
    const gpuSeconds = place.ramShare < 1
      ? ((1 - place.ramShare) * readBytes) / (deviceRate * gpuFactor)
      : 0;
    const ramSeconds = place.ramShare > 0
      ? (place.ramShare * readBytes) / (ramRate * ramFactor)
      : 0;
    return 1 / (gpuSeconds + ramSeconds);
  };

  const slowRamFactor = isMixture && place.where === 'ram' ? 0.3 : 0.5;
  const slow = speed(isMixture ? 0.6 : 0.7, slowRamFactor);
  const fast = speed(isMixture ? 0.9 : 1, isMixture ? 0.72 : 0.8);
  return { slow: place.where === 'split' ? slow / 2 : slow, fast };
}

// M5 chips read short prompts fast but slow down sharply on long ones.
function promptFactors({ type, device }) {
  if (type !== 'apple') return [0.25, 1];
  return device.id.startsWith('m5') ? [0.2, 1.4] : [0.45, 1.4];
}

// Seconds before the first word as { shortest, longest }, or null if unknown.
function promptWait(model, computer, place, task, reference) {
  const prompt = TASKS[task].prompt;
  if (!prompt || place.where !== 'gpu' || !computer.device) return null;
  const rate =
    (computer.device.promptTps.value * reference.parameters.value) / model.activeParameters.value;
  const [slowFactor, fastFactor] = promptFactors(computer);
  return { shortest: prompt / (rate * fastFactor), longest: prompt / (rate * slowFactor) };
}

function judgeUsable(place, speed, wait, task) {
  const { minSpeed, comfortableSpeed, maxWait } = TASKS[task];
  if (place.fit === 'no') return 'not reached';
  if (!speed) return 'unknown';
  if (speed.fast < minSpeed || (wait && wait.shortest > maxWait)) return 'no';

  const waitIsFine = maxWait === null || (wait !== null && wait.longest <= maxWait);
  if (place.where === 'gpu' && waitIsFine) {
    if (speed.slow >= comfortableSpeed) return 'comfortable';
    if (speed.slow >= minSpeed) return 'acceptable';
  }
  return 'borderline';
}

export function assessModel(model, computer, task, reference) {
  const budget = memoryBudget(computer);
  const context = TASKS[task].context;
  const load = placeInMemory(memoryNeeded(model, LOAD_CONTEXT, task), budget);
  const need = memoryNeeded(model, context, task);
  const contextIsSupported = context <= model.maxContext.value;
  const run = contextIsSupported
    ? placeInMemory(need, budget)
    : { fit: 'no', where: null, ramShare: 0, budget: budget.gpu + budget.ram };
  const speed = run.fit === 'no' ? null : writingSpeed(model, computer, run, reference);
  const wait = run.fit === 'no' ? null : promptWait(model, computer, run, task, reference);
  const lacksVision = task === 'images' && model.visionBytes.value === null;
  return {
    model,
    need,
    load,
    run,
    speed,
    wait,
    usable: judgeUsable(run, speed, wait, task),
    suitable: lacksVision ? 'none' : model.tasks[task].level.value,
  };
}

function isCandidate(result) {
  return result.usable in USABLE_ORDER && result.suitable in EVIDENCE_ORDER;
}

function compareCandidates(a, b) {
  const bySize = b.model.parameters.value - a.model.parameters.value;
  return (
    USABLE_ORDER[b.usable] - USABLE_ORDER[a.usable] ||
    EVIDENCE_ORDER[b.suitable] - EVIDENCE_ORDER[a.suitable] ||
    Number(b.run.fit === 'yes') - Number(a.run.fit === 'yes') ||
    (a.usable === 'comfortable' ? bySize : b.speed.slow - a.speed.slow) ||
    bySize
  );
}

// Outcome is one of: recommended, worth trying, speed unknown, none usable, none fit.
export function recommend(catalogue, computer, task) {
  const results = catalogue.models.map((model) =>
    assessModel(model, computer, task, catalogue.reference));
  const ranked = results.filter(isCandidate).sort(compareCandidates);
  const largest = results
    .filter((result) => result.load.fit !== 'no')
    .sort((a, b) => b.model.parameters.value - a.model.parameters.value)[0] ?? null;
  const unknown = results.filter(
    (result) => result.usable === 'unknown' && result.suitable in EVIDENCE_ORDER);

  let outcome = 'none fit';
  if (ranked.length) outcome = ranked[0].usable === 'borderline' ? 'worth trying' : 'recommended';
  else if (unknown.length) outcome = 'speed unknown';
  else if (largest) outcome = 'none usable';
  return { outcome, results, ranked, largest, unknown };
}

// The first reason, in the order of the four questions, that a larger model lost to the pick.
export function whyNotLarger(larger, pick) {
  if (larger.run.fit === 'no') return 'cannot run';
  if (larger.usable === 'unknown') return 'speed unknown';
  if (larger.usable === 'no') return 'not usable';
  if (larger.suitable === 'none') return 'not suitable';
  if (USABLE_ORDER[larger.usable] < USABLE_ORDER[pick.usable]) return 'less usable';
  if (EVIDENCE_ORDER[larger.suitable] < EVIDENCE_ORDER[pick.suitable]) return 'weaker evidence';
  if (larger.run.fit === 'tight' && pick.run.fit === 'yes') return 'tight memory';
  return 'slower';
}
