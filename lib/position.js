'use strict';

const MAX_CYCLE = 1e9;
const MIN_BPM = 20;
const MAX_BPM = 999;
const MAX_ARRANGEMENT_FIELD = 1e6;

function numberInput(text, label, min, max, integer = false) {
  const value = typeof text === 'number' ? text :
    typeof text === 'string' && /^\d+(?:\.\d+)?$/.test(text.trim()) ? Number(text) : NaN;
  if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
    throw new Error(`${label} must be ${integer ? 'a whole number' : 'a number'} from ${min} to ${max}.`);
  }
  return value;
}

function arrangement(settings) {
  const cyclesPerSection = numberInput(settings.cyclesPerSection, 'Cycles per section', 1, MAX_ARRANGEMENT_FIELD, true);
  const sectionsPerMovement = numberInput(settings.sectionsPerMovement, 'Sections per movement', 1, MAX_ARRANGEMENT_FIELD, true);
  const movements = numberInput(settings.movements, 'Movements', 1, MAX_ARRANGEMENT_FIELD, true);
  const movementLength = cyclesPerSection * sectionsPerMovement;
  const total = movementLength * movements;
  if (!Number.isSafeInteger(total) || total > MAX_CYCLE) throw new Error('Arrangement must contain at most 1,000,000,000 cycles.');
  return { cyclesPerSection, sectionsPerMovement, movements, movementLength, total };
}

function beatInCycle(cycle, beatsPerCycle) {
  return Math.min(Math.ceil(beatsPerCycle), Math.floor((Math.max(0, cycle) % 1) * beatsPerCycle) + 1);
}

function position(cycle, config) {
  if (!Number.isFinite(cycle) || Math.abs(cycle) > Number.MAX_SAFE_INTEGER) throw new Error('Invalid live cycle.');
  const { cyclesPerSection, sectionsPerMovement, movementLength, total } = arrangement(config);
  const { bpm, beatsPerCycle } = config;
  if (!Number.isFinite(bpm) || bpm <= 0 || !Number.isFinite(beatsPerCycle) || beatsPerCycle <= 0) {
    throw new Error('Invalid live tempo or meter.');
  }
  const nonnegative = Math.max(0, cycle);
  const wrapped = nonnegative % total;
  const count = Math.floor(wrapped);
  const secondsPerCycle = 60 * beatsPerCycle / bpm;
  if (!Number.isFinite(total * secondsPerCycle)) throw new Error('Invalid musical duration.');
  return {
    cycle: Math.floor(cycle),
    beat: beatInCycle(cycle, beatsPerCycle),
    movement: Math.floor(count / movementLength) + 1,
    section: Math.floor((count % movementLength) / cyclesPerSection) + 1,
    bar: count % cyclesPerSection + 1,
    repetition: Math.floor(nonnegative / total) + 1,
    seconds: wrapped * secondsPerCycle,
    totalSeconds: total * secondsPerCycle,
    progress: wrapped / total,
    remainingSeconds: (total - wrapped) * secondsPerCycle
  };
}

function mmss(seconds) {
  const n = Math.max(0, Math.floor(seconds + 1e-7));
  return String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');
}

function seekTarget(key, text, cycle, config) {
  if (key === 'cycle') return numberInput(text, 'Cycle', 0, MAX_CYCLE);
  const { cyclesPerSection, sectionsPerMovement, movements, total } = arrangement(config);
  const current = position(cycle, config);
  const passStart = (current.repetition - 1) * total;
  if (key === 'elapsed') {
    const match = /^(\d+):([0-5]\d)$/.exec(String(text).trim());
    if (!match) throw new Error('Enter musical time as MM:SS.');
    const seconds = Number(match[1]) * 60 + Number(match[2]);
    if (!Number.isFinite(seconds) || seconds >= current.totalSeconds) throw new Error('Time must be inside the current set pass.');
    return numberInput(passStart + seconds * config.bpm / (60 * config.beatsPerCycle), 'Cycle', 0, MAX_CYCLE);
  }
  const limits = { movement: movements, section: sectionsPerMovement, bar: cyclesPerSection };
  if (!Object.prototype.hasOwnProperty.call(limits, key)) throw new Error('Unknown position field.');
  current[key] = numberInput(text, key[0].toUpperCase() + key.slice(1), 1, limits[key], true);
  const target = passStart + ((current.movement - 1) * sectionsPerMovement + current.section - 1) * cyclesPerSection + current.bar - 1;
  return numberInput(target, 'Cycle', 0, MAX_CYCLE);
}

function adjacentCycle(cycle, config, unit, direction) {
  if (!Number.isFinite(cycle) || ![-1, 1].includes(direction)) throw new Error('Invalid navigation.');
  const { cyclesPerSection, movementLength } = arrangement(config);
  if (unit !== 'section' && unit !== 'movement') throw new Error('Unknown navigation unit.');
  const length = unit === 'section' ? cyclesPerSection : movementLength;
  const limit = unit === 'section' ? config.sectionsPerMovement : config.movements;
  const index = Math.floor(Math.max(0, cycle) / length);
  const adjacent = index % limit + direction;
  if (adjacent < 0 || adjacent >= limit) throw new Error('No adjacent ' + unit + ' in this range.');
  const target = (index + direction) * length;
  return numberInput(target, 'Cycle', 0, MAX_CYCLE);
}

module.exports = { MAX_CYCLE, MIN_BPM, MAX_BPM, MAX_ARRANGEMENT_FIELD, numberInput, arrangement, beatInCycle, position, mmss, seekTarget, adjacentCycle };
