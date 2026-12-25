import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  GIB, TASKS, assessModel, findProblems, fitAgainst, memoryNeeded, placeInMemory, recommend, whyNotLarger,
} from '../js/assess.js';

const catalogue = JSON.parse(readFileSync(new URL('../data/catalogue.json', import.meta.url), 'utf8'));
const model = (id) => catalogue.models.find((entry) => entry.id === id);
const device = (id) => catalogue.devices.find((entry) => entry.id === id);

const card = (id, type, ramGiB, ramType) =>
  ({ type, device: device(id), gpuGiB: device(id).memoryGiB.value, ramGiB, ramType });
const rtx3060 = card('rtx-3060', 'nvidia', 32, 'ddr4');
const rtx4060 = card('rtx-4060', 'nvidia', 16, 'ddr5');
const rtx4090 = card('rtx-4090', 'nvidia', 64, 'ddr5');
const m1 = { type: 'apple', device: device('m1'), ramGiB: 16 };
const noGpu = { type: 'none', device: null, ramGiB: 16, ramType: 'ddr4' };
const tiny = { ...noGpu, ramGiB: 4 };
const otherGpu = { type: 'other', device: null, gpuGiB: 12, ramGiB: 16, ramType: null };

// Test numbers match the cases in docs/plan.md.
const memoryCases = [
  [1, 'qwen3.5-9b', 8192, 'chat', 6536160480],
  [2, 'gemma-4-12b', 8192, 'chat', 8296266560],
  [3, 'gpt-oss-20b', 8192, 'chat', 12866638496],
  [4, 'qwen3-coder-30b-a3b', 16384, 'coding', 20704173216],
  [5, 'qwen3.5-9b', 8192, 'images', 7454326560],
];
for (const [number, id, context, task, expected] of memoryCases) {
  test(`case ${number}: memory for ${id}, ${task}`, () => {
    assert.equal(memoryNeeded(model(id), context, task), expected);
  });
}

const rankingCases = [
  [6, rtx3060, 'chat', 'comfortable', ['ministral-3-14b', 'gemma-4-12b', 'gemma-4-e4b'], 'qwen3.6-35b-a3b', 'borderline'],
  [7, rtx3060, 'coding', 'comfortable', ['gemma-4-12b', 'qwen3.5-9b', 'granite-4.2-8b'], 'qwen3.6-35b-a3b', 'borderline'],
  [8, m1, 'chat', 'comfortable', ['gemma-4-e4b', 'gemma-4-e2b', 'ministral-3-3b'], 'ministral-3-14b', 'borderline'],
  [9, m1, 'documents', 'borderline', ['gemma-4-e2b', 'granite-4.2-3b', 'gemma-4-e4b'], 'ministral-3-14b', 'not reached'],
  [10, rtx4090, 'chat', 'comfortable', ['gemma-4-26b-a4b', 'ministral-3-14b', 'gemma-4-12b'], 'gpt-oss-120b', 'borderline'],
  [11, rtx4090, 'coding', 'comfortable', ['qwen3-coder-30b-a3b', 'qwen3.8-27b', 'gemma-4-26b-a4b'], 'gpt-oss-120b', 'borderline'],
  [12, rtx4060, 'chat', 'comfortable', ['gemma-4-e4b', 'gemma-4-e2b', 'ministral-3-3b'], 'qwen3-coder-30b-a3b', 'borderline'],
  [13, noGpu, 'chat', 'borderline', ['gemma-4-e2b', 'ministral-3-3b', 'gemma-4-e4b'], 'gpt-oss-20b', 'borderline'],
];
for (const [number, computer, task, usable, ids, largestId, largestUsable] of rankingCases) {
  test(`case ${number}: ranking for ${computer.device?.name ?? 'no GPU'}, ${task}`, () => {
    const { ranked, largest } = recommend(catalogue, computer, task);
    const top = ranked.slice(0, 3);
    assert.deepEqual(top.map((result) => result.model.id), ids);
    assert.deepEqual(top.map((result) => result.usable), [usable, usable, usable]);
    assert.equal(largest.model.id, largestId);
    assert.equal(largest.usable, largestUsable);
  });
}

test('case 14: nothing fits in 4 GB without a GPU', () => {
  for (const task in TASKS) {
    const { outcome, largest } = recommend(catalogue, tiny, task);
    assert.equal(outcome, 'none fit');
    assert.equal(largest, null);
  }
});

