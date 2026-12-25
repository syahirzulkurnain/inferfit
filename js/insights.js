// Turns assessment results into findings. Every finding follows from a rule here, listed in docs/plan.md.
// This file never touches the page, and words.js writes the sentences.
import { TASKS, recommend } from './assess.js';

// Average silent reading pace in tokens a second. The source is in docs/plan.md.
export const READING_PACE = 5.3;
const WORDS_PER_TOKEN = 0.75;

const RAM_STEPS = [8, 16, 32, 64, 128];
const CARD_STEP = 4;
const FASTER = 1.25;
const SLOWER = 0.8;

// One level for each model. The first match wins.
export function levelOf({ run, usable, suitable }) {
  if (run.fit === 'no') return 'big';
  if (suitable === 'none') return 'unsuited';
  if (usable === 'unknown') return 'unknown';
  if (usable === 'no') return 'slow';
  return usable === 'borderline' ? 'try' : 'well';
}

export function countLevels(results) {
  const counts = { well: 0, try: 0, unknown: 0, slow: 0, big: 0, unsuited: 0 };
  for (const result of results) counts[levelOf(result)] += 1;
  return counts;
}

// Everything that keeps a borderline model from ranking higher.
export function borderlineCauses({ usable, run, speed, wait }, task) {
  if (usable !== 'borderline') return [];
  const { minSpeed, maxWait } = TASKS[task];
  const causes = [];
  if (run.where !== 'gpu') causes.push('uses RAM');
  if (speed.slow < minSpeed) causes.push('may write slowly');
  if (maxWait !== null && !wait) causes.push('unknown wait');
  if (wait && wait.longest > maxWait) causes.push('may wait long');
  return causes;
}

// How the writing speed compares with reading, and how long an answer of 300 words takes.
export function paceOf(speed) {
  const tokens = 300 / WORDS_PER_TOKEN;
  return {
    timesReading: speed.slow / READING_PACE,
    shortest: tokens / speed.fast,
    longest: tokens / speed.slow,
  };
}

// The best-ranked model that is both faster and smaller than the first choice.
export function lighterChoice([pick, ...others]) {
  return others.find((other) => other.speed.slow > pick.speed.slow && other.need < pick.need) ?? null;
}

// Without a speed figure there is no ranking, so the first test is the smallest model that fits.
export function smallestFirst(results) {
  return [...results].sort((a, b) => a.need - b.need);
}

// The same computer, assessed for every task.
export function compareTasks(catalogue, computer) {
  return Object.keys(TASKS).map((task) => {
    const { outcome, ranked } = recommend(catalogue, computer, task);
    return { task, outcome, pick: ranked[0] ?? null };
  });
}

// With a listed card, or no card, the RAM type is the only thing that can be missing.
export function needsRamType({ type, device, ramType }) {
  return !ramType && (type === 'none' || (type !== 'apple' && Boolean(device)));
}

// When only the RAM type is missing, both answers can still be worked out.
export function compareRamTypes(catalogue, computer, task) {
  if (!needsRamType(computer)) return null;
  const [ddr4, ddr5] = ['ddr4', 'ddr5'].map((ramType) =>
    recommend(catalogue, { ...computer, ramType }, task).ranked[0]?.model ?? null);
  return ddr4 && ddr5 ? { ddr4, ddr5, isSame: ddr4 === ddr5 } : null;
}

// Upgrades: the assessment is run again on the changed computer, and the two results are compared.

function nextRam(computer) {
  const ramGiB = RAM_STEPS.find((size) => size > computer.ramGiB);
  return ramGiB ? { part: 'ram', computer: { ...computer, ramGiB } } : null;
}

// The most modest step up: the smallest memory that adds at least 4 GB, then the slowest such card.
function nextCard(catalogue, computer) {
  if (computer.type === 'apple') return null;
  const kind = computer.type === 'amd' ? 'amd' : 'nvidia';
  const current = computer.type === 'none' ? 0 : computer.gpuGiB;
  const [device] = catalogue.devices
    .filter((card) => card.kind === kind && card.memoryGiB.value >= current + CARD_STEP)
    .sort((a, b) => a.memoryGiB.value - b.memoryGiB.value || a.generateTps.value - b.generateTps.value);
  if (!device) return null;
  return { part: 'card', computer: { ...computer, type: kind, device, gpuGiB: device.memoryGiB.value } };
}

// How the current first choice would run on the changed computer, judged by the slow end of its speed.
function compareSpeed(before, after) {
  const [current] = before.ranked;
  const changed = current && after.results.find(({ model }) => model === current.model);
  if (!changed?.speed) return null;
  const ratio = changed.speed.slow / current.speed.slow;
  if (ratio > SLOWER && ratio < FASTER) return null;
  return { model: current.model, isFaster: ratio > 1, ratio, from: current.speed, to: changed.speed };
}

export function compareOutcomes(before, after) {
  const from = countLevels(before.results);
  const to = countLevels(after.results);
  const pick = after.ranked[0] ?? null;
  const isNewPick = pick !== null && pick.model !== before.ranked[0]?.model;
  let effect = 'same';
  if (to.well > from.well) effect = 'more';
  else if (to.well < from.well) effect = 'fewer';
  else if (to.unknown > from.unknown) effect = 'unknown';
  else if (to.try > from.try) effect = 'more to try';
  else if (isNewPick) effect = 'other pick';
  return { effect, from, to, pick, isNewPick, speedChange: compareSpeed(before, after) };
}

// Without a speed figure there is nothing to compare, so no upgrade is suggested.
export function upgrades(catalogue, computer, task) {
  const before = recommend(catalogue, computer, task);
  if (before.outcome === 'speed unknown') return [];
  return [nextRam(computer), nextCard(catalogue, computer)]
    .filter(Boolean)
    .map((upgrade) => ({ ...upgrade, ...compareOutcomes(before, recommend(catalogue, upgrade.computer, task)) }));
}
