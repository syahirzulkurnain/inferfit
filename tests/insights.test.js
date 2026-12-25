import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GIB, TASKS, recommend } from '../js/assess.js';
import {
  borderlineCauses, compareOutcomes, compareRamTypes, compareTasks, countLevels, levelOf, lighterChoice, needsRamType, paceOf,
  smallestFirst, upgrades,
} from '../js/insights.js';
import {
  LEVELS, OUTCOMES, PUBLISHERS, SUITABLE_WORDS, borderlineText, computerText, gib, headline, insights, paceText, speedText,
  tasksInsight, unknownSpeedText, upgradeText, verdictsFor, waitText,
} from '../js/words.js';

const catalogue = JSON.parse(readFileSync(new URL('../data/catalogue.json', import.meta.url), 'utf8'));
const device = (id) => catalogue.devices.find((entry) => entry.id === id);
const card = (id, type, ramGiB, ramType) =>
  ({ type, device: device(id), gpuGiB: device(id).memoryGiB.value, ramGiB, ramType });

const rtx3060 = card('rtx-3060', 'nvidia', 32, 'ddr4');
const rtx5090 = card('rtx-5090', 'nvidia', 128, 'ddr5');
const m1 = { type: 'apple', device: device('m1'), ramGiB: 16 };
const noGpu = { type: 'none', device: null, ramGiB: 16, ramType: 'ddr4' };
const tiny = { ...noGpu, ramGiB: 4 };
const notListed = { type: 'nvidia', device: null, gpuGiB: 12, ramGiB: 16, ramType: null };

// Every listed device, "Not listed" and no card, with common memory sizes and every RAM type.
const RAM_TYPES = ['ddr4', 'ddr5', null];
const manyComputers = [4, 6, 8, 16, 32, 64].flatMap((ramGiB) => [
  ...catalogue.devices.flatMap((entry) => (entry.kind === 'apple' ? [null] : RAM_TYPES)
    .map((ramType) => ({ ...card(entry.id, entry.kind, ramGiB, ramType) }))),
  ...RAM_TYPES.map((ramType) => ({ ...noGpu, ramGiB, ramType })),
  ...[1, 3, 12].map((gpuGiB) => ({ ...notListed, gpuGiB, ramGiB })),
  { type: 'apple', device: null, ramGiB },
]);
function forEveryResult(check) {
  for (const computer of manyComputers) {
    for (const task in TASKS) check(computer, task, recommend(catalogue, computer, task));
  }
}

test('levels: the first match wins', () => {
  const level = (fit, suitable, usable) => levelOf({ run: { fit }, suitable, usable });
  assert.equal(level('no', 'none', 'not reached'), 'big');
  assert.equal(level('yes', 'none', 'comfortable'), 'unsuited');
  assert.equal(level('yes', 'strong', 'unknown'), 'unknown');
  assert.equal(level('yes', 'strong', 'no'), 'slow');
  assert.equal(level('tight', 'partial', 'borderline'), 'try');
  assert.equal(level('yes', 'partial', 'acceptable'), 'well');
  assert.equal(level('yes', 'strong', 'comfortable'), 'well');
});

test('counts cover every model and agree with the outcome', () => {
  forEveryResult((computer, task, { outcome, results, ranked }) => {
    const counts = countLevels(results);
    assert.equal(Object.values(counts).reduce((sum, value) => sum + value), results.length);
    assert.equal(counts.well + counts.try, ranked.length);
    assert.equal(counts.well > 0, outcome === 'recommended');
  });
});

test('every borderline result states a cause, and no other result does', () => {
  forEveryResult((computer, task, { results }) => {
    for (const result of results) {
      const isBorderline = result.usable === 'borderline';
      assert.equal(borderlineCauses(result, task).length > 0, isBorderline);
      const [, , [, , reason]] = verdictsFor(result, task, computer);
      assert.equal(reason.includes('It is borderline because'), isBorderline);
      const [, wait, limit] = reason.match(/up to ([\d.]+) seconds to start, over our limit of (\d+)/) ?? [];
      if (wait) assert.ok(Number(wait) > Number(limit), reason);
    }
  });
});

test('each borderline cause', () => {
  const causes = (changes, task = 'chat') => borderlineCauses({
    usable: 'borderline', run: { where: 'gpu' }, speed: { slow: 20 }, wait: { longest: 5 }, ...changes,
  }, task);
  assert.deepEqual(causes({ speed: { slow: 5.2 } }), ['may write slowly']);
  assert.deepEqual(causes({ wait: { longest: 10.1 } }), ['may wait long']);
  assert.deepEqual(causes({ speed: { slow: 5.3 }, wait: { longest: 10 } }), []);
  assert.deepEqual(causes({ run: { where: 'ram' }, wait: null }), ['uses RAM', 'unknown wait']);
  assert.deepEqual(causes({ run: { where: 'split' }, wait: null }, 'images'), ['uses RAM']);
});

