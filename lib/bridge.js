'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { MAX_CYCLE, MIN_BPM, MAX_BPM, passIndex } = require('./position');

const TOKEN = /^[0-9a-f]{32}$/;
const REGISTRATION = /^p-([1-9]\d*)-([0-9a-f]{32})$/;
const NUMBER = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const ACKS = new Set(['none', 'accepted', 'applied', 'rejected', 'uncertain']);
const MAX_AGE = 3000;

function validatePrivate(stat, directory) {
  const owned = typeof process.getuid !== 'function' || stat.uid === process.getuid();
  if (!owned || (stat.mode & 0o077) !== 0 || !(directory ? stat.isDirectory() : stat.isFile())) {
    throw new Error('Invalid private Tidal Clock IPC entry');
  }
  return stat;
}

function privateEntry(file, directory) {
  return validatePrivate(fs.lstatSync(file), directory);
}

function readPrivateText(file, checkAge = true) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = validatePrivate(fs.fstatSync(fd), false);
    if (stat.size > 4096) throw new Error('Clock IPC file is too large');
    if (checkAge && Math.abs(Date.now() - stat.mtimeMs) > MAX_AGE) throw new Error('Stale clock heartbeat. Check the Tidal console and restart Clock.');
    const body = Buffer.alloc(4097);
    const size = fs.readSync(fd, body, 0, body.length, null);
    if (size > 4096) throw new Error('Clock state too large');
    return body.toString('utf8', 0, size);
  } finally { fs.closeSync(fd); }
}

function processExists(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0x7fffffff) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
  }
}

function parseState(text, session, now = Date.now()) {
  const fields = text.split('\n');
  if (fields.pop() !== '' || fields.length !== 18 || fields[0] !== '5') {
    throw new Error('Incomplete clock state');
  }
  const [, owner, seq, millis, cycle, bpm, meter, link, status,
    id, ackStatus, message, lengthRevision, lengthValue, sectionRevision, sectionValue,
    publisher, rawLinkRevision] = fields;
  const linkRevision = Number(rawLinkRevision);
  if (!/^\d+$/.test(rawLinkRevision) || !Number.isSafeInteger(linkRevision)) throw new Error('Invalid Link revision');
  const edits = {};
  if (publisher !== '-') {
    const proof = REGISTRATION.exec(publisher);
    if (!proof || proof[1] !== REGISTRATION.exec(session)?.[1]) throw new Error('Invalid stream witness');
    edits.publisher = publisher;
  }
  for (const [key, rawRevision, value] of [
    ['lengthEdit', lengthRevision, lengthValue], ['sectionEdit', sectionRevision, sectionValue]
  ]) {
    const revision = Number(rawRevision);
    if (!/^\d+$/.test(rawRevision) || !Number.isSafeInteger(revision) || (revision === 0) !== (value === '')) {
      throw new Error('Malformed clock edit');
    }
    if (revision) edits[key] = { revision, value };
  }
  if (owner !== session || !/^\d+$/.test(seq) || !/^\d+$/.test(millis) ||
      ![cycle, bpm, meter].every(value => NUMBER.test(value)) || !['0', '1', '?'].includes(link) ||
      !['online', 'conflict'].includes(status) || !ACKS.has(ackStatus) ||
      !(ackStatus === 'none' ? id === '-' : TOKEN.test(id))) throw new Error('Malformed clock state');
  const [c, b, m, sequence, sampledAt] = [cycle, bpm, meter, seq, millis].map(Number);
  if (![c,b,m].every(Number.isFinite) || b <= 0 || m <= 0 ||
      !Number.isSafeInteger(sequence) || !Number.isSafeInteger(sampledAt) ||
      Math.abs(now - sampledAt) > MAX_AGE) throw new Error('Stale or invalid clock state');
  return { status, session, cycle: c, bpm: b, beatsPerCycle: m, link: link === '?' ? null : link === '1', linkRevision, sequence, sampledAt,
    ...edits,
    ...(status === 'conflict' ? { message: 'Tidal Clock ownership is ambiguous. Stop the other clock/session.' } : {}),
    ack: { id: id === '-' ? '' : id, status: ackStatus, message } };
}

function commandValue(action, value) {
  if (['reset', 'hush', 'link-enable', 'link-disable', 'link-toggle'].includes(action)) {
    if (value !== undefined) throw new Error('Unexpected command value');
    return 0;
  }
  if (!Number.isFinite(value) || (action === 'bpm' && (value < MIN_BPM || value > MAX_BPM)) ||
      (action === 'seek' && (value < 0 || value > MAX_CYCLE)) || !['bpm', 'seek'].includes(action)) {
    throw new Error('Invalid clock command or value');
  }
  return value;
}

