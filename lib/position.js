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

function parseSetLength(text) {
  const value = typeof text === 'string' ? text.trim() : '';
  const time = /^(\d+):([0-5]\d)$/.exec(value);
  if (time) {
    const length = Number(time[1]) * 60 + Number(time[2]);
    if (Number.isSafeInteger(length) && length > 0) {
      return { mode: 'time', length, value: mmss(length) };
    }
  } else if (/^\d+$/.test(value)) {
    const length = Number(value);
    if (length >= 1 && length <= MAX_CYCLE) return { mode: 'cycles', length, value: String(length) };
  }
  throw new Error('Enter a positive MM:SS duration or a whole number of cycles (1–1,000,000,000).');
}

function parseCyclesPerSection(value) {
  const cycles = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : value;
  if (!Number.isInteger(cycles) || cycles < 1 || cycles > 1000000) {
    throw new Error('Cycles per section must be a whole number from 1 to 1,000,000.');
  }
  return cycles;
}

function sectionAtCycle(cycle, cyclesPerSection) {
  if (!Number.isFinite(cycle) || Math.abs(cycle) > Number.MAX_SAFE_INTEGER) throw new Error('Invalid live cycle.');
  return Math.floor(Math.max(0, cycle) / parseCyclesPerSection(cyclesPerSection)) + 1;
}

// A timed rail is established once per attachment, Reset or set-length change.
function railSpan(cycle, config) {
  if (config.mode === 'cycles') return config.length;
  const projected = config.length * (config.bpm / 60 / config.beatsPerCycle);
  if (!Number.isFinite(projected) || projected <= 0) throw new Error('Invalid timed rail range.');
  return Math.min(MAX_CYCLE, Math.max(0, cycle) + projected);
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

function position(cycle, config, elapsedSeconds) {
  if (!Number.isFinite(cycle) || Math.abs(cycle) > Number.MAX_SAFE_INTEGER) throw new Error('Invalid live cycle.');
  const { mode, length, bpm, beatsPerCycle } = config;
  if (!Number.isFinite(bpm) || bpm <= 0 || !Number.isFinite(beatsPerCycle) || beatsPerCycle <= 0) {
    throw new Error('Invalid live tempo or meter.');
  }
  if (!Number.isFinite(elapsedSeconds) || elapsedSeconds < 0) throw new Error('Invalid elapsed time.');
  const current = mode === 'time' ? elapsedSeconds : Math.max(0, cycle);
  const secondsPerUnit = mode === 'time' ? 1 : 60 * beatsPerCycle / bpm;
  const seconds = current * secondsPerUnit;
  const totalSeconds = length * secondsPerUnit;
  const remainingSeconds = Math.max(0, length - current) * secondsPerUnit;
  const overtimeSeconds = Math.max(0, current - length) * secondsPerUnit;
  if (![seconds, totalSeconds, remainingSeconds, overtimeSeconds].every(Number.isFinite)) {
    throw new Error('Invalid set duration.');
  }
  return {
    current,
    seconds,
    totalSeconds,
    remainingSeconds,
    overtimeSeconds,
    progress: Math.min(1, current / length)
  };
}

function mmss(seconds) {
  const n = Math.max(0, Math.floor(seconds + 1e-7));
  return String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');
}

module.exports = { MAX_CYCLE, MIN_BPM, MAX_BPM, numberInput, parseSetLength, parseCyclesPerSection, sectionAtCycle, railSpan, railFraction, motionAnchor, frameCycle, beatInCycle, position, mmss };