test('an unknown wait is named as the cause without a graphics card', () => {
  const [pick] = recommend(catalogue, noGpu, 'chat').ranked;
  assert.match(borderlineText(pick, 'chat'), /we do not know how long it would take to start/);
});

test('pace: compared with reading, and as the time for 300 words', () => {
  const pace = paceOf({ slow: 10.6, fast: 20 });
  assert.equal(pace.timesReading, 2);
  assert.equal(pace.shortest, 20);
  assert.ok(Math.abs(pace.longest - 37.7) < 0.1);
  assert.match(paceText({ slow: 5, fast: 9 }), /^At times slower/);
  assert.match(paceText({ slow: 5.3, fast: 9 }), /^About as fast/);
  assert.match(paceText({ slow: 10.6, fast: 20 }), /^At least 2.0 times/);
  assert.match(paceText({ slow: 26.4, fast: 30 }), /^At least 4 times/);
  assert.match(paceText({ slow: 60, fast: 90 }), /^More than 10 times/);
  assert.match(paceText({ slow: 53, fast: 90 }), /^At least 10 times/);
  assert.match(paceText({ slow: 15.9, fast: 20 }), /^At least 3 times/);
  assert.match(paceText({ slow: 6.36, fast: 9 }), /^At least 1.2 times/);
  assert.match(paceText({ slow: 6.3, fast: 9 }), /^About as fast/);
  assert.match(paceText({ slow: 56, fast: 90 }), /^More than 10 times/);
});

test('the lighter choice is both faster and smaller, or missing', () => {
  assert.equal(lighterChoice(recommend(catalogue, m1, 'chat').ranked).model.id, 'gemma-4-e2b');
  forEveryResult((computer, task, { ranked }) => {
    const lighter = ranked.length ? lighterChoice(ranked) : null;
    if (lighter) assert.ok(lighter.need < ranked[0].need && lighter.speed.slow > ranked[0].speed.slow);
  });
  const lighter = (need, slow) => lighterChoice([{ need: 5, speed: { slow: 9, fast: 10 } }, { need, speed: { slow, fast: 20 } }]);
  for (const [need, slow] of [[4, 8], [4, 9], [5, 10]]) assert.equal(lighter(need, slow), null);
  assert.equal(lighter(4, 10).need, 4);
});

test('with unknown speed, models are listed by memory and nothing is ranked', () => {
  const { outcome, ranked, unknown } = recommend(catalogue, notListed, 'chat');
  assert.equal(outcome, 'speed unknown');
  assert.equal(ranked.length, 0);
  const needs = smallestFirst(unknown).map((result) => result.need);
  assert.deepEqual(needs, [...needs].sort((a, b) => a - b));
  assert.deepEqual(upgrades(catalogue, notListed, 'chat'), []);
});

test('tasks are compared by running each one', () => {
  for (const { task, outcome, pick } of compareTasks(catalogue, m1)) {
    const expected = recommend(catalogue, m1, task);
    assert.equal(outcome, expected.outcome);
    assert.equal(pick.model.id, expected.ranked[0].model.id);
  }
});

test('a missing RAM type is answered for both types', () => {
  const { ddr4, ddr5, isSame } = compareRamTypes(catalogue, { ...noGpu, ramType: null }, 'chat');
  assert.deepEqual([ddr4.id, ddr5.id, isSame], ['gemma-4-e2b', 'gemma-4-e2b', true]);
  assert.equal(compareRamTypes(catalogue, noGpu, 'chat'), null);
  assert.equal(compareRamTypes(catalogue, notListed, 'chat'), null);
  assert.equal(needsRamType({ ...m1, ramType: null }), false);
});

test('upgrades: which part is changed', () => {
  const changes = (computer) => upgrades(catalogue, computer, 'chat')
    .map((upgrade) => (upgrade.part === 'ram' ? upgrade.computer.ramGiB : upgrade.computer.device.id));
  assert.deepEqual(changes(rtx3060), [64, 'rtx-5060-ti']);
  assert.deepEqual(changes(noGpu), [32, 'rtx-4060']);
  assert.deepEqual(changes(m1), [32]);
  assert.deepEqual(changes(card('rx-9070', 'amd', 32, 'ddr5')), [64, 'rx-7900-xt']);
  assert.deepEqual(changes(rtx5090), []);
  assert.deepEqual(changes(tiny), [8, 'rtx-4060']);
});

test('upgrades: the result is the assessment of the changed computer', () => {
  for (const computer of [rtx3060, noGpu, m1, tiny]) {
    for (const task in TASKS) {
      for (const upgrade of upgrades(catalogue, computer, task)) {
        const after = recommend(catalogue, upgrade.computer, task);
        assert.deepEqual(upgrade.to, countLevels(after.results));
        assert.equal(upgrade.pick?.model, after.ranked[0]?.model);
      }
    }
  }
});

