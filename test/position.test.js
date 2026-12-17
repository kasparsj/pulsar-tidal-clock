'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { position, mmss, parseSetLength, parseCyclesPerSection, sectionAtCycle, railSpan, railFraction, motionAnchor, frameCycle, beatInCycle, numberInput, MAX_CYCLE, MIN_BPM, MAX_BPM } = require('../lib/position');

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

test('timed rail starts with a full projected duration of headroom after attachment', () => {
  const timed = config('05:00');
  for (const [cycle, span] of [[-0.5, 160], [0, 160], [159.99, 319.99], [160, 320], [160.13, 320.13], [172.5, 332.5]]) {
    assert.equal(railSpan(cycle, timed), span);
  }
  const span = railSpan(0, timed);
  assert.equal(railFraction(160, span), 1);
  assert.equal(railFraction(160.13, span), 1);
  assert.equal(railFraction(-0.2, span), 0);
  assert.equal(railFraction(80, span), 0.5);
  assert.equal(railSpan(MAX_CYCLE, timed), MAX_CYCLE);
  assert.equal(railSpan(180, config('10')), 10);
  assert.equal(railSpan(1, config('1000000000')), MAX_CYCLE);
  assert.equal(railSpan(0, config('00:01', 120, 4)), 0.5);
  assert.throws(() => railSpan(0, config('05:00', Infinity)));
});

const wallStart = 1700000000000;
const rate = 138 / 60000 / 4;
const sampleAt = (at, patch = {}) => ({
  session: 'fixture', sampledAt: wallStart + at, cycle: 11.5 + at * rate,
  bpm: 138, beatsPerCycle: 4, ...patch
});
const anchorAt = (sample, receivedAt, previous, discontinuity = false, wallAt = wallStart + receivedAt) =>
  motionAnchor(sample, receivedAt, wallAt, previous, discontinuity);

test('ideal projection stays aligned for ten minutes across independently phased publication, polling and frames', () => {
  for (const hz of [30, 60, 120]) {
    const interval = 1000 / hz;
    let anchor, previousPosition = -Infinity, publishedAt = 0, sampledAt = 0, nextPoll = 48;
    let polls = 0, duplicates = 0;
    for (let frame = 48; frame <= 600000; frame += interval) {
      // Process polls that happened prior to the frame, independent of frame time.
      while (nextPoll <= frame) {
        while (publishedAt <= nextPoll) {
          sampledAt = publishedAt;
          publishedAt += 250 + (polls % 6);
        }
        if (!anchor || anchor.sample.sampledAt !== wallStart + sampledAt) {
          anchor = anchorAt(sampleAt(sampledAt), nextPoll, anchor);
        } else duplicates++;
        polls++;
        nextPoll += 250;
      }
      const cycle = frameCycle(anchor, frame);
      assert.ok(Math.abs(cycle - sampleAt(frame).cycle) / rate <= 1, `at ${frame} ms, ${hz} Hz`);
      assert.ok(cycle >= previousPosition);
      previousPosition = cycle;
    }
    assert.ok(duplicates > 0);
  }
});

test('noise correction uses the previous trajectory at receipt, stays monotone and converges', () => {
  let anchor = anchorAt(sampleAt(0), 40);
  let previousPosition = frameCycle(anchor, 40);
  for (let at = 250; at <= 2000; at += 250) {
    const received = at + 48;
    const before = frameCycle(anchor, received);
    const correctionMs = at % 500 === 0 ? 10 : -10;
    const sample = sampleAt(at, { cycle: sampleAt(at).cycle + correctionMs * rate });
    anchor = anchorAt(sample, received, anchor);
    assert.ok(Math.abs(frameCycle(anchor, received) - before) / rate < 1e-8);
    for (let frame = received; frame < received + 200; frame += 5) {
      const cycle = frameCycle(anchor, frame);
      assert.ok(cycle >= previousPosition);
      previousPosition = cycle;
    }
    const settled = frameCycle(anchor, received + 200);
    assert.ok(Math.abs(settled - (sample.cycle + (received + 200 - at) * rate)) / rate < 1e-8);
  }
});

test('freezes at a 600 ms source age and reanchors after expiry or discontinuities', () => {
  const initial = anchorAt(sampleAt(0), 100);
  const frozen = sampleAt(600).cycle;
  assert.equal(frameCycle(initial, 600), frozen);
  assert.equal(frameCycle(initial, 3000), frozen);
  const expired = anchorAt(sampleAt(650), 700, initial);
  assert.equal(expired.correction, 0);
  assert.equal(frameCycle(expired, 700), sampleAt(700).cycle);
  const old = anchorAt(sampleAt(0), 800);
  assert.equal(frameCycle(old, 800), frozen);
  assert.equal(frameCycle(old, 5000), frozen);
  for (const [patch, jump] of [
    [{ cycle: 80 }, false], [{ cycle: 0 }, false], [{ bpm: 120 }, false],
    [{ beatsPerCycle: 3 }, false], [{ session: 'new' }, false], [{}, true]
  ]) {
    const sample = sampleAt(250, patch);
    const anchor = anchorAt(sample, 280, initial, jump);
    assert.equal(anchor.correction, 0);
    assert.ok(Math.abs(frameCycle(anchor, 280) - (sample.cycle + anchor.rate * 30)) < 1e-10);
  }
});

test('anomalous timestamp or wall clock changes drop prediction until consistent timing returns', () => {
  const initial = anchorAt(sampleAt(0), 30);
  for (const [bad, wallAt] of [
    [sampleAt(250, { sampledAt: wallStart + 500 }), wallStart + 280],
    [sampleAt(250, { sampledAt: wallStart }), wallStart + 280],
    [sampleAt(250), wallStart + 400]
  ]) {
    const invalid = anchorAt(bad, 280, initial, false, wallAt);
    assert.equal(invalid.valid, false);
    assert.equal(frameCycle(invalid, 280), bad.cycle);
    assert.equal(frameCycle(invalid, 1000), bad.cycle);
    const coherent = anchorAt(sampleAt(1200), 1280, invalid, false, wallAt + 1000);
    assert.equal(coherent.valid, true);
    assert.equal(coherent.correction, 0);
  }
});
