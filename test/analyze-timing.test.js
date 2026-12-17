'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

function traceFixture() {
  const rate = 138 / 240;
  const attachedAt = 5000;
  const duration = 3000;
  const wallOffset = 1700000000000;
  const makeFrame = mono => ({
    mono, wall: wallOffset + mono, cycle: mono * rate / 1000, bpm: 138,
    span: 172.5, position: mono * rate / 1000, edge: mono * rate / 1000,
    separationPx: 0, railWidth: 564, elapsed: (mono - attachedAt) / 1000,
    visible: true, hidden: false, status: 'online'
  });
  const makeSample = mono => ({
    mono, wall: wallOffset + mono, sampledAt: wallOffset + mono,
    sequence: mono / 250, cycle: mono * rate / 1000,
    bpm: 138, beatsPerCycle: 4, link: false, status: 'online'
  });
  const frames = [];
  for (let mono = attachedAt + 5; mono <= attachedAt + duration + 5; mono += 10) frames.push(makeFrame(mono));
  const publications = [];
  for (let mono = 0; mono <= attachedAt + duration; mono += 250) publications.push(makeSample(mono));
  return {
    finished: true, source: 'simulated', target: '05:00', duration, rate,
    attachedAt, firstReady: { mono: 0 }, frames, publications,
    reads: publications.filter(sample => sample.mono >= attachedAt)
  };
}

function runAnalyzer(t, trace, args = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clock-analyzer-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'trace.json');
  fs.writeFileSync(file, JSON.stringify(trace));
  const result = spawnSync(process.execPath, [path.join(__dirname, 'analyze-timing.js'), ...args, file], { encoding: 'utf8' });
  assert.ifError(result.error);
  return { status: result.status, report: JSON.parse(result.stdout) };
}

test('complete continuous trace passes timing gates and includes both boundary intervals', t => {
  const trace = traceFixture();
  const result = runAnalyzer(t, trace);
  assert.equal(result.status, 0);
  assert.equal(result.report.gates.frameMax, true);
  assert.equal(result.report.frameIntervalsMs.count, 201);
  assert.equal(result.report.visualAbsErrorMs.count, 200);
});

test('missing terminal frames fail the interval gate even when a closing frame is present', t => {
  const trace = traceFixture();
  const end = trace.attachedAt + trace.duration;
  trace.frames = trace.frames.filter(frame => frame.mono <= end - 195 || frame.mono > end);
  const result = runAnalyzer(t, trace);
  assert.equal(result.status, 1);
  assert.equal(result.report.gates.frameMax, false);
  assert.equal(result.report.frameIntervalsMs.max, 200);
});

test('missing warm-up crossing frames fail the interval gate', t => {
  const trace = traceFixture();
  const warmup = trace.attachedAt + 1000;
  trace.frames = trace.frames.filter(frame => frame.mono <= warmup - 95 || frame.mono >= warmup + 105);
  const result = runAnalyzer(t, trace);
  assert.equal(result.status, 1);
  assert.equal(result.report.gates.frameMax, false);
  assert.equal(result.report.frameIntervalsMs.max, 200);
});

test('short window uses the first frame after its end to detect a terminal gap', t => {
  const trace = traceFixture();
  const end = trace.attachedAt + 2000;
  trace.frames = trace.frames.filter(frame => frame.mono <= end - 195 || frame.mono > end);
  const result = runAnalyzer(t, trace, ['--window-ms=2000']);
  assert.equal(result.status, 1);
  assert.equal(result.report.gates.frameMax, false);
  assert.equal(result.report.frameIntervalsMs.max, 200);
});