test('upgrades: every effect', () => {
  const [a, b] = [{ name: 'A' }, { name: 'B' }];
  const result = (usable) => ({ run: { fit: 'yes' }, suitable: 'strong', usable, speed: { slow: 20 } });
  const outcome = (well, borderline, pick, unknown = 0) => ({
    results: [
      ...Array(well).fill(result('comfortable')),
      ...Array(borderline).fill(result('borderline')),
      ...Array(unknown).fill(result('unknown')),
    ],
    ranked: pick ? [{ model: pick, speed: { slow: 20 } }] : [],
  });
  const effect = (before, after) => compareOutcomes(before, after).effect;
  assert.equal(effect(outcome(1, 0, a), outcome(2, 0, a)), 'more');
  assert.equal(effect(outcome(1, 0, a), outcome(2, 0, a, 1)), 'more');
  assert.equal(effect(outcome(2, 0, a), outcome(1, 0, a)), 'fewer');
  assert.equal(effect(outcome(1, 0, a), outcome(1, 1, b)), 'more to try');
  assert.equal(effect(outcome(1, 0, a), outcome(1, 1, b, 1)), 'unknown');
  assert.equal(effect(outcome(1, 0, a), outcome(1, 0, b)), 'other pick');
  assert.equal(effect(outcome(1, 0, a), outcome(1, 0, a)), 'same');
  assert.equal(effect(outcome(0, 0, null), outcome(0, 0, null, 1)), 'unknown');
});

test('upgrades: a clear change in speed is one quarter up or one fifth down', () => {
  const model = { name: 'A' };
  const at = (slow) => {
    const result = { model, run: { fit: 'yes' }, suitable: 'strong', usable: 'comfortable', speed: { slow } };
    return { results: [result], ranked: [result] };
  };
  const change = (slow) => compareOutcomes(at(100), at(slow)).speedChange;
  assert.equal(change(124), null);
  assert.equal(change(125).isFaster, true);
  assert.equal(change(81), null);
  assert.equal(change(80).isFaster, false);
  assert.deepEqual([change(80).from.slow, change(80).to.slow, change(80).ratio], [100, 80, 0.8]);
});

test('upgrades: the suggested card adds at least 4 GB, then has the least memory, then is the slowest', () => {
  const entry = (id, memory, speed) => ({ ...device('rtx-3060'), id, memoryGiB: { value: memory }, generateTps: { value: speed } });
  const suggested = (...devices) => upgrades({ ...catalogue, devices }, { ...rtx3060, gpuGiB: 8 }, 'chat')
    .find(({ part }) => part === 'card')?.computer.device.id;
  assert.equal(suggested(entry('big', 16, 10), entry('fast', 12, 90), entry('slow', 12, 50)), 'slow');
  assert.equal(suggested(entry('too-small', 11, 10), entry('enough', 12, 90)), 'enough');
  assert.equal(suggested(entry('too-small', 11, 10)), undefined);
});

test('upgrades: with an unknown RAM type, no verdict contradicts both answers', () => {
  forEveryResult((computer, task) => {
    if (computer.ramType !== null || !(computer.device || computer.type === 'none')) return;
    for (const upgrade of upgrades(catalogue, computer, task)) {
      if (upgrade.effect !== 'same') continue;
      const effects = ['ddr4', 'ddr5'].map((ramType) => compareOutcomes(
        recommend(catalogue, { ...computer, ramType }, task), recommend(catalogue, { ...upgrade.computer, ramType }, task)).effect);
      assert.ok(effects.includes('same'), `${computerText(computer)}, ${task}: ${effects}`);
    }
  });
});

test('the headline counts what the results contain', () => {
  const text = (computer) => headline(recommend(catalogue, computer, 'chat'), 'your computer');
  assert.equal(text(rtx3060), '10 of 16 models should work well on your computer.');
  assert.equal(text(noGpu), 'No sure fit on your computer, but 10 models are worth a try.');
  assert.equal(text(notListed), '14 models would fit on your computer, but we cannot say how fast.');
  assert.equal(text(tiny), 'These models need more memory than your computer can spare.');
  const with6 = recommend(catalogue, { ...noGpu, ramGiB: 6 }, 'documents');
  assert.equal(headline(with6, 'your computer'), 'None of these models would work well on your computer for this task.');
  const one = { outcome: 'worth trying', results: [{ run: { fit: 'yes' }, suitable: 'strong', usable: 'borderline' }] };
  assert.equal(headline(one, 'your computer'), 'No sure fit on your computer, but 1 model is worth a try.');
});

// Exact wording
const say = (computer, task) => insights(catalogue, computer, task, recommend(catalogue, computer, task))
  .map(({ title, text }) => `${title} | ${text}`);
