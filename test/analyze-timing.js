'use strict';
// Pass a trace from timing-spec.js. Exit 1 for invalid/incomplete evidence or a
// missed timing target. --baseline records expected baseline gate failures.
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');

function distribution(values) {
  const sorted = [...values].sort((a, b) => a - b);
  assert(values.every(Number.isFinite), 'Non-finite measurement');
  if (!sorted.length) return { count: 0, min: 0, p95: 0, max: 0, mean: 0 };
  return {
    count: sorted.length,
    min: sorted[0],
    p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
    max: sorted[sorted.length - 1],
    mean: sorted.reduce((sum, value) => sum + value, 0) / sorted.length
  };
}

function analyze(trace, duration) {
  assert(trace.finished && !trace.fault, 'Incomplete or failed trace');
  assert(trace.source === 'silent' || trace.source === 'simulated', 'Unknown source');
  assert(trace.duration >= duration && duration >= 2000, 'Insufficient capture duration');
  assert(!trace.transitions, 'Use steady-state traces for this analysis');
  if (trace.source === 'silent') {
    // The fixture owns and terminates the child after the observation. GHCi
    // may print its SIGTERM on orderly test teardown. Preserve all output and
    // reject any other line, including pattern compilation errors.
    assert(/^(TIMING_PATTERN_READY)(\nsignal: 15)?$/.test(trace.output.trim()), 'GHCi reported unexpected output');
  }
  const rate = trace.rate;
  const attached = trace.attachedAt;
  const finish = attached + duration;
  assert.equal(rate, 138 / 240, 'Unexpected reference tempo');
  assert(Number.isFinite(attached), 'Missing attachment time');
  const attachmentDelayMs = attached - trace.firstReady?.mono;
  assert(attachmentDelayMs >= 5000 && attachmentDelayMs <= 7000, 'Missing five-second delayed attach');
  assert(trace.frames.length > 0 && trace.reads.length > 0 && trace.publications.length > 0, 'Empty trace');
  const lastFrame = trace.frames.at(-1);
  assert(lastFrame.mono >= finish, 'Trace ended before requested observation');
  assert(trace.frames[0].mono - attached <= 100, 'Missing initial visible frames');

  const endIndex = trace.frames.findIndex(frame => frame.mono >= finish);
  const frames = trace.frames.slice(0, endIndex + Number(trace.frames[endIndex].mono === finish));
  const reads = trace.reads.filter(read => read.mono <= finish);
  const publications = trace.publications.filter(sample => sample.mono <= finish);
  const startIndex = frames.findIndex(frame => frame.mono >= attached + 1000);
  assert(startIndex > 0, 'Missing warm-up frames');
  const steady = frames.slice(startIndex);
  // Include the intervals straddling both cutoffs without adding out-of-window
  // samples to the position error or drift distributions.
  const motion = trace.frames.slice(startIndex - 1, endIndex + 1);
  assert(steady.length >= 60 && reads.length >= duration / 500 && publications.length >= duration / 500,
    'Insufficient frames or source observations');
  for (const [index, frame] of trace.frames.slice(0, endIndex + 1).entries()) {
    if (index) assert(frame.mono > trace.frames[index - 1].mono, 'Regressed frame timestamp');
    for (const field of ['mono', 'wall', 'cycle', 'bpm', 'span', 'position', 'edge', 'separationPx', 'railWidth', 'elapsed']) {
      assert(Number.isFinite(frame[field]), 'Invalid frame ' + field);
    }
    assert(frame.visible && !frame.hidden && frame.status === 'online' && frame.railWidth > 0, 'Invisible or offline frame');
    assert(frame.span > 0 && frame.position >= 0 && frame.position <= frame.span, 'Out-of-range frame');
    assert.equal(frame.bpm, 138, 'Unexpected tempo transition');
  }
  for (const frame of steady) assert(frame.position > 0 && frame.position < frame.span, 'Unexpected steady-state clamp');
  for (const sample of [...reads, ...publications]) {
    assert(sample.status === 'online' && sample.link === false && sample.bpm === 138 && sample.beatsPerCycle === 4,
      'Unexpected source transition');
    for (const field of ['mono', 'wall', 'sequence', 'sampledAt', 'cycle']) {
      assert(Number.isFinite(sample[field]), 'Invalid source ' + field);
    }
    assert(Math.abs(sample.wall - sample.sampledAt) <= 3000, 'Invalid source timestamp');
  }
  const reference = publications.find(sample => sample.mono >= attached - 1000);
  assert(reference, 'Missing independent reference sample');
  const initialOffset = reads[0].wall - reads[0].mono;
  const sourceErrors = publications.filter(sample => sample.mono >= attached)
    .map(sample => (sample.cycle - reference.cycle) * 1000 / rate - (sample.sampledAt - reference.sampledAt));
  const sourceIntervals = publications.slice(1).map((sample, index) => sample.sampledAt - publications[index].sampledAt);
  assert(sourceErrors.length >= duration / 500, 'Insufficient source samples after attach');
  assert(sourceIntervals.every(interval => interval > 0), 'Regressed publication timestamp');
  const visualErrors = steady.map(frame => (frame.position - reference.cycle) * 1000 / rate -
    (frame.mono + initialOffset - reference.sampledAt));

  const frameIntervals = [], stationaryRuns = [], backwards = [], excessiveSteps = [];
  let stillSince = null;
  for (let index = 1; index < motion.length; index++) {
    const prior = motion[index - 1], current = motion[index];
    const dt = current.mono - prior.mono;
    const travel = (current.position - prior.position) * 1000 / rate;
    frameIntervals.push(dt);
    if (travel < -1e-6) backwards.push({ index, travel });
    if (travel - dt > 35) excessiveSteps.push({ index, travel, dt });
    if (Math.abs(travel) < 1e-6) {
      if (stillSince === null) stillSince = prior.mono;
    } else if (stillSince !== null) {
      stationaryRuns.push(prior.mono - stillSince);
      stillSince = null;
    }
  }
  if (stillSince !== null) stationaryRuns.push(motion.at(-1).mono - stillSince);
  const sequenceGaps = samples => samples.slice(1).reduce((sum, sample, index) =>
    sum + Math.max(0, sample.sequence - samples[index].sequence - 1), 0);
  const first10 = visualErrors.filter((_, index) => steady[index].mono - steady[0].mono <= 10000);
  const last10 = visualErrors.filter((_, index) => steady.at(-1).mono - steady[index].mono <= 10000);
  const result = {
    source: trace.source, target: trace.target, duration, attachmentDelayMs, sourceHashes: trace.sourceHashes,
    counts: { frames: frames.length, steadyFrames: steady.length, warmupFrames: frames.length - steady.length,
      reads: reads.length, publications: publications.length },
    sourceIntervalsMs: distribution(sourceIntervals),
    sourceSignedErrorMs: distribution(sourceErrors),
    sourceAbsErrorMs: distribution(sourceErrors.map(Math.abs)),
    skippedPublicationSequences: sequenceGaps(publications),
    skippedReadSequences: sequenceGaps(reads),
    repeatedReads: reads.slice(1).filter((read, index) => read.sequence === reads[index].sequence).length,
    readAgeMs: distribution(reads.map(read => read.wall - read.sampledAt)),
    edgeSeparationPx: distribution(frames.map(frame => Math.abs(frame.separationPx))),
    edgeTimeOffsetMs: distribution(steady.map(frame => (frame.position - frame.edge) / rate * 1000)),
    frameIntervalsMs: distribution(frameIntervals),
    stationaryRunsMs: distribution(stationaryRuns),
    backwards, excessiveSteps,
    visualSignedErrorMs: distribution(visualErrors),
    visualAbsErrorMs: distribution(visualErrors.map(Math.abs)),
    first10MeanMs: distribution(first10).mean,
    last10MeanMs: distribution(last10).mean,
    environment: trace.environment
  };
  result.frameRateHz = 1000 / result.frameIntervalsMs.mean;
  result.visualDriftMs = Math.abs(result.first10MeanMs - result.last10MeanMs);
  result.gates = {
    edge: result.edgeSeparationPx.max <= 1,
    fixedSpan: frames.every(frame => frame.span === frames[0].span),
    monotone: backwards.length === 0,
    // Observed frame rate can fall just under nominal 60 due to clock precision.
    frameRate: result.frameRateHz >= 59.5,
    frameP95: result.frameIntervalsMs.p95 <= 34,
    frameMax: result.frameIntervalsMs.max <= 100,
    stationaryMax: result.stationaryRunsMs.max <= 100,
    steps: excessiveSteps.length === 0,
    errorP95: result.visualAbsErrorMs.p95 <= 50,
    errorMax: result.visualAbsErrorMs.max <= 100,
    drift: duration >= 120000 ? result.visualDriftMs <= 20 : 'requires 120s'
  };
  return result;
}

const args = process.argv.slice(2);
const baseline = args.includes('--baseline');
const windowArg = args.find(arg => arg.startsWith('--window-ms='));
const files = args.filter(arg => arg !== '--baseline' && arg !== windowArg);
if (!files.length) {
  console.error('Usage: node test/analyze-timing.js [--baseline] [--window-ms=20000] <trace.json>...');
  process.exitCode = 1;
}
for (const file of files) {
  try {
    const trace = JSON.parse(fs.readFileSync(file, 'utf8'));
    const duration = windowArg ? Number(windowArg.split('=')[1]) : trace.duration;
    const result = analyze(trace, duration);
    const filename = path.join(path.dirname(file), windowArg ? 'metrics-' + duration + '.json' : 'metrics.json');
    fs.writeFileSync(filename, JSON.stringify(result, null, 2) + '\n');
    const failed = Object.entries(result.gates).filter(([, value]) => value === false).map(([name]) => name);
    console.log(JSON.stringify({ file, ...result, backwards: result.backwards.length,
      excessiveSteps: result.excessiveSteps.length, failed, baseline }, null, 2));
    if (failed.length && !baseline) process.exitCode = 1;
  } catch (error) {
    console.error(file + ': ' + error.message);
    process.exitCode = 1;
  }
}