class Bridge {
  constructor(root = process.env.TIDAL_PULSAR_CLOCK_DIR || path.join(os.homedir(), '.tidal-pulsar-clock-ipc'), expectedToken = null) {
    if (expectedToken !== null && !TOKEN.test(expectedToken)) throw new Error('Invalid launch token');
    this.root = root;
    this.expectedToken = expectedToken;
  }

  activeSessions() {
    privateEntry(this.root, true);
    const names = fs.readdirSync(this.root);
    if (names.length > 512) throw new Error('Too many clock registrations');
    return names.filter(name => {
      const match = REGISTRATION.exec(name);
      return match && processExists(Number(match[1]));
    });
  }

  read() {
    try {
      const active = this.activeSessions();
      if (active.length > 1) return { status: 'conflict', message: 'Multiple Tidal Clock registrations are active' };
      if (active.length !== 1) return { status: 'offline', message: 'No active Tidal Clock registration' };
      const session = active[0];
      if (this.expectedToken && !session.endsWith('-' + this.expectedToken)) return { status: 'conflict', message: 'A different Tidal Clock registration is active' };
      const dir = path.join(this.root, session);
      privateEntry(dir, true);
      const failed = path.join(dir, 'failed');
      if (fs.existsSync(failed)) return { status: 'offline', message: readPrivateText(failed, false).trim() + '. Check the Tidal console and restart Clock.' };
      const blocked = path.join(dir, 'blocked');
      if (fs.existsSync(blocked)) return { status: 'conflict', message: readPrivateText(blocked, false).trim() };
      if (fs.existsSync(path.join(dir, 'stop'))) return { status: 'conflict', message: 'Tidal Clock is stopping' };
      const state = path.join(dir, 'state');
      return parseState(readPrivateText(state), session);
    } catch (error) {
      return { status: 'offline', message: error.code === 'ENOENT' ? 'Waiting for Tidal Clock heartbeat' : error.message };
    }
  }

  send(snapshot, action, value, { requireSameRate = false, passSpan, publisher } = {}) {
    const n = commandValue(action, value);
    const current = this.read();
    if (!snapshot || snapshot.status !== 'online' || current.status !== 'online' ||
        current.session !== snapshot.session || current.sequence < snapshot.sequence || current.sequence - snapshot.sequence > 12) {
      throw new Error('Tidal Clock session changed or is unavailable' + (current.message ? ': ' + current.message : ''));
    }
    if (current.ack.status === 'accepted') throw new Error('A Tidal Clock command is already pending');
    if ((publisher !== undefined && (publisher !== (snapshot.publisher ?? null) ||
          publisher !== (current.publisher ?? null))) ||
        (action !== 'hush' && (current.link !== snapshot.link || current.linkRevision !== snapshot.linkRevision ||
          !Number.isSafeInteger(current.linkRevision) || typeof current.link !== 'boolean')) ||
        (passSpan && passIndex(current.cycle, passSpan) !== passIndex(snapshot.cycle, passSpan)) ||
        (requireSameRate && (current.bpm !== snapshot.bpm || current.beatsPerCycle !== snapshot.beatsPerCycle))) {
      throw new Error('Live edit context changed. Review the target and apply again.');
    }
    if (action === 'link-toggle') action = current.link ? 'link-disable' : 'link-enable';
    const id = crypto.randomBytes(16).toString('hex');
    const deadline = Date.now() + 2000;
    const dir = path.join(this.root, current.session);
    privateEntry(dir, true);
    const temporary = path.join(dir, '.request-' + id);
    let created = false;
    try {
      const body = `${current.session} ${id} ${current.sequence} ${deadline} ${action} ${n}`;
      const basisLink = current.link === null ? '?' : current.link ? '1' : '0';
      const request = `3 ${body} ${basisLink} ${current.linkRevision} ${publisher || '-'}`;
      fs.writeFileSync(temporary, request+'\n', { flag: 'wx', mode: 0o600 });
      created = true;
      // A hard link publishes a fully written immutable request without replacing an in-flight one.
      fs.linkSync(temporary, path.join(dir, 'request'));
    } catch (error) {
      if (error.code === 'EEXIST') throw new Error('A Tidal Clock command is already pending');
      throw error;
    } finally {
      if (created) {
        // If publication succeeded, report its ID even if temporary-file cleanup fails.
        try { fs.unlinkSync(temporary); } catch {}
      }
    }
    return id;
  }
}

module.exports = { Bridge, parseState, commandValue };