test('case 15: unknown speed gives no top pick', () => {
  for (const task in TASKS) {
    const { outcome, results, ranked, largest } = recommend(catalogue, otherGpu, task);
    assert.equal(outcome, 'speed unknown');
    assert.equal(ranked.length, 0);
    assert.equal(largest.model.id, 'qwen3.6-35b-a3b');
    const running = results.filter((result) => result.run.fit !== 'no');
    assert.ok(running.every((result) => result.usable === 'unknown'));
  }
});

test('case 16: text-only models are never recommended for images', () => {
  const textOnly = ['qwen3-coder-30b-a3b', 'gpt-oss-20b', 'gpt-oss-120b', 'granite-4.2-3b', 'granite-4.2-8b'];
  for (const computer of [rtx3060, rtx4090, m1, noGpu]) {
    const { results, ranked } = recommend(catalogue, computer, 'images');
    const none = results.filter((result) => result.suitable === 'none').map((result) => result.model.id);
    assert.deepEqual(none.sort(), [...textOnly].sort());
    assert.ok(ranked.every((result) => !textOnly.includes(result.model.id)));
  }
});

test('case 17: fit limits are exact to the byte', () => {
  const budget = 10 * GIB;
  assert.equal(fitAgainst(9 * GIB, budget), 'yes');
  assert.equal(fitAgainst(9 * GIB + 1, budget), 'tight');
  assert.equal(fitAgainst(budget, budget), 'tight');
  assert.equal(fitAgainst(budget + 1, budget), 'no');
});

test('case 18: a model can load but not run', () => {
  const result = assessModel(model('ministral-3-14b'), m1, 'documents', catalogue.reference);
  assert.equal(result.load.fit, 'yes');
  assert.equal(result.load.where, 'gpu');
  assert.equal(result.run.fit, 'no');
  assert.equal(result.usable, 'not reached');
});

test('case 19: memory that makes no sense is refused', () => {
  for (const bad of [0, -8, NaN, Infinity, 5000]) {
    assert.deepEqual(findProblems({ ...noGpu, ramGiB: bad }).map((problem) => problem.field), ['ram']);
    assert.deepEqual(findProblems({ ...rtx3060, gpuGiB: bad }).map((problem) => problem.field), ['gpu']);
  }
  assert.deepEqual(findProblems(rtx3060), []);
  assert.deepEqual(findProblems(m1), []);
});

test('case 23: a borderline first choice is only worth trying', () => {
  assert.equal(recommend(catalogue, noGpu, 'chat').outcome, 'worth trying');
  assert.equal(recommend(catalogue, rtx3060, 'chat').outcome, 'recommended');
});

test('worked examples: speed and wait match the plan', () => {
  const round = (value) => Math.round(value * 10) / 10;
  const e4b = assessModel(model('gemma-4-e4b'), m1, 'chat', catalogue.reference);
  assert.deepEqual([e4b.speed.slow, e4b.speed.fast].map(round), [12.5, 17.9]);
  assert.deepEqual([e4b.wait.shortest, e4b.wait.longest].map(round), [2.3, 7.2]);
  const m14b = assessModel(model('ministral-3-14b'), rtx3060, 'chat', catalogue.reference);
  assert.deepEqual([m14b.speed.slow, m14b.speed.fast].map(round), [25.7, 36.8]);
  assert.deepEqual([m14b.wait.shortest, m14b.wait.longest].map(round), [0.5, 1.9]);
});

test('a model split between GPU and RAM can only be borderline', () => {
  const place = placeInMemory(12 * GIB, { gpu: 9 * GIB, ram: 12 * GIB });
  assert.deepEqual([place.where, place.ramShare], ['split', 0.25]);
  const split = recommend(catalogue, rtx4090, 'chat').results.filter((result) => result.run.where === 'split');
  assert.ok(split.length > 0);
  assert.ok(split.every((result) => ['borderline', 'no'].includes(result.usable) && result.wait === null));
});

test('the reason for not choosing the largest model follows the four questions', () => {
  const reason = (computer, task) => {
    const { ranked, largest } = recommend(catalogue, computer, task);
    return whyNotLarger(largest, ranked[0]);
  };
  assert.equal(reason(m1, 'documents'), 'cannot run');
  assert.equal(reason(m1, 'coding'), 'not usable');
  assert.equal(reason(rtx3060, 'chat'), 'less usable');
  assert.equal(reason({ type: 'apple', device: device('m4'), ramGiB: 24 }, 'images'), 'not suitable');
});
