'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { position, mmss, parseSetLength, parseCyclesPerSection, sectionAtCycle, railSpan, beatInCycle, numberInput, MAX_CYCLE, MIN_BPM, MAX_BPM } = require('../lib/position');

const config = (length, bpm = 128, beatsPerCycle = 4) => ({
  ...parseSetLength(length), bpm, beatsPerCycle
});

test('set length parses positive times and whole cycle counts, normalizing the input', () => {
  assert.deepEqual(parseSetLength(' 5:00 '), { mode: 'time', length: 300, value: '05:00' });
  assert.deepEqual(parseSetLength('00:01'), { mode: 'time', length: 1, value: '00:01' });
  assert.deepEqual(parseSetLength('060:59'), { mode: 'time', length: 3659, value: '60:59' });
  assert.deepEqual(parseSetLength('00200'), { mode: 'cycles', length: 200, value: '200' });
  assert.deepEqual(parseSetLength('1000000000'), { mode: 'cycles', length: MAX_CYCLE, value: '1000000000' });
  for (const bad of ['', '00:00', '0', '00:60', '-1:00', '2:1', '02:02:02', '999999999999999999:00', '1e2', '1.0', '2.5', '-2', '1000000001', '20 cycles', 20, null, NaN, Infinity]) {
    assert.throws(() => parseSetLength(bad));
  }
});

test('timed mode tracks elapsed real time independently of cycle, tempo and meter', () => {
  const expected = { current: 75.5, seconds: 75.5, totalSeconds: 300,
    remainingSeconds: 224.5, overtimeSeconds: 0, progress: 75.5 / 300 };
  assert.deepEqual(position(0, config('05:00'), 75.5), expected);
  assert.deepEqual(position(700, config('05:00', 60, 3), 75.5), expected);
  assert.deepEqual(position(-0.2, config('05:00'), 75.5), expected);
  assert.equal(position(200, config('05:00'), 0).progress, 0);
});

test('cycle mode uses absolute fractional cycle and current tempo for time estimates', () => {
  const p = position(50.5, config('200'), 90);
  assert.equal(p.current, 50.5);
  assert.equal(p.progress, 50.5 / 200);
  assert.equal(p.totalSeconds, 375);
  assert.equal(p.seconds, 50.5 * 1.875);
  assert.equal(p.remainingSeconds, 149.5 * 1.875);
  const tempo = position(50.5, config('200', 120, 3), 900);
  assert.equal(tempo.progress, p.progress);
  assert.equal(tempo.totalSeconds, 300);
  assert.equal(tempo.seconds, 75.75);
  assert.equal(tempo.remainingSeconds, 224.25);
  assert.equal(position(-0.2, config('200'), 90).progress, 0);
});

test('both modes saturate at the target, continue into overtime and allow moving back', () => {
  for (const [setting, at] of [['05:00', 300], ['200', 200]]) {
    const c = config(setting);
    const before = position(at - 0.1, c, at - 0.1);
    assert.ok(before.progress < 1);
    assert.ok(before.remainingSeconds > 0);
    const exact = position(at, c, at);
    assert.equal(exact.progress, 1);
    assert.equal(exact.remainingSeconds, 0);
    assert.equal(exact.overtimeSeconds, 0);
    const after = position(at * 2, c, at * 2);
    assert.equal(after.progress, 1);
    assert.equal(after.remainingSeconds, 0);
    assert.equal(after.overtimeSeconds, exact.totalSeconds);
    assert.equal(after.seconds, exact.totalSeconds * 2);
  }
  assert.equal(position(10, config('200'), 900).progress, 0.05);
});

test('format beats and elapsed minutes across cycle and hour boundaries', () => {
  assert.equal(beatInCycle(-0.2, 4), 1);
  assert.equal(beatInCycle(10.75, 4), 4);
  assert.equal(beatInCycle(1.9, 3), 3);
  assert.equal(beatInCycle(1.99, 3.5), 4);
  assert.equal(mmss(0), '00:00');
  assert.equal(mmss(30.9), '00:30');
  assert.equal(mmss(3600), '60:00');
});

test('reject invalid, malformed and overflowing position or tempo edits and samples', () => {
  for (const bad of ['', 'NaN', 'Infinity', NaN, Infinity, null, undefined, -1, '1e2', '2x', MAX_CYCLE + 1]) {
    assert.throws(() => numberInput(bad, 'Cycle', 0, MAX_CYCLE));
  }
  assert.equal(numberInput('2.5', 'Cycle', 0, MAX_CYCLE), 2.5);
  assert.equal(numberInput('0', 'Cycle', 0, MAX_CYCLE), 0);
  assert.equal(numberInput(MAX_CYCLE, 'Cycle', 0, MAX_CYCLE), MAX_CYCLE);
  for (const bad of [0, NaN, Infinity, -1]) {
    assert.throws(() => position(1, config('200', bad), 0));
    assert.throws(() => position(1, config('200', 128, bad), 0));
  }
  assert.throws(() => position(NaN, config('200'), 0));
  assert.throws(() => position(1, config('200'), -1));
  assert.throws(() => position(1, config('05:00'), Infinity));
  for (const bad of ['19', '1000']) assert.throws(() => numberInput(bad, 'BPM', MIN_BPM, MAX_BPM));
  assert.equal(numberInput('20', 'BPM', MIN_BPM, MAX_BPM), MIN_BPM);
  assert.equal(numberInput('999', 'BPM', MIN_BPM, MAX_BPM), MAX_BPM);
});

test('absolute sections start at one, change on cycle boundaries and never wrap', () => {
  assert.equal(parseCyclesPerSection(' 8 '), 8);
  assert.equal(parseCyclesPerSection(1), 1);
  assert.equal(parseCyclesPerSection(1000000), 1000000);
  for (const bad of [0, -1, 1.5, '8.0', '1e2', '8x', '', Infinity, NaN, 1000001, null]) {
    assert.throws(() => parseCyclesPerSection(bad));
  }
  for (const [cycle, section] of [[-0.1, 1], [0, 1], [7.999, 1], [8, 2], [15.999, 2], [16, 3], [48, 7], [500, 63]]) {
    assert.equal(sectionAtCycle(cycle, 8), section);
  }
  assert.equal(sectionAtCycle(500, 10), 51);
  assert.throws(() => sectionAtCycle(NaN, 8));
});

test('timed rail extends for late attachment and stays stable on backward seeks', () => {
  const timed = config('05:00', 120, 4);
  assert.equal(railSpan(80, timed), 150);
  assert.equal(railSpan(80, config('05:00', 240, 4)), 300);
  assert.equal(railSpan(-0.5, timed), 150);
  const extended = railSpan(180, timed);
  assert.ok(extended >= 180);
  assert.equal(railSpan(20, timed, extended), extended);
  assert.equal(railSpan(MAX_CYCLE, timed), MAX_CYCLE);
  assert.equal(railSpan(180, config('10')), 10);
  assert.equal(railSpan(1, config('1000000000')), MAX_CYCLE);
});
