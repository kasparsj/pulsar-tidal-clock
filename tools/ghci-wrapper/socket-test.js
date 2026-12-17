'use strict';
// Run with Pulsar's bundled Node to exercise its socket-based stdio transport.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ghci-wrapper-sockets-'));
const real = process.env.TEST_REAL_GHCI || path.join(os.homedir(), '.ghcup/bin/ghci');
const fixture = path.join(__dirname, 'fixture.py');
const candidate = path.join(__dirname, 'build/ghci');
const testWrapper = path.join(root, 'ghci');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";

async function until(predicate, timeout = 5000) {
  const end = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() > end) throw new Error('fixture timed out');
    await delay(10);
  }
}

async function waitForExit(result) {
  let timer;
  try {
    return await Promise.race([
      result,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('fixture exit timed out')), 6000);
      })
    ]);
  } finally { clearTimeout(timer); }
}

function gone(pid) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    if (error.code === 'ESRCH') return true;
    throw error;
  }
}

async function start(mode, suffix = '') {
  const marker = path.join(root, 'ready-' + process.hrtime.bigint());
  const command = quote(testWrapper) + ' ' + quote(mode) + suffix;
  const child = cp.spawn(command, [], {
    shell: true, cwd: root, env: { ...process.env, FIXTURE_READY: marker }
  });
  const result = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
  child.stdin.on('error', () => {});
  child.stdout.on('error', () => {});
  child.stderr.on('error', () => {});
  try {
    await until(() => fs.existsSync(marker) && fs.statSync(marker).size > 0);
  } catch (error) {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await waitForExit(result);
    throw error;
  }
  return { child, result, identity: JSON.parse(fs.readFileSync(marker)) };
}

async function stopFixture(test) {
  if (test.child.exitCode === null && test.child.signalCode === null) test.child.kill();
  await waitForExit(test.result);
  await until(() => gone(test.identity.pid) && gone(test.identity.wrapper));
}

function browse(command) {
  return new Promise((resolve, reject) => {
    const child = cp.exec(quote(command) + ' -ignore-dot-ghci', { cwd: root, timeout: 30000 },
      (error, stdout, stderr) => {
        if (error) reject(error);
        else resolve({ stdout, stderr });
      });
    child.stdin.end(':browse Sound.Tidal.Context\n:browse Sound.Tidal.Boot\n');
  });
}

async function main() {
  console.log('Runtime', process.versions.node, process.versions.electron);
  cp.execFileSync('clang', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror',
    '-DREAL_GHCI="' + fixture + '"', path.join(__dirname, 'ghci.c'), '-o', testWrapper], { timeout: 30000 });
  let test = await start('stubborn');
  try {
    assert.equal(test.child.pid, test.identity.wrapper);
    test.child.kill();
    assert.deepEqual(await waitForExit(test.result), { code: 143, signal: null });
    await until(() => gone(test.identity.pid));
    console.log('shell:true exec and direct TERM: PASS');
  } finally { await stopFixture(test); }

  test = await start('stubborn', '; :');
  try {
    assert.notEqual(test.child.pid, test.identity.wrapper);
    test.child.kill();
    assert.deepEqual(await waitForExit(test.result), { code: null, signal: 'SIGTERM' });
    await until(() => gone(test.identity.pid) && gone(test.identity.wrapper));
    console.log('shell-only TERM: PASS');
  } finally { await stopFixture(test); }

  test = await start('both-outputs');
  try {
    // No data consumer: fill output queues until the wrapper backpressures.
    await delay(300);
    test.child.stdout.destroy();
    await delay(300);
    assert.equal(test.child.exitCode, null);
    test.child.stderr.destroy();
    assert.deepEqual(await waitForExit(test.result), { code: 125, signal: null });
    await until(() => gone(test.identity.pid));
    console.log('backpressured socket readers, single then dual loss: PASS');
  } finally { await stopFixture(test); }

  test = await start('close-stdin');
  try {
    let output = '', error = '';
    test.child.stdout.on('data', bytes => { output += bytes; });
    test.child.stderr.on('data', bytes => { error += bytes; });
    await until(() => output.includes('stdin-closed\n'), 1000);
    // Node's native socket transport can keep stdin.destroyed false
    // until the first write to a disconnected peer.
    await delay(100);
    assert.equal(test.child.exitCode, null);
    assert.equal(gone(test.identity.pid), false);
    const writeError = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('stdin write timed out')), 1000);
      test.child.stdin.write('cannot be delivered', error => {
        clearTimeout(timer);
        resolve(error);
      });
    });
    assert.ok(['EPIPE', 'ERR_STREAM_DESTROYED', 'ERR_STREAM_WRITE_AFTER_END']
      .includes(writeError?.code));
    assert.deepEqual(await waitForExit(test.result), { code: 23, signal: null });
    await until(() => output.includes('still-live\n') && error.includes('independent-error\n'));
    assert.equal(output, 'stdin-closed\nstill-live\n');
    assert.equal(error, 'independent-error\n');
    console.log('child closes stdin while live, socket sender closure and output preserved: PASS');
  } finally { await stopFixture(test); }

  const direct = await browse(real);
  const wrapped = await browse(candidate);
  assert.deepEqual(wrapped, direct);
  assert.ok(wrapped.stdout.length > 1000);
  console.log('exec finite browse callback, exact stdout/stderr:', wrapped.stdout.length, 'bytes PASS');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => fs.rmSync(root, { recursive: true, force: true }));