const advise = (computer, task) => upgrades(catalogue, computer, task).map((upgrade) => {
  const { name, answer, tone, text, caveat } = upgradeText(upgrade, task);
  return [name, answer, tone, text, caveat];
});
const m4 = { ...m1, device: device('m4') };
const rtx4060 = card('rtx-4060', 'nvidia', 16, null);
const rtx5070 = card('rtx-5070', 'nvidia', 32, 'ddr5');
const rtx4090 = card('rtx-4090', 'nvidia', 64, 'ddr5');
const CARD_CAVEAT = 'For desktop computers. Check that the card fits and that the power supply is strong enough.';
const RAM_CAVEAT = 'Check that your computer accepts more memory.';
const LEFT_OUT = 'The wait leaves out loading the model and any hidden reasoning before the answer.';

test('wording: a comfortable first choice on a card', () => {
  assert.deepEqual(say(rtx3060, 'chat'), [
    `Answers should come faster than you read them | At least 4 times as fast as most people read. A 300-word answer would take about 11 to 16 seconds to write. Expect it to start within 2 seconds of a typical request. ${LEFT_OUT}`,
    'It fits, with room to spare | Ministral 3 14B would leave 1.58 GiB of the memory available to it unused. It would run from the fastest memory in this computer.',
    'Bigger is not better here | Qwen3.6 35B-A3B is the largest model that would load, but it would be less comfortable to use. It is borderline because part of it would run from slower RAM and we do not know how long it would take to start.',
    'It can do more than this | Models here should also work well for coding help, long documents, and understanding images.',
  ]);
});

test('wording: a larger model that is acceptable, not borderline', () => {
  assert.equal(say(m4, 'images')[2], 'Bigger is not better here | Ministral 3 14B is the largest model that would load, but it would be less comfortable to use. It would write at 8.2 to 12 tokens a second. The slow end is below 10.6, where we start to call it comfortable for this task.');
});

test('wording: a borderline first choice', () => {
  const [pace, memory, bigger, tasks] = say(m1, 'documents');
  assert.equal(pace, `It may test your patience | At least 4 times as fast as most people read. A 300-word answer would take about 11 to 16 seconds to write. It is borderline because it could take up to 169 seconds to start, over our limit of 120. ${LEFT_OUT}`);
  assert.equal(memory, 'It fits, with room to spare | Gemma 4 E2B would leave 7.61 GiB of the memory available to it unused. It would run from the fastest memory in this computer.');
  assert.equal(bigger, 'Bigger is not better here | Ministral 3 14B is the largest model that would load, but it needs 13.2 GiB for this task and there is 11.2 GiB available.');
  assert.equal(tasks, 'Another task may suit it better | Models here should work well for everyday chat, coding help, and understanding images.');
});

test('wording: no graphics card', () => {
  assert.deepEqual(say(noGpu, 'chat'), [
    'We cannot promise it will feel quick | At least 3 times as fast as most people read. A 300-word answer would take about 15 to 23 seconds to write. It is borderline because it would run from RAM instead of a faster graphics card and we do not know how long it would take to start.',
    'It fits, with room to spare | Gemma 4 E2B would leave 8.55 GiB of the memory available to it unused. It shares RAM with your other programs, so close large ones if it slows down.',
    'Bigger is not better here | gpt-oss 20B is the largest model that would load, but its model card supports this task less directly than the one for Gemma 4 E2B.',
    'Other tasks are not easier | Coding help, long documents, and understanding images would be a stretch: worth a try, but not a sure fit.',
  ]);
});

test('wording: nothing usable, nothing fits, and only the RAM type missing', () => {
  assert.deepEqual(say({ ...noGpu, ramGiB: 6, ramType: null }, 'documents'), [
    'What stands in the way | All 16 models need more memory than there is.',
    'Another task may suit it better | Models would fit for everyday chat and coding help, but we cannot say how fast. We found no usable model for understanding images.',
  ]);
  assert.deepEqual(say(tiny, 'chat'), [
    'What stands in the way | After leaving room for the system, no memory is left for a model. Even the smallest model here needs more.',
  ]);
  assert.deepEqual(say({ ...noGpu, ramGiB: 5 }, 'chat'), [
    'What stands in the way | After leaving room for the system, 1.00 GiB is available. Even the smallest model here needs more.',
  ]);
  assert.match(say({ ...notListed, gpuGiB: 2, ramGiB: 4 }, 'chat')[0], /for the system, 1\.00 GiB is available\./);
  assert.deepEqual(say({ ...noGpu, ramType: null }, 'chat'), [
    'Your RAM type would settle it | With DDR4 or DDR5, the first model to try would be Gemma 4 E2B. Choose your RAM type to see how fast it should be.',
  ]);
});

