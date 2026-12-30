'use strict';
// Opt-in renderer timing measurement. Run with Pulsar's disposable spec config.
// CLOCK_TIMING_PACKAGE may point at a checkout with the same dashboard layout.
// Run an older baseline with its own timing spec. Use a dedicated CLOCK_TIMING_OUT.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { trackedChild, childDetails, shutdownChild, waitFor, fixtureSpec } = require('./ghci-shutdown');
const root = path.resolve(process.env.CLOCK_TIMING_PACKAGE || path.join(__dirname, '..'));
const out = process.env.CLOCK_TIMING_OUT;
const clockPackage = require(path.join(root, 'lib/main'));
const Dashboard = require(path.join(root, 'lib/dashboard'));
let clock;
const { Bridge } = require(path.join(root, 'lib/bridge'));
const { parseSetLength } = require(path.join(root, 'lib/position'));

describe('Opt-in actual renderer timing', () => {
  if (!out) return;
  const source = process.env.CLOCK_TIMING_SOURCE || 'silent';
  const duration = Number(process.env.CLOCK_TIMING_MS || 20000);
  const transitions = process.env.CLOCK_TIMING_TRANSITIONS === '1';
  const target = transitions ? '00:01' : process.env.CLOCK_TIMING_TARGET || '05:00';
  const initialBpm = transitions ? 128 : 138;
  const rate = initialBpm / 240;
  let workspace, style, fixture, child, bridge, session, stateFile, output = '';
  let activated, poll, observer, frameId, firstReady, attachedAt, finished = false, fault;
  let simulation, frozenSample, sequence = -1, phase = 'steady';
  const events = [];
  const sourceHashes = Object.fromEntries(['lib/main.js', 'lib/dashboard.js', 'lib/transport.js', 'lib/bridge.js', 'lib/position.js', 'clock.tidal', 'styles/tidal-clock.less']
    .map(file => [file, crypto.createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex')]));
  const reads = [], frames = [], publications = [];
  const token = crypto.randomBytes(16).toString('hex');
  const stamp = () => ({ mono: performance.now(), wall: Date.now() });
  const rawSample = () => {
    if (source === 'simulated') {
      if (frozenSample) return frozenSample;
      const elapsed = Math.floor((performance.now() - simulation.mono) / 252) * 252;
      return { status: simulation.status, session: simulation.session, sequence: simulation.sequence + elapsed / 252,
        sampledAt: simulation.wall + elapsed, cycle: simulation.cycle + elapsed * simulation.bpm / (60000 * simulation.beatsPerCycle),
        bpm: simulation.bpm, beatsPerCycle: simulation.beatsPerCycle, link: false, linkRevision: 0, ack: simulation.ack };
    }
    const fields = fs.readFileSync(stateFile, 'utf8').split('\n');
    return { status: fields[8], session: fields[1], sequence: Number(fields[2]), sampledAt: Number(fields[3]),
      cycle: Number(fields[4]), bpm: Number(fields[5]), beatsPerCycle: Number(fields[6]), link: fields[7] === '1' ? true : fields[7] === '0' ? false : null, linkRevision: Number(fields[17]) };
  };
  const publishTrace = () => {
    try {
      const raw = rawSample();
      if (raw.sequence !== sequence) {
        sequence = raw.sequence;
        publications.push({ ...stamp(), ...raw });
      }
    } catch (error) {
      // Before registration and after cleanup there is no state file.
      if (error.code !== 'ENOENT') fault = error.message;
    }
  };

  function captureFrame() {
    const now = stamp();
    const rail = clock.rail.getBoundingClientRect();
    const line = clock.playhead.getBoundingClientRect();
    const fill = clock.progress.getBoundingClientRect();
    frames.push({ ...now, phase, status: clock.snapshot?.status, sequence: clock.snapshot?.sequence,
      cycle: clock.snapshot?.cycle, bpm: clock.snapshot?.bpm, span: clock.span,
      position: parseFloat(clock.playhead.style.left) * clock.span / 100,
      edge: parseFloat(clock.progress.style.width) * clock.span / 100,
      separationPx: line.left + line.width / 2 - fill.right, railWidth: rail.width,
      hidden: clock.playhead.hidden, elapsed: (now.mono - clock.startedAt) / 1000,
      musicalSeconds: clock.livePosition?.seconds,
      remaining: clock.livePosition?.remainingSeconds, overtime: clock.livePosition?.overtimeSeconds,
      age: clock.anchor?.age, sampledAt: clock.snapshot?.sampledAt,
      visible: clock.panel.isVisible() && document.visibilityState === 'visible' });
    if (!transitions && now.mono - attachedAt >= duration) {
      finished = true;
      return;
    }
    frameId = requestAnimationFrame(captureFrame);
  }

  function setup() {
    jasmine.useRealClock();
    if (transitions && source !== 'simulated') throw new Error('Transition profile requires simulated source');
    if (!['silent', 'simulated'].includes(source)) throw new Error('Unsupported CLOCK_TIMING_SOURCE');
    if (!Number.isFinite(duration) || duration < 2000) throw new Error('CLOCK_TIMING_MS must be at least 2000');
    if (!path.isAbsolute(out)) throw new Error('CLOCK_TIMING_OUT must be absolute');
    fs.mkdirSync(out, { recursive: true });
    if (fs.existsSync(path.join(out, 'trace.json'))) throw new Error('Choose a fresh evidence directory');
    parseSetLength(target);
    const configDirectory = fs.realpathSync(atom.getConfigDirPath());
    const temporaryDirectory = fs.realpathSync(os.tmpdir());
    if (!configDirectory.startsWith(temporaryDirectory + path.sep)) {
      throw new Error('Timing test requires a disposable Pulsar configuration');
    }
    atom.config.set('pulsar-tidal-clock.setLength', target);
    if (transitions) atom.config.set('pulsar-tidal-clock.endBehavior', 'overtime');
    atom.config.set('pulsar-tidal-clock.cyclesPerSection', 8);
    fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'tidal-clock-timing-'));
    if (source === 'silent') {
      // This process starts an empty-target stream, with its own registration root
      // and no .ghci or Link. It has no connection to the user's GHCi process.
      const ipc = path.join(fixture, 'ipc');
      child = trackedChild('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)(deny network*)', 'ghci', '-ignore-dot-ghci', '-v0'], { cwd: fixture,
        env: { ...process.env, TIDAL_PULSAR_CLOCK_DIR: ipc }, stdio: ['pipe', 'pipe', 'pipe'] });
      for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { output += data.toString(); });
      child.on('error', error => { fault = error.message; });
      child.stdin.on('error', error => { if (!finished) fault = error.message; });
      const command = line => child.stdin.write(line + '\n');
      command(':set -XOverloadedStrings');
      command('import Sound.Tidal.Context');
      command('tidal <- startStream (defaultConfig {cCtrlListen=False,cEnableLink=False,cVerbose=False}) []');
      command('let p = streamReplace tidal');
      command('let hush = streamHush tidal');
      command('let all = streamAll tidal');
      command('let resetCycles = streamResetCycles tidal');
      command('streamSetBPM tidal 138');
      command('p 1 (s "bd*4")');
      command('let tidalPulsarToken = ' + JSON.stringify(token) + '\n' + fs.readFileSync(path.join(root, 'clock.tidal'), 'utf8'));
      command('putStrLn "TIMING_PATTERN_READY"');
      stateFile = path.join(ipc, 'p-' + child.pid + '-' + token, 'state');
      bridge = new Bridge(ipc, token);
    } else {
      simulation = { ...stamp(), cycle: 0.1, bpm: initialBpm, beatsPerCycle: 4, sequence: 0, status: 'online',
        session: 'simulated', ack: { id: '', status: 'none', message: '' } };
      bridge = {
        read: () => {
          const sample = rawSample();
          return Date.now() - sample.sampledAt > 3000 ? { status: 'offline', message: 'Fixture stale state' } : sample;
        },
        send: (_snapshot, action) => 'simulated-' + action
      };
    }
    session = { process: { stdin: { writable: true }, killed: false, exitCode: null, signalCode: null }, writeLine() {} };
    const original = atom.packages.getActivePackage.bind(atom.packages);
    spyOn(atom.packages, 'getActivePackage').andCallFake(name => name === 'tidalcycles' ?
      { mainModule: { repl: { ghci: session } } } : original(name));
    clockPackage.activate();
    activated = true;
    const read = bridge.read.bind(bridge);
    bridge.read = () => {
      const snapshot = read();
      const raw = source === 'simulated' ? snapshot : publications.find(p => p.sequence === snapshot.sequence);
      // Preserve bridge's input bytes and independently capture the source stamp.
      reads.push({ ...stamp(), phase, ...snapshot, sampledAt: snapshot.sampledAt ?? raw?.sampledAt });
      return snapshot;
    };
    clock = clockPackage.dashboard = new Dashboard(clockPackage, session, bridge);
    workspace = atom.views.getView(atom.workspace);
    document.getElementById('jasmine-content').appendChild(workspace);
    workspace.style.width = '100%';
    workspace.style.height = '100%';
    clock.createDisplay();
    clock.setPanelVisible(true);
    style = document.createElement('style');
    style.textContent = atom.themes.loadStylesheet(path.join(root, 'styles/tidal-clock.less'), true);
    document.head.appendChild(style);
    observer = setInterval(publishTrace, 20);
  }

  async function cleanup() {
    if (!fixture) return;
    let shutdown, failure;
    try {
      clearInterval(poll);
      clearInterval(observer);
      cancelAnimationFrame(frameId);
      if (activated) clockPackage.deactivate();
      style?.remove();
      workspace?.remove();
    } finally {
      if (child) {
        try { shutdown = await shutdownChild(child); }
        catch (error) { failure = error; }
      }
      const trace = { root, source, duration, target, rate, transitions, sourceHashes,
        fixtureDirectory: fixture, stateFile, childExit: child && { pid: child.pid, code: child.exitCode, signal: child.signalCode },
        shutdown, shutdownError: failure?.message,
        firstReady, attachedAt, fault, finished, reads, frames, publications, events, output,
        environment: { userAgent: navigator.userAgent, platform: os.platform(), release: os.release(),
          configDirectory: atom.getConfigDirPath(), cpu: os.cpus()[0].model, pixelRatio: devicePixelRatio,
          screenWidth: screen.width, screenHeight: screen.height } };
      fs.writeFileSync(path.join(out, 'trace.json'), JSON.stringify(trace), { flag: 'wx' });
      if (!child || child.result) fs.rmSync(fixture, { recursive: true, force: true });
      if (failure) throw failure;
    }
  }

  if (!transitions) it('records source publications, independent polling, actual rendered edge and frame motion', () => fixtureSpec(async () => {
    setup();
    await waitFor(() => {
      if (fault) throw new Error(fault);
      if (source === 'silent' && !output.includes('TIMING_PATTERN_READY')) return false;
      const sample = publications[publications.length - 1];
      if (!sample || sample.status !== 'online' || sample.bpm !== 138 || sample.cycle < 0) return false;
      firstReady = stamp();
      return true;
    }, 'isolated silent source readiness', 15000);
    await waitFor(() => performance.now() - firstReady.mono >= 5000, 'five seconds playing before attach', 7000);
    {
      attachedAt = performance.now();
      clock.update();
      expect(clock.snapshot.status).toBe('online');
      expect(clock.snapshot.link).toBe(false);
      expect(clock.snapshot.bpm).toBe(138);
      expect(clock.rail.getBoundingClientRect().width).toBeGreaterThan(0);
      poll = setInterval(() => clock.update(), 250);
      frameId = requestAnimationFrame(captureFrame);
    }
    await waitFor(() => {
      if (fault) throw new Error(fault);
      return finished;
    }, 'complete foreground timing observation', duration + 10000);
    {
      expect(frames.length).toBeGreaterThan(duration / 100);
      expect(publications.length).toBeGreaterThan(duration / 500);
      expect(reads.length).toBeGreaterThan(duration / 500);
    }
  }, cleanup, () => child ? childDetails(child) : '', Math.max(60000, duration + 60000)));
  else it('checks timed crossing, cycle bound and simulated transport discontinuities in the renderer', () => fixtureSpec(async () => {
    setup();
    const setPhase = label => { phase = label; events.push({ ...stamp(), label }); };
    const position = () => parseFloat(clock.playhead.style.left) * clock.span / 100;
    const expectAligned = () => {
      expect(clock.playhead.style.left).toBe(clock.progress.style.width);
      const line = clock.playhead.getBoundingClientRect();
      expect(Math.abs(line.left + line.width / 2 - clock.progress.getBoundingClientRect().right)).toBeLessThan(1.01);
    };
    const publish = patch => {
      const prior = rawSample(), now = stamp();
      frozenSample = null;
      simulation = { ...simulation, ...now, sequence: prior.sequence + 1,
        cycle: prior.cycle + (now.wall - prior.sampledAt) * prior.bpm / (60000 * prior.beatsPerCycle), ...patch };
      clock.update();
    };
    const wait = (ms, label) => {
      const start = performance.now();
      return waitFor(() => performance.now() - start >= ms, label, ms + 1000);
    };
    let span, startedAt, frozenPosition;
    {
      attachedAt = performance.now();
      clock.update();
      span = clock.span;
      startedAt = clock.startedAt;
      poll = setInterval(() => clock.update(), 250);
      frameId = requestAnimationFrame(captureFrame);
      expect(clock.snapshot.bpm).toBe(128);
      expectAligned();
    }
    await wait(1600, 'cross short timed range');
    {
      setPhase('timed target crossed');
      expect(clock.livePosition.overtimeSeconds).toBeGreaterThan(0);
      expect(clock.span).toBe(span);
      expect(clock.playhead.style.left).toBe('100%');
      expectAligned();
      setPhase('cycle mode and forward seek');
      atom.config.set('pulsar-tidal-clock.setLength', '17');
      publish({ cycle: 12 });
      expect(clock.span).toBe(17);
      expect(Math.abs(position() - 12)).toBeLessThan(0.1);
      expect(clock.startedAt).toBe(startedAt);
      expectAligned();
    }
    await wait(300, 'fresh sample after seek');
    {
      setPhase('backward seek and tempo change');
      publish({ cycle: 2, bpm: 138 });
      expect(clock.span).toBe(17);
      expect(Math.abs(position() - 2)).toBeLessThan(0.1);
      expectAligned();
    }
    await wait(150, 'observe backward seek');
    {
      setPhase('meter change');
      publish({ beatsPerCycle: 3 });
      expect(clock.span).toBe(17);
      expect(clock.snapshot.beatsPerCycle).toBe(3);
      expectAligned();
    }
    await wait(150, 'observe meter change');
    {
      setPhase('cycle target crossed');
      publish({ cycle: 18 });
      expect(clock.playhead.style.left).toBe('100%');
      expect(clock.span).toBe(17);
      expectAligned();
    }
    await wait(300, 'fresh sample after cycle crossing');
    {
      setPhase('timed rebase and Reset');
      atom.config.set('pulsar-tidal-clock.setLength', '05:00');
      clock.update();
      expect(clock.span).toBeCloseTo(230, 2);
      publish({ cycle: 10, beatsPerCycle: 4 });
      expect(clock.span).toBeCloseTo(230, 2);
      expect(clock.startedAt).toBe(startedAt);
      expectAligned();
    }
    await wait(150, 'observe timed rebase');
    {
      setPhase('Reset acknowledged');
      clock.resetButton.click();
      expect(clock.pending).toBeTruthy();
      publish({ cycle: 0, ack: { id: 'simulated-reset', status: 'applied', message: 'Fixture reset' } });
      expect(clock.pending).toBeNull();
      expect(clock.startedAt).toBeGreaterThan(startedAt);
      startedAt = clock.startedAt;
      span = clock.span;
      expect(span).toBeCloseTo(172.5, 2);
      expectAligned();
    }
    await wait(150, 'observe Reset');
    {
      setPhase('hidden dashboard');
      clock.setPanelVisible(false);
    }
    await wait(750, 'hidden dashboard samples');
    {
      setPhase('show and reconnect same session');
      clock.setPanelVisible(true);
      expect(clock.startedAt).toBe(startedAt);
      expect(clock.span).toBe(span);
      expectAligned();
      publish({ status: 'offline' });
      expect(clock.playhead.hidden).toBe(true);
    }
    await wait(150, 'observe offline state');
    {
      setPhase('same session online');
      publish({ status: 'online' });
      expect(clock.startedAt).toBe(startedAt);
      expect(clock.span).toBe(span);
      expectAligned();
      setPhase('stale duplicate');
      frozenSample = rawSample();
    }
    await wait(750, 'bounded prediction expires');
    { frozenPosition = position(); expectAligned(); }
    await wait(400, 'duplicate must remain frozen');
    {
      expect(position()).toBe(frozenPosition);
      expectAligned();
    }
    await wait(2200, 'synthetic bridge expiry');
    {
      setPhase('stale bridge offline');
      expect(clock.playhead.hidden).toBe(true);
      setPhase('new session');
      publish({ session: 'simulated-replacement', cycle: 0, sequence: 0 });
      expect(clock.startedAt).toBeGreaterThan(startedAt);
      expectAligned();
      const visibleFrames = frames.filter(frame => frame.visible && !frame.hidden);
      expect(visibleFrames.length).toBeGreaterThan(100);
      expect(visibleFrames.every(frame => Math.abs(frame.separationPx) <= 1)).toBe(true);
      finished = true;
      cancelAnimationFrame(frameId);
    }
  }, cleanup, () => child ? childDetails(child) : '', Math.max(60000, duration + 60000)));
});
