import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  GIB, TASKS, assessModel, findProblems, fitAgainst, memoryBudget, memoryNeeded, placeInMemory, recommend,
  whyNotLarger,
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

test('a card or chip must be chosen, but may be "not listed"', () => {
  assert.deepEqual(findProblems({ ...rtx3060, device: undefined }).map((problem) => problem.field), ['device']);
  assert.deepEqual(findProblems({ ...m1, device: undefined }).map((problem) => problem.field), ['device']);
  assert.deepEqual(findProblems({ ...rtx3060, device: null }), []);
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

test('memory available for each kind of computer', () => {
  const inGiB = (computer) => {
    const { gpu, ram } = memoryBudget(computer);
    return [gpu / GIB, ram / GIB];
  };
  assert.deepEqual(inGiB({ type: 'apple', ramGiB: 10 }), [7, 0]);
  for (const type of ['nvidia', 'amd', 'other']) {
    assert.deepEqual(inGiB({ type, gpuGiB: 12, ramGiB: 32 }), [11, 28]);
  }
  assert.deepEqual(inGiB({ type: 'none', ramGiB: 16 }), [0, 12]);
  assert.deepEqual(inGiB({ type: 'none', ramGiB: 2 }), [0, 0]);
});

test('loading is judged with a 4,096 token conversation', () => {
  const large = model('qwen3.6-35b-a3b');
  const { load } = assessModel(large, rtx3060, 'chat', catalogue.reference);
  const expected = 1 - (11 * GIB) / memoryNeeded(large, 4096, 'chat');
  assert.ok(Math.abs(load.ramShare - expected) < 1e-9);
});

// Expected values were worked out from the formulas in docs/plan.md, separately from the app.
const m5Max = { type: 'apple', device: device('m5-max'), ramGiB: 64 };
const speedCases = [
  ['ordinary model, split', 'ministral-3-14b', rtx4060, 'chat', [6.11, 18.57], null],
  ['mixture of experts, split', 'qwen3.6-35b-a3b', rtx3060, 'chat', [8.66, 25.08], null],
  ['ordinary model, DDR4 only', 'gemma-4-e2b', noGpu, 'chat', [17.16, 27.45], null],
  ['mixture of experts, DDR5 only', 'gpt-oss-20b', { ...noGpu, ramGiB: 32, ramType: 'ddr5' }, 'chat', [10.39, 24.93], null],
  ['mixture of experts, AMD card', 'gpt-oss-20b', card('rx-9070-xt', 'amd', 32, 'ddr5'), 'chat', [122.88, 184.32], [0.05, 0.21]],
  ['ordinary model, M5 chip', 'ministral-3-3b', m5Max, 'documents', null, [2.71, 18.96]],
];
for (const [name, id, computer, task, speed, wait] of speedCases) {
  test(`speed and wait: ${name}`, () => {
    const result = assessModel(model(id), computer, task, catalogue.reference);
    const round = (value) => Math.round(value * 100) / 100;
    if (speed) assert.deepEqual([result.speed.slow, result.speed.fast].map(round), speed);
    assert.deepEqual(result.wait && [result.wait.shortest, result.wait.longest].map(round), wait);
  });
}

// A pretend graphics card that gives an ordinary model an exact slow speed and longest wait.
// The fast speed is then slow ÷ 0.7, and the shortest wait is longest ÷ 4.
function usableWith(task, prompt, slowSpeed, longestWait) {
  const subject = model('gemma-4-12b');
  const { reference } = catalogue;
  const generate = (slowSpeed / 0.7) * (subject.readBytesPerToken.value / reference.fileBytes.value);
  const read = (prompt / longestWait / 0.25) * (subject.activeParameters.value / reference.parameters.value);
  const pretend = { id: 'pretend', generateTps: { value: generate }, promptTps: { value: read } };
  const computer = { type: 'nvidia', device: pretend, gpuGiB: 100, ramGiB: 32, ramType: 'ddr5' };
  return assessModel(subject, computer, task, reference).usable;
}
const usableLimits = [
  // task, prompt tokens, minimum speed, comfortable speed, longest wait
  ['chat', 500, 5.3, 10.6, 10],
  ['coding', 4000, 10.6, 21.2, 30],
  ['documents', 24000, 5.3, 10.6, 120],
];
for (const [task, prompt, minimum, comfortable, limit] of usableLimits) {
  test(`usable limits for ${task}`, () => {
    const usable = (speed, wait) => usableWith(task, prompt, speed, wait);
    assert.equal(usable(comfortable * 1.01, limit * 0.99), 'comfortable');
    assert.equal(usable(comfortable * 0.99, limit * 0.99), 'acceptable');
    assert.equal(usable(minimum * 1.01, limit * 0.99), 'acceptable');
    assert.equal(usable(minimum * 0.99, limit * 0.99), 'borderline');
    assert.equal(usable(minimum * 0.7 * 1.01, limit * 0.99), 'borderline');
    assert.equal(usable(minimum * 0.7 * 0.99, limit * 0.99), 'no');
    assert.equal(usable(comfortable * 1.01, limit * 1.01), 'borderline');
    assert.equal(usable(comfortable * 1.01, limit * 4 * 0.99), 'borderline');
    assert.equal(usable(comfortable * 1.01, limit * 4 * 1.01), 'no');
  });
}

test('usable limits for images ignore the wait', () => {
  assert.equal(usableWith('images', 1, 10.6 * 1.01, 9999), 'comfortable');
  assert.equal(usableWith('images', 1, 10.6 * 0.99, 9999), 'acceptable');
  assert.equal(usableWith('images', 1, 5.3 * 1.01, 9999), 'acceptable');
  assert.equal(usableWith('images', 1, 5.3 * 0.99, 9999), 'borderline');
  assert.equal(usableWith('images', 1, 5.3 * 0.7 * 0.99, 9999), 'no');
});

test('a split model stays borderline for images, however fast', () => {
  const fast = { id: 'pretend', generateTps: { value: 1000 }, promptTps: { value: 1000 } };
  const computer = { ...rtx3060, device: fast, gpuGiB: 7.5, ramType: 'ddr5' };
  const result = assessModel(model('gemma-4-12b'), computer, 'images', catalogue.reference);
  assert.equal(result.run.where, 'split');
  assert.ok(result.speed.slow > 10.6);
  assert.equal(result.usable, 'borderline');
});

test('each task uses its own conversation length', () => {
  const lengths = { chat: 8192, coding: 16384, documents: 32768, images: 8192 };
  const subject = model('qwen3.5-9b');
  for (const [task, length] of Object.entries(lengths)) {
    const { need } = assessModel(subject, rtx4090, task, catalogue.reference);
    assert.equal(need, memoryNeeded(subject, length, task));
  }
});

test('a sliding cache is never longer than the conversation', () => {
  const { cache } = model('gemma-4-12b');
  const change = memoryNeeded(model('gemma-4-12b'), 1024, 'chat') - memoryNeeded(model('gemma-4-12b'), 512, 'chat');
  assert.equal(change, 512 * (cache.fullBytesPerToken.value + cache.slidingBytesPerToken.value));
});

test('nothing usable: models load, but all are too slow', () => {
  const slow = { id: 'pretend', generateTps: { value: 0.1 }, promptTps: { value: 1 } };
  const { outcome, largest } = recommend(catalogue, { ...rtx4090, device: slow, ramGiB: 4 }, 'chat');
  assert.equal(outcome, 'none usable');
  assert.ok(largest);
});

test('a model cannot run past its longest context', () => {
  const short = { ...model('gemma-4-e2b'), maxContext: { value: 16384 } };
  assert.equal(assessModel(short, rtx3060, 'coding', catalogue.reference).run.fit, 'yes');
  assert.equal(assessModel(short, rtx3060, 'documents', catalogue.reference).run.fit, 'no');
});

test('a model without an image file does not suit images', () => {
  const textOnly = { ...model('gemma-4-e2b'), visionBytes: { value: null } };
  assert.equal(assessModel(textOnly, rtx3060, 'images', catalogue.reference).suitable, 'none');
});

test('ranking: evidence, then memory fit, then size or speed', () => {
  const base = model('gemma-4-e2b');
  const variant = (id, changes) => ({ ...base, id, ...changes });
  const first = (computer, ...models) =>
    recommend({ ...catalogue, models }, computer, 'chat').ranked[0].model.id;
  const evidence = (value) => ({ tasks: { chat: { level: { value } } } });
  const size = (value) => ({ parameters: { value } });

  const partialButLarge = variant('partial', { ...evidence('partial'), ...size(9e9) });
  assert.equal(first(rtx3060, partialButLarge, variant('strong', evidence('strong'))), 'strong');

  const tightButLarge = variant('tight', { fileBytes: { value: 10 * GIB }, ...size(9e9) });
  assert.equal(first(rtx3060, tightButLarge, variant('roomy', {})), 'roomy');

  const large = variant('large', { ...size(9e9), readBytesPerToken: { value: base.readBytesPerToken.value * 1.1 } });
  assert.equal(first(rtx3060, variant('small', {}), large), 'large');
  assert.equal(first(noGpu, large, variant('small', {})), 'small');
  assert.equal(first(noGpu, variant('small', {}), variant('large', size(9e9))), 'large');
});

test('every reason for not choosing a larger model', () => {
  const pick = { usable: 'comfortable', suitable: 'strong', run: { fit: 'yes' } };
  const reason = (changes) => whyNotLarger({ ...pick, ...changes }, pick);
  assert.equal(reason({ run: { fit: 'no' }, usable: 'not reached' }), 'cannot run');
  assert.equal(reason({ usable: 'unknown' }), 'speed unknown');
  assert.equal(reason({ usable: 'no', suitable: 'none' }), 'not usable');
  assert.equal(reason({ usable: 'borderline', suitable: 'none' }), 'not suitable');
  assert.equal(reason({ usable: 'borderline', suitable: 'partial' }), 'less usable');
  assert.equal(reason({ suitable: 'partial', run: { fit: 'tight' } }), 'weaker evidence');
  assert.equal(reason({ run: { fit: 'tight' } }), 'tight memory');
  assert.equal(reason({}), 'slower');
});
