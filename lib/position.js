'use strict';

function position(cycle, config) {
  const { bpm, beatsPerCycle, cyclesPerSection, sectionsPerMovement, movements } = config;
  const movementLength = cyclesPerSection * sectionsPerMovement;
  const total = movementLength * movements;
  const nonnegative = Math.max(0, cycle);
  const wrapped = nonnegative % total;
  const count = Math.floor(wrapped);
  const secondsPerCycle = 60 * beatsPerCycle / bpm;
  return {
    cycle: Math.floor(cycle),
    beat: Math.min(Math.ceil(beatsPerCycle), Math.floor((nonnegative % 1) * beatsPerCycle) + 1),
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

function parseClock(text) {
  // A complete newline-terminated number only. Ignore partially written files.
  if (!/^-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?\n$/.test(text)) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

module.exports = { position, mmss, parseClock };