test('wording: a card that is not listed', () => {
  const why = 'Why there is no best match | We have no speed figure for this hardware, so we do not guess. Memory is all we can check.';
  assert.deepEqual(say(notListed, 'chat'), [why,
    'Start with models that fit on the card | 10 of these 14 models would fit entirely on the graphics card. The rest would spill into slower RAM.']);
  assert.deepEqual(say({ ...notListed, gpuGiB: 1 }, 'chat'), [why]);
  assert.deepEqual(say({ ...notListed, gpuGiB: 3, ramGiB: 5 }, 'chat'), [why,
    'It fits on the card | This model would fit entirely on the graphics card, so none would spill into slower RAM.']);
  assert.deepEqual(say({ type: 'apple', device: null, ramGiB: 16 }, 'chat'), [why]);
});

test('wording: a missing RAM type is named as the reason, a missing card figure as another', () => {
  assert.equal(unknownSpeedText(rtx4060), 'The speed depends on your RAM type. Choose it if you know it.');
  assert.equal(unknownSpeedText({ ...noGpu, ramType: null }), 'The speed depends on your RAM type. Choose it if you know it.');
  assert.equal(unknownSpeedText(notListed), 'We have no speed figure for this hardware, so we do not guess.');
  assert.equal(unknownSpeedText({ type: 'apple', device: null, ramGiB: 16 }), 'We have no speed figure for this hardware, so we do not guess.');
  assert.equal(say(rtx4060, 'chat')[2], 'We cannot judge the biggest | Qwen3-Coder 30B-A3B is the largest model that would load, but we cannot say how fast it would be. The speed depends on your RAM type. Choose it if you know it.');
});

test('wording: every upgrade verdict', () => {
  assert.deepEqual(advise(rtx5070, 'chat'), [
    ['64 GB of RAM', 'More to try', 'mixed', 'For everyday chat: 5 models would be worth a try instead of 4. The number that should work well stays at 10. The best match would still be Ministral 3 14B.', RAM_CAVEAT],
    ['NVIDIA RTX 5060 Ti with 16 GB', 'More models, slower', 'mixed', 'For everyday chat: 11 models should work well instead of 10. The best match would still be Ministral 3 14B. It would write more slowly: 31 to 44 tokens a second instead of 43 to 62.', CARD_CAVEAT],
  ]);
  assert.deepEqual(advise(rtx4090, 'chat'), [
    ['128 GB of RAM', 'No extra models', 'off', 'For everyday chat: the number that should work well stays at 14. The best match would still be Gemma 4 26B-A4B.', RAM_CAVEAT],
    ['NVIDIA RTX 5090 with 32 GB', 'No extra models, faster', 'good', 'For everyday chat: the number that should work well stays at 14. The best match would still be Gemma 4 26B-A4B. It would write about 1.6 times as fast, but it is already over 100 tokens a second.', CARD_CAVEAT],
  ]);
  assert.match(advise(rtx4090, 'images')[1][3], /It would write faster: 49 to 70 tokens a second instead of 32 to 45\.$/);
  assert.deepEqual(advise(rtx4060, 'chat'), [
    ['32 GB of RAM', 'Cannot say', 'unknown', 'For everyday chat: the number that should work well stays at 8. 1 more model would fit, but we cannot say how fast. The speed depends on your RAM type. Choose it if you know it. The best match would still be Gemma 4 E4B.', RAM_CAVEAT],
    ['NVIDIA RTX 3060 with 12 GB', 'More models', 'good', 'For everyday chat: 10 models should work well instead of 8. The best match would be Ministral 3 14B, at 26 to 37 tokens a second. The current first choice, Gemma 4 E4B, would write faster: 67 to 95 tokens a second instead of 52 to 75.', CARD_CAVEAT],
  ]);
  assert.deepEqual(advise(m1, 'documents'), [
    ['32 GB of memory', 'More to try', 'mixed', 'For long documents: 10 models would be worth a try instead of 6. The number that should work well stays at 0. The first one to try would still be Gemma 4 E2B.', 'For choosing another Mac: memory cannot be added later, and not every chip is sold with this much.'],
  ]);
});

// Results that no listed computer gives today, or that are rare.
const strong = { value: 'strong' };
const made = (name, changes = {}) => ({
  model: { name, thinking: { value: 'none' }, tasks: { chat: { level: strong } }, parameters: { value: 1 }, visionBytes: { value: 1 } },
  need: 5 * GIB, load: { fit: 'yes', where: 'gpu', budget: 10 * GIB }, run: { fit: 'yes', where: 'gpu', ramShare: 0, budget: 10 * GIB },
  speed: { slow: 20, fast: 30 }, wait: { shortest: 1, longest: 2 }, usable: 'comfortable', suitable: 'strong', ...changes,
});
const sayFor = (pick, largest = pick, results = [pick]) => insights(catalogue, rtx3060, 'chat',
  { outcome: 'recommended', results, ranked: [pick], largest, unknown: [] });
const biggerText = (changes, pickChanges) => sayFor(made('A', pickChanges), made('B', changes))[2].text;

