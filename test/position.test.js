'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { position, mmss, arrangement, seekTarget, adjacentCycle, numberInput } = require('../lib/position');
const config = { bpm: 128, beatsPerCycle: 4, cyclesPerSection: 16, sectionsPerMovement: 10, movements: 6 };

test('30-minute reference arrangement and pass boundaries', () => {
  const expected = [
    [0, 1, 1, 1, 1], [15, 1, 1, 16, 1], [16, 1, 2, 1, 1], [159, 1, 10, 16, 1],
    [160, 2, 1, 1, 1], [959, 6, 10, 16, 1], [960, 1, 1, 1, 2]
  ];
  for (const [cycle, movement, section, bar, repetition] of expected) {
    const p = position(cycle, config);
    assert.deepEqual([p.movement, p.section, p.bar, p.repetition], [movement, section, bar, repetition]);
    assert.equal(p.totalSeconds, 1800);
  }
  assert.equal(mmss(position(16, config).seconds), '00:30');
  assert.equal(mmss(position(960, config).seconds), '00:00');
  assert.equal(mmss(position(0, config).remainingSeconds), '30:00');
  assert.equal(position(10.75, config).beat, 4);
  assert.equal(position(10.75, config).seconds, 20.15625);
  assert.equal(position(-0.2, config).cycle, -1);
  assert.equal(position(-0.2, config).progress, 0);
});

test('live tempo and meter affect musical time', () => {
  const edited = { ...config, bpm: 120, beatsPerCycle: 3 };
  assert.equal(position(16, edited).seconds, 24);
  assert.equal(position(1.9, edited).beat, 3);
  assert.equal(seekTarget('elapsed', '00:24', 960, edited), 976);
});

test('inverse mapping preserves other coordinates and current pass', () => {
  const cycle = 960 + 160 + 2 * 16 + 4;
  assert.equal(seekTarget('movement', '3', cycle, config), 960 + 2 * 160 + 2 * 16 + 4);
  assert.equal(seekTarget('section', '1', cycle, config), 960 + 160 + 4);
  assert.equal(seekTarget('bar', '1', cycle, config), 960 + 160 + 2 * 16);
  assert.equal(seekTarget('elapsed', '00:30', cycle, config), 976);
  assert.equal(seekTarget('cycle', '2.5', cycle, config), 2.5);
  assert.equal(seekTarget('cycle', '0', cycle, config), 0);
});

test('navigation stays within the current movement or pass', () => {
  assert.equal(adjacentCycle(172, config, 'section', 1), 176);
  assert.equal(adjacentCycle(1121, config, 'movement', -1), 960);
  assert.throws(() => adjacentCycle(159.5, config, 'section', 1));
  assert.throws(() => adjacentCycle(160, config, 'section', -1));
  assert.throws(() => adjacentCycle(959.5, config, 'movement', 1));
  assert.throws(() => adjacentCycle(960, config, 'movement', -1));
});

test('reject invalid, malformed and overflowing edits or configs', () => {
  for (const value of ['', 'NaN', 'Infinity', NaN, Infinity, null, undefined, -1, '1e2', '2x', 1e9 + 1]) {
    assert.throws(() => seekTarget('cycle', value, 0, config));
  }
  for (const value of ['0', '7', '2.5', '']) assert.throws(() => seekTarget('movement', value, 0, config));
  for (const value of ['0:60', '-1:00', '00:1', '30:00', '999999999999999999999:00', 'x']) assert.throws(() => seekTarget('elapsed', value, 0, config));
  for (const value of [0, NaN, Infinity, 1.5, 1e6 + 1]) assert.throws(() => arrangement({ ...config, movements: value }));
  assert.throws(() => arrangement({ ...config, movements: 1e6, sectionsPerMovement: 1e6 }));
  for (const bad of [0, NaN, Infinity, -1]) {
    assert.throws(() => position(1, { ...config, bpm: bad }));
    assert.throws(() => position(1, { ...config, beatsPerCycle: bad }));
  }
  assert.throws(() => position(NaN, config));
  for (const value of ['19', '1000']) assert.throws(() => numberInput(value, 'BPM', 20, 999));
  assert.equal(numberInput('20', 'BPM', 20, 999), 20);
  assert.equal(numberInput('999', 'BPM', 20, 999), 999);
  assert.throws(() => adjacentCycle(1e9, config, 'movement', 1));
});
