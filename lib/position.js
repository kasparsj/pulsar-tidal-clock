'use strict';

const MAX_CYCLE = 1e9;
const MIN_BPM = 20;
const MAX_BPM = 999;

function numberInput(text, label, min, max) {
  const value = typeof text === 'number' ? text :
    typeof text === 'string' && /^\d+(?:\.\d+)?$/.test(text.trim()) ? Number(text) : NaN;
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${label} must be a number from ${min} to ${max}.`);
  }
  return value;
}

function parseSeconds(value) {
  const time = /^(\d+):([0-5]\d)$/.exec(value);
  return time ? Number(time[1]) * 60 + Number(time[2]) : NaN;
}

function parseSetLength(text) {
  const value = typeof text === 'string' ? text.trim() : '';
  const seconds = parseSeconds(value);
  if (Number.isSafeInteger(seconds) && seconds > 0) {
    return { mode: 'time', length: seconds, value: mmss(seconds) };
  }
  if (/^\d+$/.test(value)) {
    const length = Number(value);
    if (length >= 1 && length <= MAX_CYCLE) return { mode: 'cycles', length, value: String(length) };
  }
  throw new Error('Enter a positive MM:SS duration or a whole number of cycles (1–1,000,000,000).');
}

function sectionPlan(input) {
  const sizes = typeof input === 'string' ? input.trim().split(/ +/, 257)
    .map(token => /^\d+$/.test(token) ? Number(token) : NaN) : [input];
  if (sizes.length > 256 || sizes.some(n => !Number.isInteger(n) || n < 1 || n > 1000000)) {
    throw new Error('Cycles per section: enter 1–256 space-separated whole numbers from 1 to 1,000,000.');
  }
  // Store only one repetition. Find the first exclusive end after the cycle.
  let period = 0;
  const ends = sizes.map(size => period += size);
  function at(cycle) {
    if (!Number.isFinite(cycle) || Math.abs(cycle) > Number.MAX_SAFE_INTEGER) throw new Error('Invalid live cycle.');
    const whole = Math.floor(Math.max(0, cycle));
    const offset = whole % period;
    let low = 0, high = sizes.length - 1;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (ends[mid] <= offset) low = mid + 1;
      else high = mid;
    }
    const size = sizes[low];
    const start = whole - offset + (ends[low] - size);
    const index = (whole - offset) / period * sizes.length + low + 1;
    return { index, start, end: start + size, bar: whole - start + 1, size };
  }
  return { value: sizes.length === 1 ? sizes[0] : sizes.join(' '), at,
    count: span => at(Math.ceil(span) - 1).index };
}

function parseCyclesPerSection(value) {
  return sectionPlan(value).value;
}

function sectionAtCycle(cycle, cyclesPerSection) {
  return sectionPlan(cyclesPerSection).at(cycle).index;
}

function validateRate({ bpm, beatsPerCycle }) {
  if (!Number.isFinite(bpm) || bpm <= 0 || !Number.isFinite(beatsPerCycle) || beatsPerCycle <= 0) {
    throw new Error('Invalid live tempo or meter.');
  }
}

// Decimal rates and fractional spans can miss an integer boundary by a few ulps.
function snapInteger(value, scale = value) {
  const nearest = Math.round(value);
  return Math.abs(value - nearest) <= Number.EPSILON * scale * 2 ? nearest : value;
}

function cyclesAt(seconds, sample) {
  validateRate(sample);
  // Multiply first: division by rounded seconds/cycle can miss an exact section boundary.
  return snapInteger(seconds * sample.bpm / (60 * sample.beatsPerCycle));
}

function seekTarget(text, sample, timeline) {
  const seconds = parseSeconds(text.trim());
  if (!Number.isSafeInteger(seconds)) throw new Error('Enter musical position as MM:SS.');
  const target = (timeline?.start ?? 0) + cyclesAt(seconds, sample);
  if (timeline?.pass && passIndex(target, timeline.span) !== timeline.pass - 1) {
    throw new Error('Time must be inside the current pass.');
  }
  return numberInput(target, 'Cycle', 0, MAX_CYCLE);
}

function railSpan(config, sample = config) {
  const span = config.mode === 'cycles' ? config.length : cyclesAt(config.length, sample);
  if (!(span > 0 && span <= MAX_CYCLE)) throw new Error('Set length must resolve to more than zero and at most 1,000,000,000 cycles.');
  return span;
}

const PREDICTION_MS = 600;
const CORRECTION_MS = 200;

function frameCycle(anchor, now) {
  if (!anchor.valid) return anchor.sample.cycle;
  const elapsed = Math.min(Math.max(0, now - anchor.receivedAt), anchor.horizon);
  const correction = anchor.correction * Math.max(0, 1 - elapsed / CORRECTION_MS);
  return anchor.sample.cycle + anchor.rate * (anchor.age + elapsed) + correction;
}

function motionAnchor(sample, receivedAt, wallAt, previous, discontinuity = false) {
  const age = Math.max(0, Math.min(PREDICTION_MS, wallAt - sample.sampledAt));
  const rate = sample.bpm / 60000 / sample.beatsPerCycle;
  const sameSession = previous && sample.session === previous.sample.session;
  const valid = Number.isFinite(age) && Number.isFinite(rate) && rate > 0 &&
    wallAt - sample.sampledAt >= -10 &&
    (!sameSession || (sample.sampledAt > previous.sample.sampledAt &&
      Math.abs((wallAt - previous.wallAt) - (receivedAt - previous.receivedAt)) <= 100));
  const anchor = { sample, receivedAt, wallAt, age, rate, valid, horizon: PREDICTION_MS - age, correction: 0 };
  if (!valid || !anchor.horizon || !sameSession || !previous.valid || discontinuity ||
      receivedAt - previous.receivedAt >= previous.horizon ||
      sample.bpm !== previous.sample.bpm || sample.beatsPerCycle !== previous.sample.beatsPerCycle) return anchor;

  const expected = previous.sample.cycle + previous.rate * (sample.sampledAt - previous.sample.sampledAt);
  if (Math.abs(sample.cycle - expected) <= previous.rate * 75) {
    // Evaluate both at receipt time, avoiding dependence on the last rendered frame.
    anchor.correction = Math.min(rate * CORRECTION_MS,
      frameCycle(previous, receivedAt) - frameCycle(anchor, receivedAt));
  }
  return anchor;
}

function railFraction(cycle, span) {
  return Math.max(0, Math.min(1, cycle / span));
}

function beatInCycle(cycle, beatsPerCycle) {
  return Math.min(Math.ceil(beatsPerCycle), Math.floor((Math.max(0, cycle) % 1) * beatsPerCycle) + 1);
}

function passIndex(cycle, span) {
  return Math.floor(snapInteger(Math.max(0, cycle) / span));
}

function timelinePosition(cycle, span, looping) {
  const absolute = Math.max(0, cycle);
  if (!looping) return { pass: null, start: 0, current: absolute };
  const index = passIndex(absolute, span);
  const start = index * span;
  const current = snapInteger(Math.max(0, absolute - start), absolute);
  return { pass: index + 1, start, current };
}

function position(cycle, sample, span, behavior = 'passes') {
  if (!Number.isFinite(cycle) || Math.abs(cycle) > Number.MAX_SAFE_INTEGER) throw new Error('Invalid live cycle.');
  if (!(span > 0 && span <= MAX_CYCLE)) throw new Error('Invalid cycle target.');
  if (behavior !== 'passes' && behavior !== 'overtime') throw new Error('Select Passes or Overtime.');
  const { pass, start, current } = timelinePosition(cycle, span, behavior === 'passes');
  validateRate(sample);
  const unit = 60 * sample.beatsPerCycle / sample.bpm;
  const seconds = current * unit;
  const totalSeconds = span * unit;
  const remainingSeconds = Math.max(0, span - current) * unit;
  const overtimeSeconds = Math.max(0, current - span) * unit;
  if (![seconds, totalSeconds, remainingSeconds, overtimeSeconds].every(Number.isFinite)) {
    throw new Error('Invalid set duration.');
  }
  return {
    pass,
    start,
    span,
    current,
    seconds,
    totalSeconds,
    remainingSeconds,
    overtimeSeconds,
    progress: railFraction(current, span)
  };
}

function mmss(seconds) {
  const n = Math.max(0, Math.floor(seconds + 1e-7));
  return String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');
}

module.exports = { MAX_CYCLE, MIN_BPM, MAX_BPM, numberInput, parseSetLength, parseCyclesPerSection, sectionPlan, sectionAtCycle, railSpan, seekTarget, railFraction, motionAnchor, frameCycle, beatInCycle, passIndex, timelinePosition, position, mmss };
