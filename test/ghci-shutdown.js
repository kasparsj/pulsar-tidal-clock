'use strict';

const { spawn } = require('node:child_process');
const tracked = new WeakSet();

function trackedChild(executable, args, options) {
  return trackChild(spawn(executable, args, options));
}

function trackChild(child) {
  if (tracked.has(child)) return child;
  if (!child.stdin || !child.stdout || !child.stderr) {
    throw new Error('Fixture shutdown requires piped child stdio');
  }
  tracked.add(child);
  child.output = '';
  child.errors = [];
  child.result = null;
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', data => { child.output += data.toString(); });
    stream.on('error', error => child.errors.push(error));
  }
  child.on('error', error => child.errors.push(error));
  child.stdin.on('error', error => child.errors.push(error));
  child.closed = new Promise(resolve => child.once('close', (code, signal) => {
    child.result = { code, signal };
    resolve(child.result);
  }));
  return child;
}

function childDetails(child) {
  return [
    child.result && `Process closed: code=${child.result.code}, signal=${child.result.signal}`,
    ...child.errors.map(error => error.stack || error.message),
    child.output
  ].filter(Boolean).join('\n');
}

function requireRunning(child) {
  if (child.result || child.errors.length) {
    throw new Error('Fixture process unavailable\n' + childDetails(child));
  }
}

async function waitForClose(child, timeout) {
  let timer;
  try {
    return await Promise.race([
      child.closed,
      new Promise(resolve => { timer = setTimeout(() => resolve(null), timeout); })
    ]);
  } finally { clearTimeout(timer); }
}

function shutdownChild(child, { grace = 1000, term = 1000, kill = 1000 } = {}) {
  if (child.shutdown) return child.shutdown;
  child.shutdown = (async () => {
    const unexpected = child.result || child.errors.length ||
      child.exitCode !== null || child.signalCode !== null;
    const sentSignals = new Set();
    let method = 'quit';
    // EOF after :quit also permits exits when the input parser has not reached
    // the command yet. Never signal after the child's process has already exited.
    if (!child.result && !child.stdin.destroyed && !child.stdin.writableEnded) {
      try { child.stdin.end(':quit\n'); }
      catch (error) { child.errors.push(error); }
    }
    let result = await waitForClose(child, grace);
    for (const [signal, timeout] of [['SIGTERM', term], ['SIGKILL', kill]]) {
      if (result) break;
      method = signal;
      if (child.exitCode === null && child.signalCode === null && child.pid) {
        try {
          if (child.kill(signal)) sentSignals.add(signal);
          else if (child.exitCode === null && child.signalCode === null) {
            child.errors.push(new Error(`Fixture could not send ${signal} to PID ${child.pid}`));
          }
        } catch (error) { child.errors.push(error); }
      }
      result = await waitForClose(child, timeout);
    }
    if (!result) {
      // Do not keep the runner alive indefinitely on pipes or a process handle
      // after the exact child has failed every bounded shutdown step.
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      child.unref();
      throw new Error(`Fixture PID ${child.pid} did not close after bounded shutdown\n` + childDetails(child));
    }
    if (unexpected || child.errors.length || (result.code !== 0 && !sentSignals.has(result.signal))) {
      throw new Error('Fixture exited unexpectedly\n' + childDetails(child));
    }
    return { method, ...result };
  })();
  return child.shutdown;
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

// Poll inside the running async test rather than scheduling an aborting
// Jasmine waitsFor block, which can skip teardown on early timeout.
async function waitFor(predicate, label, timeout) {
  const deadline = performance.now() + timeout;
  while (!predicate()) {
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw new Error(`Timed out after ${timeout} ms waiting for ${label}`);
    await delay(Math.min(25, remaining));
  }
}

async function within(promise, label, timeout) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out after ${timeout} ms waiting for ${label}`)), timeout);
      })
    ]);
  } finally { clearTimeout(timer); }
}

// Preserve both the original failure and teardown failures, and wait for
// teardown before rejecting the sole test promise.
async function withFixture(body, cleanup, diagnostics = () => '') {
  const errors = [];
  try { await body(); }
  catch (error) { errors.push(error); }
  try { await cleanup(); }
  catch (error) { errors.push(error); }
  if (errors.length) {
    throw new Error([...errors.map(error => error.stack || error.message), diagnostics()].filter(Boolean).join('\n'));
  }
}

// Pulsar's Jasmine1 async adapter has a fixed default of five seconds. Use
// one explicit completion callback with a ceiling above the sum of all local
// deadlines; unlike independent waitsFor blocks, it reports failure only
// after withFixture has returned from awaited teardown.
function fixtureSpec(body, cleanup, diagnostics, timeout) {
  waitsFor('bounded fixture and teardown', done => {
    const spec = jasmine.getEnv().currentSpec;
    withFixture(body, cleanup, diagnostics).then(done, error => { spec.fail(error); done(); });
  }, timeout);
}

module.exports = { trackChild, trackedChild, childDetails, requireRunning, shutdownChild, delay, waitFor, within, fixtureSpec };
