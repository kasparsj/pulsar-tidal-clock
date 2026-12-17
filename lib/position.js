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

// Timed projections place the current musical cycle at the actual elapsed playhead.
// Fixed-cycle sets always span absolute cycle zero through the target.
function sectionGrid(cycle, config, progress, cyclesPerSection) {
  const timed = config.mode === 'time';
  const cycleSpan = timed ? config.length * (config.bpm / 60 / config.beatsPerCycle) : config.length;
  const startCycle = timed ? cycle - progress * cycleSpan : 0;
  const endCycle = startCycle + cycleSpan;
  if (!(cycleSpan > 0) || ![startCycle, endCycle, cycleSpan].every(Number.isFinite)) return null;
  return { startCycle, endCycle, cycleSpan, cyclesPerSection: parseCyclesPerSection(cyclesPerSection) };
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

module.exports = { MAX_CYCLE, MIN_BPM, MAX_BPM, numberInput, parseSetLength, parseCyclesPerSection, sectionAtCycle, sectionGrid, beatInCycle, position, mmss };
