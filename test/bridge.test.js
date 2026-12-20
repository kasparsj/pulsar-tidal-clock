'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { Bridge, parseState } = require('../lib/bridge');
const crypto = require('crypto');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const token = () => crypto.randomBytes(16).toString('hex');
const clockScript = path.resolve(__dirname, '../clock.tidal');

async function until(predicate, timeout = 5000) {
  const end = Date.now() + timeout;
  do {
    const result = predicate();
    if (result) return result;
    await delay(25);
  } while (Date.now() < end);
  throw new Error('Timed out waiting for clock condition');
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tidal-clock-test-'));
  const children = new Set();
  t.after(async () => {
    for (const child of children) {
      child.kill();
      await child.closed;
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  function ghci(launchToken = token(), config = 'defaultConfig {cCtrlListen=False,cEnableLink=False,cVerbose=False}', simulateFailedListener = false) {
    const child = spawn('ghci', ['-ignore-dot-ghci', '-v0'], { env: {...process.env, TIDAL_PULSAR_CLOCK_DIR: root}, stdio: ['pipe', 'pipe', 'pipe'] });
    children.add(child);
    child.closed = new Promise(resolve => child.once('close', () => { children.delete(child); resolve(); }));
    child.output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { child.output += data.toString(); });
    const command = line => child.stdin.write(line + '\n');
    command(':set -XOverloadedStrings');
    command('import Sound.Tidal.Context');
    command('import qualified Data.Map.Strict as FixtureMap');
    command('import qualified Control.Concurrent.MVar as FixtureMV');
    command(`tidal <- startStream (${config}) []`);
    if (simulateFailedListener) {
      command('let failedStream = tidal {sConfig=(sConfig tidal){cCtrlListen=True},sListen=Nothing}');
      command('let tidal = failedStream');
    }
    // Exactly the manual Start Clock payload, including aliases used in BootTidal.
    command('let p = streamReplace tidal');
    command('let hush = streamHush tidal');
    command('let all = streamAll tidal');
    command('let resetCycles = streamResetCycles tidal');
    const start = nextToken => command('let tidalPulsarToken = ' + JSON.stringify(nextToken) + '\n' + fs.readFileSync(clockScript, 'utf8'));
    start(launchToken);
    return { child, token: launchToken, command, start, bridge: new Bridge(root, launchToken) };
  }
  return { root, ghci };
}

async function ready(f) {
  try { return await until(() => { const s = f.bridge.read(); return s.status === 'online' && s; }); }
  catch (error) { throw new Error(error.message + '\n' + f.child.output); }
}

async function awaitAck(f, id, timeout = 12000) {
  try { return await until(() => {
    const s = f.bridge.read();
    return s.status === 'online' && s.ack.id === id && !['accepted', 'none'].includes(s.ack.status) && s;
  }, timeout); } catch (error) { throw new Error(error.message + '\n' + f.child.output); }
}

async function issue(f, root, action, value) {
  const s = await ready(f);
  const request = path.join(root, s.session, 'request');
  assert.equal(fs.existsSync(request), false, "Previous terminal acknowledgement must release the request immediately");
  const before = Date.now();
  const id = f.bridge.send(f.bridge.read(), action, value);
  assert.throws(() => f.bridge.send(f.bridge.read(), 'reset'), /pending/);
  const applied = await awaitAck(f, id);
  assert.equal(applied.ack.status, 'applied', JSON.stringify(applied));
  assert.equal(fs.existsSync(request), false, 'Terminal acknowledgement must release the request immediately');
  return { ...applied, latency: Date.now() - before };
}

function inject(root, s, id, action, value, deadline, seq = s.sequence, session = s.session) {
  const file = path.join(root, s.session, 'request');
  assert.equal(fs.existsSync(file), false);
  fs.writeFileSync(file, `1 ${session} ${id} ${seq} ${deadline} ${action} ${value}\n`, { flag: 'wx', mode: 0o600 });
}

test('seeks reject rate, Link or pass changes at the final read without publishing', t => {
  const { root } = fixture(t);
  const bridge = new Bridge(root);
  const session = `p-${process.pid}-${token()}`;
  fs.mkdirSync(path.join(root, session), { mode: 0o700 });
  const request = path.join(root, session, 'request');
  const shown = { status: 'online', session, sequence: 1, bpm: 120, beatsPerCycle: 4, link: false, ack: { status: 'none' } };
  for (const change of [{ bpm: 120.0001 }, { beatsPerCycle: 3 }, { link: true }]) {
    let reads = 0;
    bridge.read = () => {
      reads++;
      return { ...shown, sequence: 2, ...change };
    };
    assert.throws(() => bridge.send(shown, 'seek', 30, { requireSameRate: true }), /context changed/);
    assert.equal(reads, 1);
    assert.equal(fs.existsSync(request), false);
  }
  bridge.read = () => ({ ...shown, sequence: 2, cycle: 160 });
  assert.throws(() => bridge.send({ ...shown, cycle: 159.99 }, 'seek', 30, { passSpan: 160 }), /context changed/);
  assert.equal(fs.existsSync(request), false);
  bridge.read = () => ({ ...shown, sequence: 2, cycle: 12 });
  const publisher = `p-${process.pid}-${token()}`;
  assert.throws(() => bridge.send({ ...shown, publisher }, 'reset', undefined, { publisher }), /context changed/);
  assert.equal(fs.existsSync(request), false);
  bridge.send(shown, 'seek', 30, { requireSameRate: true });
  assert.match(fs.readFileSync(request, 'utf8'), / seek 30\n$/);
});

test('state parser rejects stale, malformed, non-finite and partial snapshots', () => {
  const session = `p-${process.pid}-${token()}`;
  const now = Date.now();
  const valid = ['1', session, '1', String(now), '-0.25', '128', '4.0', '0', 'online', '-', 'none', ''].join('\n') + '\n';
  assert.equal(parseState(valid, session, now).cycle, -0.25);
  assert.equal(parseState(valid, session, now).sampledAt, now);
  for (const invalid of [valid.slice(0,-1),valid.replace('128','NaN'),valid.replace('4.0','0'),valid.replace('online','other'),valid.replace(String(now),String(now-3001))]) assert.throws(() => parseState(invalid, session, now));
  const v2 = '2' + valid.slice(1);
  assert.deepEqual(parseState(v2 + '1\n200\n', session, now).lengthEdit, { revision: 1, value: '200' });
  const v3 = '3' + valid.slice(1) + '1\n200\n';
  const v4 = '4' + v3.slice(1) + '0\n\n';
  assert.throws(() => parseState(v4 + `p-${process.pid+1}-${token()}\n`, session, now));
  assert.throws(() => parseState(v4 + 'bad\n', session, now));
  for (const suffix of ['', '0\n8\n', '1\n\n', '-1\n8\n', '1\n8\nextra\n']) {
    assert.throws(() => parseState(v3 + suffix, session, now));
  }
  for (const suffix of ['', '1\n', '0\n200\n', '1\n\n', '-1\n200\n', '1\n200\nextra\n']) {
    assert.throws(() => parseState(v2 + suffix, session, now));
  }
});

test('setLength publishes only valid edits and distinguishes repeat calls', {timeout: 15000}, async t => {
  const { ghci } = fixture(t);
  const f = ghci();
  const first = await ready(f);
  assert.equal(first.lengthEdit, undefined);
  f.command('default (Pattern String, Integer, Double)');
  f.command('setLength "5:00"');
  await until(() => f.bridge.read().lengthEdit?.value === '5:00');
  for (const invalid of ['00:00', '2:60', '0', '1000000001', '1.5', '10\n20']) {
    f.command(`setLength ${JSON.stringify(invalid)}`);
  }
  f.command('setLength "5:00"');
  await until(() => f.bridge.read().lengthEdit?.revision === 2);
  assert.equal(f.child.output.match(/setLength expects/g)?.length, 6);
  assert.equal(f.bridge.read().bpm, first.bpm);
  f.command('setLength "200"');
  await until(() => f.bridge.read().lengthEdit?.value === '200');
  assert.equal(f.bridge.read().lengthEdit.revision, 3);
  for (const invalid of ['0', '(-1)', '1000000001']) f.command('setLength ' + invalid);
  f.command('setLength 320');
  await until(() => f.bridge.read().lengthEdit?.value === '320');
  assert.equal(f.bridge.read().lengthEdit.revision, 4);
  assert.equal(f.child.output.match(/setLength expects/g)?.length, 9);
});

test('section patterns are evaluated in time order before publication, independently of length', {timeout: 15000}, async t => {
  const f = fixture(t).ghci();
  await ready(f);
  f.command('setCyclesPerSection 8');
  await until(() => f.bridge.read().sectionEdit?.value === '8');
  f.command('setCyclesPerSection "8 16 8 32"');
  await until(() => f.bridge.read().sectionEdit?.value === '8 16 8 32');
  for (const pattern of ['silence', '0', '1000001', '"1*257"', '(pure (error "bad event"))']) {
    f.command(`setCyclesPerSection ${pattern}`);
  }
  f.command('setLength "200"');
  await until(() => f.bridge.read().lengthEdit?.value === '200');
  assert.equal(f.child.output.match(/setCyclesPerSection expects/g)?.length, 4);
  assert.match(f.child.output, /bad event/);
  assert.deepEqual(f.bridge.read().sectionEdit, { revision: 2, value: '8 16 8 32' });
  f.command('setCyclesPerSection (stack ["8 4", "16 2"])');
  await until(() => f.bridge.read().sectionEdit?.revision === 3);
  assert.equal(f.bridge.read().sectionEdit.value, '8 16 4 2');
  assert.equal(f.bridge.read().lengthEdit.revision, 1);
});

test('actual isolated Tidal stream tempo, seek, reset, hush and REPL updates', {timeout: 45000}, async t => {
  const { root, ghci } = fixture(t);
  const f = ghci();
  const first = await ready(f);
  await delay(400);
  assert.ok(f.bridge.read().cycle > first.cycle);
  assert.equal(first.beatsPerCycle, 4);
  assert.ok(Math.abs(first.bpm-138)<0.01, JSON.stringify(first));
  assert.equal(first.link, false);
  assert.throws(() => f.bridge.send(first, 'bpm', 0), /Invalid/);
  assert.throws(() => f.bridge.send(first, 'bpm', 10), /Invalid/);
  assert.throws(() => f.bridge.send(first, 'bpm', 1000), /Invalid/);
  assert.throws(() => f.bridge.send(first, 'seek', Infinity), /Invalid/);
  const latency = [];
  const bpm = await issue(f, root, 'bpm', 128);
  latency.push(bpm.latency);
  assert.ok(Math.abs(bpm.bpm-128)<0.01);
  const sought = await issue(f, root, 'seek', 16.25);
  latency.push(sought.latency);
  assert.ok(sought.cycle >= 16.25 && sought.cycle < 17, JSON.stringify(sought));
  const backward = await issue(f, root, 'seek', 3);
  latency.push(backward.latency);
  assert.ok(backward.cycle >= 3 && backward.cycle < 4);
  const reset = await issue(f, root, 'reset');
  latency.push(reset.latency);
  assert.ok(reset.cycle >= 0 && reset.cycle < 1);
  // Pattern registry only. The fixture has no targets and cannot emit audio.
  f.command('streamReplace tidal "fixture" (s "bd")');
  f.command('FixtureMV.readMVar (sPMapMV tidal) >>= \\m -> print ("PATTERN_COUNT_BEFORE", length (queryArc (psPattern (m FixtureMap.! "fixture")) (Arc 0 1)))');
  try { await until(() => /\("PATTERN_COUNT_BEFORE",1\)/.test(f.child.output)); } catch (error) { throw new Error(error.message + '\n' + f.child.output); }
  const hushed = await issue(f, root, 'hush');
  latency.push(hushed.latency);
  f.command('FixtureMV.readMVar (sPMapMV tidal) >>= \\m -> print ("PATTERN_COUNT_AFTER", length (queryArc (psPattern (m FixtureMap.! "fixture")) (Arc 0 1)))');
  try { await until(() => /\("PATTERN_COUNT_AFTER",0\)/.test(f.child.output)); } catch (error) { throw new Error(error.message + '\n' + f.child.output); }
  f.command('streamSetBPM tidal 99');
  await until(() => Math.abs(f.bridge.read().bpm-99)<0.01);
  latency.sort((a,b) => a-b);
  t.diagnostic(`Command observed latencies ms: ${latency.join(', ')}; p95=${latency[Math.ceil(.95*latency.length)-1]}, max=${latency.at(-1)}`);
  assert.ok(latency.at(-1)<2000);
  assert.doesNotMatch(f.child.output, /error:/);
  f.command(`tidalPulsarStop "${f.token}"`);
  await until(() => f.bridge.read().status === 'offline');
  await until(() => !fs.existsSync(path.join(root, first.session)));
});

test('real command consumer blocks expired, duplicate, malformed and stale-session requests', {timeout: 30000}, async t => {
  const {root, ghci} = fixture(t);
  const f = ghci();
  let s = await ready(f);
  const request = path.join(root,s.session,'request');
  const old = token();
  inject(root,s,old,'bpm',55,Date.now()-1);
  assert.equal((await awaitAck(f,old)).ack.status,'rejected');
  await until(() => !fs.existsSync(request));
  s = f.bridge.read();
  const unknown = token();
  inject(root,s,unknown,'evil',0,Date.now()+1500);
  assert.equal((await awaitAck(f,unknown)).ack.status,'rejected');
  await until(() => !fs.existsSync(request));
  s = f.bridge.read();
  const wrong = token();
  inject(root,s,wrong,'bpm',55,Date.now()+1500,s.sequence,`p-${process.pid}-${token()}`);
  assert.equal((await awaitAck(f,wrong)).ack.status,'rejected');
  await until(() => !fs.existsSync(request));
  const stalePublisher = token();
  s = f.bridge.read();
  fs.writeFileSync(request,
    `2 ${s.session} ${stalePublisher} ${s.sequence} ${Date.now()+1500} bpm 55 p-${f.child.pid}-${token()}\n`,
    { flag: 'wx', mode: 0o600 });
  const blocked = await awaitAck(f,stalePublisher);
  assert.equal(blocked.ack.status,'rejected');
  assert.match(blocked.ack.message,/ownership changed before dispatch/);
  assert.notEqual(blocked.bpm,55);
  s = f.bridge.read();
  const valid = f.bridge.send(s,'bpm',128);
  assert.equal((await awaitAck(f,valid)).ack.status,'applied');
  await until(() => !fs.existsSync(request));
  inject(root,f.bridge.read(),valid,'bpm',55,Date.now()+1500);
  await until(() => { const state = f.bridge.read(); return state.ack.id === valid && state.ack.status === 'rejected'; });
  assert.equal(f.bridge.read().bpm,128);
});

test('two processes fail closed, stop contender, restart into a new session without replay', {timeout: 30000}, async t => {
  const {root, ghci} = fixture(t);
  const f = ghci();
  const original = await ready(f);
  const second = ghci();
  await until(() => f.bridge.read().status==='conflict');
  assert.throws(() => f.bridge.send(original,'bpm',55),/unavailable/);
  await until(() => /Tidal Clock conflict/.test(second.child.output));
  const request = path.join(root, original.session, 'request');
  const liveFields = fs.readFileSync(path.join(root,original.session,'state'),'utf8').split('\n');
  const blockedId = token();
  inject(root, original, blockedId, 'bpm',55,Date.now()+1500,Number(liveFields[2]));
  await until(() => !fs.existsSync(request));
  second.command(`tidalPulsarStop "${second.token}"`);
  await ready(f);
  assert.notEqual(f.bridge.read().bpm,55);
  assert.equal((await awaitAck(f,blockedId)).ack.status,'rejected');
  f.child.kill();
  await f.child.closed;
  assert.equal(f.bridge.read().status,'offline');
  const restarted = ghci();
  const fresh = await ready(restarted);
  assert.notEqual(fresh.session,original.session);
  assert.equal(fs.existsSync(path.join(root,original.session)),false);
  assert.throws(() => restarted.bridge.send(original,'reset'),/changed/);
});


test('same GHCi duplicate launch is blocked and token-specific Stop cleans both registrations', {timeout: 30000}, async t => {
  const {root, ghci} = fixture(t);
  const f = ghci();
  const first = await ready(f);
  const duplicate = token();
  f.start(duplicate);
  await until(() => f.bridge.read().status==='conflict');
  await until(() => /Tidal Clock conflict/.test(f.child.output));
  f.command(`tidalPulsarStop "${duplicate}"`);
  await ready(f);
  f.command(`tidalPulsarStop "${f.token}"`);
  await until(() => !fs.existsSync(path.join(root,first.session)));
  const replacement = token();
  f.start(replacement);
  const fresh = new Bridge(root,replacement);
  await until(() => fresh.read().status==='online');
  assert.equal(f.bridge.read().status,'conflict');
  f.command(`tidalPulsarStop "${f.token}"`); // cannot stop the replacement
  await delay(300);
  assert.equal(fresh.read().status,'online');
  f.command(`tidalPulsarStop "${replacement}"`);
  await until(() => fs.readdirSync(root).length===0);
});

test('sole stream with failed listener reports conflict and never accepts writes', {timeout: 15000}, async t => {
  const {root, ghci} = fixture(t);
  const f = ghci(undefined, undefined, true);
  const blocked = await until(() => { const s = f.bridge.read(); return s.status==='conflict' && s; });
  assert.match(blocked.message,/control listener port 6010.*reboot TidalCycles and Start Clock again/);
  assert.throws(() => f.bridge.send({status:'online'},'reset'),/unavailable/);
  await until(() => /control listener port 6010.*reboot TidalCycles and Start Clock again/.test(f.child.output));
  f.command(`tidalPulsarStop "${f.token}"`);
  await until(() => fs.readdirSync(root).length===0);
});

test('dead or stalled heartbeat disables transport and never redirects stopped stream', {timeout: 20000}, async t => {
  const {root, ghci} = fixture(t);
  const f = ghci();
  const first = await ready(f);
  try {
    f.child.kill('SIGSTOP');
    await until(() => f.bridge.read().status==='offline',4500);
    assert.throws(() => f.bridge.send(first,'bpm',55),/unavailable/);
    const contender = ghci();
    await until(() => contender.bridge.read().status==='conflict');
    await until(() => /Tidal Clock conflict/.test(contender.child.output));
    contender.command(`tidalPulsarStop "${contender.token}"`);
  } finally { f.child.kill('SIGCONT'); }
  await ready(f);
  assert.notEqual(f.bridge.read().bpm,55);
});

test('state and request file validation rejects symlinks, oversized writes and invalid permissions', {timeout: 15000}, async t => {
  const {root, ghci} = fixture(t);
  const f = ghci();
  const first = await ready(f);
  const request = path.join(root,first.session,'request');
  const safe = path.join(root,'unrelated');
  fs.writeFileSync(safe,'keep me\n',{mode:0o600});
  fs.symlinkSync(safe,request);
  await until(() => !fs.existsSync(request));
  assert.equal(fs.readFileSync(safe,'utf8'),'keep me\n');
  fs.writeFileSync(request,'x'.repeat(513),{mode:0o600});
  await until(() => !fs.existsSync(request));
  fs.writeFileSync(request,'malformed',{mode:0o644});
  await until(() => !fs.existsSync(request));
  assert.equal(f.bridge.read().status,'online');
});


test('brief reboot overlap becomes controllable only after proven old-owner exit', {timeout: 15000}, async t => {
  const {root, ghci} = fixture(t);
  const old = ghci();
  const previous = await ready(old);
  const replacement = ghci();
  await until(() => replacement.bridge.read().status==='conflict');
  old.child.kill();
  await old.child.closed;
  const current = await ready(replacement);
  assert.notEqual(current.session,previous.session);
  assert.throws(() => replacement.bridge.send(previous,'hush'),/changed/);
});

test('slow tempo seeks confirm, stale request held during suspension expires without replay', {timeout: 20000}, async t => {
  const {root, ghci} = fixture(t);
  const f = ghci();
  await ready(f);
  assert.equal((await issue(f,root,'bpm',20)).bpm,20);
  const sought = await issue(f,root,'seek',8.5);
  assert.ok(sought.cycle >= 8.5 && sought.cycle < 8.6);
  const request = path.join(root,sought.session,'request');
  await until(() => !fs.existsSync(request));
  const snapshot = f.bridge.read();
  const id = token();
  try {
    f.child.kill('SIGSTOP');
    inject(root,snapshot,id,'bpm',55,Date.now()+100);
    await delay(350);
  } finally { f.child.kill('SIGCONT'); }
  assert.equal((await awaitAck(f,id)).ack.status,'rejected');
  assert.equal(f.bridge.read().bpm,20);
  // Manual REPL commands remain authoritative while dashboard holds no pending command.
  f.command('streamSetBPM tidal 128');
  await until(() => Math.abs(f.bridge.read().bpm-128)<0.01);
});


test('fatal request I/O stops heartbeat and reports actual worker failure; Stop preserves unexpected data', {timeout: 20000}, async t => {
  const {root, ghci} = fixture(t);
  const f = ghci();
  const snapshot = await ready(f);
  const dir = path.join(root,snapshot.session);
  const request = path.join(dir,'request');
  const statePath = path.join(dir,'state');
  fs.mkdirSync(request,{mode:0o700});
  const unexpected = path.join(request,'unexpected');
  fs.writeFileSync(unexpected,'preserve me',{mode:0o600});
  const failed = await until(() => { const state = f.bridge.read(); return state.status==='offline' && /command worker stopped/.test(state.message) && state; });
  assert.match(failed.message,/directory|removeLink|removeFile/i);
  assert.throws(() => f.bridge.send(snapshot,'bpm',55),/command worker stopped/);
  await delay(350);
  const stateTime = fs.statSync(statePath).mtimeMs;
  await delay(600);
  assert.equal(fs.statSync(statePath).mtimeMs,stateTime,'heartbeat must stop after command worker failure');
  f.command(`tidalPulsarStop "${f.token}"`);
  await until(() => /stop cleanup failed/.test(f.bridge.read().message || ''));
  assert.equal(fs.readFileSync(unexpected,'utf8'),'preserve me');
  fs.unlinkSync(unexpected);
  fs.rmdirSync(request);
  f.command(`tidalPulsarStop "${f.token}"`);
  await until(() => !fs.existsSync(dir));
});

test('slow-frame Tidal publishes observed tempo and seek only after scheduler action consumption', {timeout: 20000}, async t => {
  const {root, ghci} = fixture(t);
  const f = ghci(undefined,'defaultConfig {cCtrlListen=False,cEnableLink=False,cVerbose=False,cFrameTimespan=0.8,cProcessAhead=0.6}');
  const first = await ready(f);
  const bpm = await issue(f,root,'bpm',128);
  assert.equal(bpm.bpm,128);
  const seek = await issue(f,root,'seek',32.25);
  assert.ok(seek.latency >= 500, JSON.stringify(seek));
  assert.ok(seek.cycle >= 32.25 && seek.cycle < 33, JSON.stringify(seek));
  assert.notEqual(first.cycle,seek.cycle);
});

test('near-natural seek outcome is uncertain even after action consumption', {timeout: 20000}, async t => {
  const {root, ghci} = fixture(t);
  const f = ghci();
  await ready(f);
  await issue(f,root,'bpm',20);
  const snapshot = f.bridge.read();
  const target = Math.max(0,snapshot.cycle + 0.025);
  const id = f.bridge.send(snapshot,'seek',target);
  const result = await awaitAck(f,id);
  assert.equal(result.ack.status,'uncertain',JSON.stringify(result));
  assert.equal(fs.existsSync(path.join(root,result.session,'request')),false);
  assert.equal(result.bpm,20);
});


test('busy pattern registry and scheduler slot reject immediately, preserve patterns, and never retry later', {timeout: 20000}, async t => {
  const {root, ghci} = fixture(t);
  const f = ghci();
  await ready(f);
  f.command('streamReplace tidal "fixture" (s "bd")');
  f.command('streamMute tidal "fixture"');
  f.command('streamSolo tidal "fixture"');
  f.command('fixtureHeldPatterns <- FixtureMV.takeMVar (sPMapMV tidal)');
  f.command('putStrLn "REGISTRY_HELD"');
  await until(() => /REGISTRY_HELD/.test(f.child.output));
  const snapshot = f.bridge.read();
  const before = Date.now();
  const hushId = f.bridge.send(snapshot,'hush');
  const rejected = await awaitAck(f,hushId);
  assert.equal(rejected.ack.status,'rejected');
  assert.match(rejected.ack.message,/pattern registry is busy/);
  assert.ok(Date.now()-before < 1000,JSON.stringify(rejected));
  assert.equal(fs.existsSync(path.join(root,rejected.session,'request')),false);
  // The held registry blocks normal scheduler processing; occupy its pending slot.
  f.command('PulsarSTM.atomically (PulsarSTM.writeTVar (PulsarClock.rAction (sClockRef tidal)) (PulsarClock.SetTempo 77))');
  f.command('putStrLn "SCHEDULER_SLOT_HELD"');
  await until(() => /SCHEDULER_SLOT_HELD/.test(f.child.output));
  const bpmAt = Date.now();
  const bpmId = f.bridge.send(f.bridge.read(),'bpm',128);
  const busyBpm = await awaitAck(f,bpmId);
  assert.equal(busyBpm.ack.status,'rejected',JSON.stringify(busyBpm));
  assert.match(busyBpm.ack.message,/scheduler action slot is busy/);
  assert.ok(Date.now()-bpmAt < 1000,JSON.stringify(busyBpm));
  f.command('FixtureMV.putMVar (sPMapMV tidal) fixtureHeldPatterns');
  f.command('FixtureMV.readMVar (sPMapMV tidal) >>= \\m -> let p = m FixtureMap.! "fixture" in print ("UNCHANGED_PATTERN", length (queryArc (psPattern p) (Arc 0 1)), length (psHistory p), psMute p, psSolo p)');
  await until(() => /\("UNCHANGED_PATTERN",1,\d+,True,True\)/.test(f.child.output));
  const beforeHistory = Number(/\("UNCHANGED_PATTERN",1,(\d+),True,True\)/.exec(f.child.output)[1]);
  await until(() => Math.abs(f.bridge.read().bpm-77)<0.01);
  await delay(350);
  assert.equal(f.bridge.read().bpm,77,'Rejected tempo command must not queue later');
  await issue(f,root,'hush');
  f.command('FixtureMV.readMVar (sPMapMV tidal) >>= \\m -> let p = m FixtureMap.! "fixture" in print ("HUSHED_PATTERN", length (queryArc (psPattern p) (Arc 0 1)), length (psHistory p), psMute p, psSolo p)');
  await until(() => /\("HUSHED_PATTERN",0,\d+,True,True\)/.test(f.child.output));
  const afterHistory = Number(/\("HUSHED_PATTERN",0,(\d+),True,True\)/.exec(f.child.output)[1]);
  assert.equal(afterHistory,beforeHistory+1);
});


test('Stop consumes marker when directory cannot be listed, then repairs and stops on a fresh request', {timeout: 20000}, async t => {
  const {root, ghci} = fixture(t);
  const f = ghci();
  const snapshot = await ready(f);
  const dir = path.join(root,snapshot.session);
  const stop = path.join(dir,'stop');
  try {
    fs.chmodSync(dir,0o300); // owner may create/unlink exact paths, but cannot list entries
    f.command(`tidalPulsarStop "${f.token}"`);
    await until(() => /stop cleanup failed/.test(f.bridge.read().message || ''));
    assert.equal(fs.existsSync(stop),false,'Failed cleanup must consume the exact Stop marker');
    const count = (f.child.output.match(/stop cleanup failed/g) || []).length;
    await delay(350);
    assert.equal((f.child.output.match(/stop cleanup failed/g) || []).length,count,'Watcher must wait for a fresh Stop');
    fs.chmodSync(dir,0o700);
    f.command(`tidalPulsarStop "${f.token}"`);
    await until(() => !fs.existsSync(dir));
  } finally {
    if (fs.existsSync(dir)) fs.chmodSync(dir,0o700);
  }
});


test('Stop visibly rejects an invalid IPC directory and provides exact same-session repair retry', {timeout: 20000}, async t => {
  const {root, ghci} = fixture(t);
  const f = ghci();
  const snapshot = await ready(f);
  const dir = path.join(root,snapshot.session);
  try {
    fs.chmodSync(dir,0o755);
    f.command(`tidalPulsarStop "${f.token}"`);
    await until(() => f.child.output.includes(`retry in this same GHCi: tidalPulsarStop "${f.token}"`));
    assert.match(f.child.output,/Tidal Clock Stop failed:.*Invalid IPC directory owner, permissions or type/);
    assert.equal(fs.existsSync(path.join(dir,'stop')),false,'Invalid directory must not receive Stop marker');
    fs.chmodSync(dir,0o700);
    f.command(`tidalPulsarStop "${f.token}"`);
    await until(() => !fs.existsSync(dir));
    const failures = (f.child.output.match(/Tidal Clock Stop failed/g) || []).length;
    f.command(`tidalPulsarStop "${f.token}"`);
    f.command('putStrLn "IDEMPOTENT_STOP_COMPLETE"');
    await until(() => f.child.output.includes('IDEMPOTENT_STOP_COMPLETE'));
    assert.equal((f.child.output.match(/Tidal Clock Stop failed/g) || []).length,failures);
  } finally {
    if (fs.existsSync(dir)) fs.chmodSync(dir,0o700);
  }
});