test('wording: pace, wait and memory at their limits', () => {
  const pace = (changes) => sayFor(made('A', changes))[0];
  assert.equal(pace({ speed: { slow: 6, fast: 9 }, usable: 'acceptable' }).title, 'Answers should keep up with your reading');
  assert.equal(pace({ speed: { slow: 6.4, fast: 9 }, usable: 'acceptable' }).title, 'Answers should come faster than you read them');
  assert.match(pace({}).text, /start within 2 seconds of a typical request\. The wait leaves out loading the model\.$/);
  assert.match(pace({ wait: { shortest: 0.1, longest: 0.4 } }).text, /within 1 second of/);
  assert.match(pace({ wait: null }).text, /to write\. We could not estimate the wait before it starts for images\.$/);
  assert.match(pace({ speed: { slow: 81, fast: 99 } }).text, /would take under 5 seconds to write/);
  assert.match(pace({ speed: { slow: 80, fast: 100 } }).text, /would take about 4 to 5 seconds to write/);
  assert.equal(borderlineText(made('A', { usable: 'borderline', speed: { slow: 4, fast: 9 } }), 'chat'), 'It is borderline because it may write more slowly than this task needs.');
  assert.equal(pace({ usable: 'borderline', speed: { slow: 4, fast: 9 } }).title, 'It may test your patience');
  const memory = (changes) => sayFor(made('A', changes))[1];
  assert.equal(memory({ need: 9.1 * GIB }).title, 'It fits, with a little to spare');
  assert.equal(memory({ need: 9 * GIB }).title, 'It fits, with room to spare');
  assert.deepEqual(memory({ need: 9.5 * GIB, run: { fit: 'tight', where: 'gpu', budget: 10 * GIB } }), {
    title: 'It is a tight squeeze',
    text: 'A would use over 90% of the memory available to it, leaving 0.50 GiB. Close large programs before you start it.',
  });
  const split = (ramShare) => memory({ run: { fit: 'yes', where: 'split', ramShare, budget: 10 * GIB } }).text;
  assert.match(split(0.25), /About 25% of it would sit in slower RAM, which holds the speed back\.$/);
  assert.match(split(0.001), /unused\. Less than 1% of it/);
  assert.match(split(0.01), /About 1% of it/);
  assert.match(split(0.6), /About 60% of it/);
});

test('wording: every reason a larger model lost', () => {
  assert.match(biggerText({ usable: 'no', speed: { slow: 2, fast: 4 }, wait: null }),
    /it would be too slow\. It would write at 2\.0 to 4\.0 tokens a second\. This task needs at least 5\.3\. The wait before it starts is unknown\.$/);
  assert.match(biggerText({ suitable: 'none' }), /^B is the largest model that would load, but it does not suit this task\./);
  assert.match(biggerText({ run: { fit: 'tight', where: 'gpu', budget: 10 * GIB } }), /but it would use over 90% of the memory available to it\.$/);
  assert.match(biggerText({ usable: 'acceptable', speed: { slow: 6, fast: 9 } }, { usable: 'acceptable' }), /but it would write more slowly, at 6\.0 to 9\.0 tokens a second\.$/);
  const same = made('A');
  assert.deepEqual(sayFor(same)[2], { title: 'This is already the biggest', text: 'A is the largest model in our list that would load here.' });
});

test('wording: models that stand in the way, one or several', () => {
  const blocked = (...results) => insights(catalogue, rtx3060, 'chat', { outcome: 'none usable', results, ranked: [], largest: null, unknown: [] })[0].text;
  const big = made('A', { run: { fit: 'no' } });
  const slow = made('B', { usable: 'no' });
  const unsuited = made('C', { suitable: 'none' });
  assert.equal(blocked(big, slow, unsuited), 'Of 3 models, 1 needs more memory than there is, 1 would write too slowly or keep you waiting too long, and 1 would run, but the publisher does not offer it for this task.');
  assert.equal(blocked(big, big, unsuited, unsuited), 'Of 4 models, 2 need more memory than there is and 2 would run, but the publisher does not offer them for this task.');
});

test('wording: other tasks, compared with this one', () => {
  const tasks = (current, ...others) => {
    const { title, text } = tasksInsight(['chat', 'coding', 'documents', 'images'].map((task, index) =>
      ({ task, outcome: [current, ...others][index] })), 'chat');
    return `${title} | ${text}`;
  };
  assert.equal(tasks('recommended', 'worth trying', 'speed unknown', 'none fit'), 'Other tasks are less certain | Coding help would be a stretch: worth a try, but not a sure fit. Models would fit for long documents, but we cannot say how fast. We found no usable model for understanding images.');
  assert.equal(tasks('recommended', 'none usable', 'none fit', 'none fit'), 'Other tasks are not easier | We found no usable model for coding help, long documents, and understanding images.');
  assert.match(tasks('none usable', 'speed unknown', 'none fit', 'none fit'), /^Another task may suit it better \|/);
  assert.match(tasks('speed unknown', 'worth trying', 'none fit', 'none fit'), /^Another task may suit it better \|/);
  assert.match(tasks('recommended', 'recommended', 'none fit', 'none fit'), /^It can do more than this \| Models here should also work well for coding help\./);
});

