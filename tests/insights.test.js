import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TASKS, recommend } from '../js/assess.js';
import {
  borderlineCauses, compareOutcomes, compareRamTypes, compareTasks, countLevels, levelOf, lighterChoice, paceOf,
  smallestFirst, upgrades,
} from '../js/insights.js';
import { borderlineText, headline, insights, paceText, upgradeText, verdictsFor } from '../js/words.js';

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

// Every listed device and typical memory size, for rules that must always hold.
const manyComputers = [
  ...catalogue.devices.flatMap((entry) => [8, 16, 64].map((ramGiB) => ({
    type: entry.kind, device: entry, gpuGiB: entry.memoryGiB.value, ramGiB, ramType: 'ddr5',
  }))),
  ...[4, 8, 16, 64].flatMap((ramGiB) => ['ddr4', 'ddr5', null].map((ramType) => ({ ...noGpu, ramGiB, ramType }))),
  notListed,
];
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
      const [, , [, , reason]] = verdictsFor(result, task);
      assert.equal(reason.includes('It is borderline because'), isBorderline);
      const [, wait, limit] = reason.match(/up to (\d+) seconds, over our limit of (\d+)/) ?? [];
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
  assert.deepEqual(causes({ run: { where: 'ram' }, wait: null }), ['uses RAM', 'unknown wait']);
  assert.deepEqual(causes({ run: { where: 'split' }, wait: null }, 'images'), ['uses RAM']);
});

test('an unknown wait is named as the cause without a graphics card', () => {
  const [pick] = recommend(catalogue, noGpu, 'chat').ranked;
  assert.match(borderlineText(pick, 'chat'), /we do not know how long you would wait for the first word/);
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
});

test('the lighter choice is both faster and smaller, or missing', () => {
  assert.equal(lighterChoice(recommend(catalogue, m1, 'chat').ranked).model.id, 'gemma-4-e2b');
  forEveryResult((computer, task, { ranked }) => {
    const lighter = ranked.length ? lighterChoice(ranked) : null;
    if (lighter) assert.ok(lighter.need < ranked[0].need && lighter.speed.slow > ranked[0].speed.slow);
  });
  assert.equal(lighterChoice([{ need: 5, speed: { slow: 9 } }, { need: 4, speed: { slow: 8 } }]), null);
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
});

test('upgrades: which part is changed', () => {
  const changes = (computer) => upgrades(catalogue, computer, 'chat')
    .map((upgrade) => (upgrade.part === 'ram' ? upgrade.computer.ramGiB : upgrade.computer.device.id));
  assert.deepEqual(changes(rtx3060), [64, 'rtx-5060-ti']);
  assert.deepEqual(changes(noGpu), [32, 'rtx-4060']);
  assert.deepEqual(changes(m1), [32]);
  assert.deepEqual(changes(card('rx-9070', 'amd', 32, 'ddr5')), [64, 'rx-7900-xt']);
  assert.deepEqual(changes(rtx5090), []);
});

test('upgrades: the result is the assessment of the changed computer', () => {
  for (const computer of [rtx3060, noGpu, m1, tiny]) {
    for (const task in TASKS) {
      for (const upgrade of upgrades(catalogue, computer, task)) {
        const after = recommend(catalogue, upgrade.computer, task);
        assert.deepEqual(upgrade.to, countLevels(after.results));
        assert.equal(upgrade.pick, after.ranked[0]?.model ?? null);
      }
    }
  }
});

test('upgrades: every effect', () => {
  const result = (usable) => ({ run: { fit: 'yes' }, suitable: 'strong', usable });
  const outcome = (well, borderline, pick, name = 'recommended') => ({
    outcome: name,
    results: [...Array(well).fill(result('comfortable')), ...Array(borderline).fill(result('borderline'))],
    ranked: pick ? [{ model: pick }] : [],
  });
  const [a, b] = [{ name: 'A' }, { name: 'B' }];
  const effect = (before, after) => compareOutcomes(before, after).effect;
  assert.equal(effect(outcome(1, 0, a), outcome(2, 0, a)), 'more');
  assert.equal(effect(outcome(2, 0, a), outcome(1, 0, a)), 'fewer');
  assert.equal(effect(outcome(1, 0, a), outcome(1, 1, b)), 'more to try');
  assert.equal(effect(outcome(1, 0, a), outcome(1, 0, b)), 'other pick');
  assert.equal(effect(outcome(1, 0, a), outcome(1, 0, a)), 'same');
  assert.equal(effect(outcome(0, 0, null), outcome(0, 0, null, 'speed unknown')), 'unknown');
});

test('the headline counts what the results contain', () => {
  const text = (computer) => headline(recommend(catalogue, computer, 'chat'), 'your computer');
  assert.equal(text(rtx3060), '10 of 16 models should work well on your computer.');
  assert.equal(text(noGpu), 'No sure fit on your computer, but 10 models are worth a try.');
  assert.equal(text(notListed), '14 models would fit on your computer, but we cannot say how fast.');
  assert.equal(text(tiny), 'These models need more memory than your computer can spare.');
});

test('every computer and task gets complete sentences', () => {
  forEveryResult((computer, task, assessment) => {
    const sentences = [
      headline(assessment, 'your computer'),
      ...insights(catalogue, computer, task, assessment).flatMap(({ title, text }) => [`${title}.`, text]),
      ...upgrades(catalogue, computer, task).map((upgrade) => upgradeText(upgrade, task).text),
    ];
    for (const text of sentences) {
      assert.match(text, /^([A-Z0-9]|gpt-oss).*[.”]$/s);
      assert.doesNotMatch(text, /undefined|null|NaN|Infinity|\[object/);
    }
  });
});