test('wording: upgrades that are rare', () => {
  const pick = { model: { name: 'A' }, speed: { slow: 20, fast: 30 } };
  const counts = { well: 2, try: 1, unknown: 0 };
  const text = (changes) => {
    const { answer, tone, text: words } = upgradeText({ part: 'ram', computer: noGpu, from: counts, to: counts, pick, isNewPick: false, speedChange: null, ...changes }, 'chat');
    return `${answer}, ${tone}: ${words}`;
  };
  assert.equal(text({ effect: 'fewer', to: { ...counts, well: 1 } }), 'Fewer models, bad: For everyday chat: only 1 model should work well instead of 2. The best match would still be A.');
  assert.equal(text({ effect: 'other pick', isNewPick: true }), 'A different first choice, mixed: For everyday chat: the number that should work well stays at 2. The best match would be A, at 20 to 30 tokens a second.');
  assert.match(text({ effect: 'unknown', to: { ...counts, unknown: 2 } }), /2 more models would fit, but we cannot say how fast\./);
  assert.match(text({ effect: 'same', pick: null }), /stays at 2\.$/);
  const over = { slow: 130, fast: 200 };
  assert.match(text({ effect: 'same', speedChange: { ...pick, isFaster: false, ratio: 0.7, from: over, to: over } }),
    /^No extra models, slower, mixed: .* It would write more slowly, but still at over 100 tokens a second\.$/);
  assert.match(text({ effect: 'more', speedChange: { ...pick, isFaster: true, ratio: 2, from: pick.speed, to: over } }),
    /^More models, faster, good: .* It would write faster: over 100 tokens a second instead of 20 to 30\.$/);
});

test('wording: the four answers in the details', () => {
  const reasons = (result, task = 'chat', computer = rtx3060) => verdictsFor(result, task, computer).map(([, [word], reason]) => `${word}: ${reason}`);
  const quoted = made('A');
  quoted.model.tasks.chat.quote = 'made for **chat**';
  assert.deepEqual(reasons(quoted), [
    'Yes: Fits on the GPU with a short conversation.',
    'Yes: This task needs 5.00 GiB of 10.0 GiB available, on the GPU.',
    'Comfortable: It would write at 20 to 30 tokens a second. This task needs at least 5.3. Wait before it starts: 1.0 to 2.0 seconds. Our limit is 10.',
    'Yes: The publisher says: “made for chat”.',
  ]);
  const inRam = { fit: 'yes', where: 'ram', budget: 10 * GIB };
  assert.equal(reasons(made('A', { load: inRam }))[0], 'Yes: Fits in RAM with a short conversation.');
  assert.equal(reasons(made('A', { load: { ...inRam, where: 'split' } }))[0], 'Yes: Fits split between the graphics card and slower RAM with a short conversation.');
  const none = { fit: 'no', where: null, budget: 0 };
  assert.deepEqual(reasons(made('A', { load: none, run: { ...none, budget: 4 * GIB }, usable: 'not reached', suitable: 'none' })), [
    'No: Even a short conversation needs more than this computer has. After leaving room for the system, there is none.',
    'No: This task needs 5.00 GiB. There is 4.00 GiB available.',
    'Not reached: It cannot run, so speed does not matter.',
    'No: The publisher does not name this kind of task as an intended use.',
  ]);
  assert.equal(reasons(made('A', { usable: 'unknown', speed: null }), 'chat', rtx4060)[2], 'Unknown: The speed depends on your RAM type. Choose it if you know it.');
  const textOnly = recommend(catalogue, rtx3060, 'images').results.find(({ model }) => model.id === 'gpt-oss-20b');
  assert.match(reasons(textOnly, 'images')[2], /5\.3\. The wait before it starts was not assessed\./);
  assert.equal(reasons(textOnly, 'images')[3], 'No: It has no image file, so we treat it as text only.');
  const seesImages = recommend(catalogue, rtx3060, 'images').results.find(({ model }) => model.id === 'gemma-4-12b');
  assert.match(reasons(seesImages, 'images')[3], /^Yes: The publisher says: “/);
});

test('rounding never moves a figure onto or across its limit', () => {
  assert.equal(speedText({ slow: 10.58, fast: 14.4 }, 'chat'), '10.58 to 14 tokens a second');
  assert.equal(speedText({ slow: 5.28, fast: 9 }, 'chat'), '5.28 to 9.0 tokens a second');
  assert.equal(speedText({ slow: 99.7, fast: 130 }, 'chat'), '99.7 to over 100 tokens a second');
  assert.equal(speedText({ slow: 101, fast: 130 }, 'chat'), 'Over 100 tokens a second');
  assert.equal(speedText(null, 'chat'), 'Unknown');
  assert.equal(waitText({ shortest: 3.2, longest: 10.04 }, 'chat'), '3.2 to 10.04 seconds');
  assert.equal(waitText({ shortest: 3.2, longest: 10.04 }, 'coding'), '3.2 to 10 seconds');
  assert.equal(waitText({ shortest: 0.04, longest: 1.2 }, 'chat'), 'Up to 1.2 seconds');
  assert.equal(waitText({ shortest: 0.2, longest: 0.9 }, 'chat'), 'Under 1 second');
  assert.equal(waitText(null, 'chat'), 'Unknown');
  assert.equal(gib(11.21 * GIB), '11.2 GiB');
  assert.equal(gib(11.21 * GIB, 11.2 * GIB), '11.21 GiB');
  assert.equal(gib(9.876 * GIB), '9.88 GiB');
});

test('wording: verdict words, with the tone that sets their colour and symbol', () => {
  assert.deepEqual(LEVELS, {
    well: ['Should work well', 'good'], try: ['Worth a try', 'mixed'], unknown: ['Speed unknown', 'unknown'],
    slow: ['Too slow', 'bad'], big: ['Too big', 'bad'], unsuited: ['Not for this task', 'off'],
  });
  assert.deepEqual(OUTCOMES, {
    recommended: ['Should work well', 'good'], 'worth trying': ['Worth a try', 'mixed'], 'speed unknown': ['Speed unknown', 'unknown'],
    'none usable': ['No good fit', 'bad'], 'none fit': ['Too little memory', 'bad'],
  });
  assert.deepEqual(SUITABLE_WORDS, { strong: ['Yes', 'good'], partial: ['Partly', 'mixed'], none: ['No', 'bad'] });
  assert.deepEqual(PUBLISHERS, { Qwen: 'Qwen', google: 'Google', openai: 'OpenAI', mistralai: 'Mistral AI', 'ibm-granite': 'IBM' });
  const verdicts = (changes) => verdictsFor(made('A', changes), 'chat', rtx3060).map(([question, words]) => [question, ...words]);
  assert.deepEqual(verdicts({}), [
    ['Can it load?', 'Yes', 'good'], ['Can it run?', 'Yes', 'good'], ['Is it usable?', 'Comfortable', 'good'], ['Is it suitable?', 'Yes', 'good'],
  ]);
  const fit = (value) => verdicts({ run: { fit: value, where: 'gpu', budget: 10 * GIB } })[1].slice(1);
  assert.deepEqual([fit('tight'), fit('no')], [['Tight', 'mixed'], ['No', 'bad']]);
  const usable = (value) => verdicts({ usable: value, speed: { slow: 4, fast: 9 } })[2].slice(1);
  assert.deepEqual(['acceptable', 'borderline', 'no', 'unknown', 'not reached'].map(usable),
    [['Acceptable', 'good'], ['Borderline', 'mixed'], ['Too slow', 'bad'], ['Unknown', 'unknown'], ['Not reached', 'unknown']]);
});

test('wording: the computer', () => {
  assert.equal(computerText(m1), 'Apple M1 with 16 GB of memory');
  assert.equal(computerText({ ...m1, device: null }), 'a Mac with 16 GB of memory');
  assert.equal(computerText(noGpu), 'a computer with 16 GB of RAM and no separate graphics card');
  assert.equal(computerText(notListed), 'a graphics card with 12 GB of its own memory, and 16 GB of RAM');
});

test('every computer and task gets complete and true sentences', () => {
  forEveryResult((computer, task, assessment) => {
    const { results, ranked, largest } = assessment;
    const items = insights(catalogue, computer, task, assessment);
    const sentences = [
      headline(assessment, 'your computer'),
      ...items.flatMap(({ title, text }) => [`${title}.`, text]),
      ...upgrades(catalogue, computer, task).map((upgrade) => upgradeText(upgrade, task).text),
      ...results.flatMap((result) => verdictsFor(result, task, computer).map(([, , reason]) => reason)),
    ];
    for (const text of sentences) {
      assert.match(text, /^([A-Z0-9]|gpt-oss).*[.”]$/s);
      assert.doesNotMatch(text, /undefined|null|NaN|Infinity|\[object/);
      assert.doesNotMatch(text, / {2}| [.,]|\b(because|for|of|and|at|with) ?\./, 'Something is missing');
      assert.doesNotMatch(text, /(^|[^.\d])(1 (more )?(models|seconds)|0 of these|0\.00 GiB)/, 'Wrong number');
    }
    const bigger = items.find(({ text }) => text.includes('is the largest model that would load'));
    if (bigger?.text.includes('It is borderline')) assert.ok([largest.usable, ranked[0].usable].includes('borderline'));
    if (bigger?.text.includes('less comfortable')) assert.match(bigger.text, /borderline because [a-z]|The slow end is below/);
  });
});
