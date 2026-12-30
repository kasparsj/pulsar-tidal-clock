'use strict';
const { railFraction } = require('../lib/position');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { trackChild, childDetails, shutdownChild, delay, waitFor, within, fixtureSpec } = require('../test/ghci-shutdown');
const menu = require('../menus/tidal-clock.json').menu[0].submenu[0].submenu;
const shellQuote = value => "'" + value.replace(/'/g, "'\\''") + "'";

describe('Tidal Clock with a local, silent GHCi stream', () => {
  const dispatch = index => atom.commands.dispatch(atom.views.getView(atom.workspace), menu[index].command);
  const ownedChildren = new Set();
  let currentChild;
  let clock, repl, fixture, validatedFixture, originalRoot, firstSequence, registration, commandId, origin, beforeLink, output = '';
  const apply = (field, value) => {
    clock.editButtons[field].click();
    clock.editorInput.value = value;
    clock.editorForm.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(clock.pending).toBeTruthy();
    commandId = clock.pending.id;
  };
  const setLength = value => {
    const gear = clock.panel.getItem().querySelector('.tidal-clock-settings-button');
    if (gear.getAttribute('aria-expanded') !== 'true') gear.click();
    clock.lengthInput.value = value;
    clock.lengthInput.dispatchEvent(new Event('input'));
    clock.applySettings();
    expect(atom.config.get('pulsar-tidal-clock.setLength')).toBe(value);
    gear.click();
  };
  const setSection = value => {
    const gear = clock.panel.getItem().querySelector('.tidal-clock-settings-button');
    if (gear.getAttribute('aria-expanded') !== 'true') gear.click();
    clock.sectionInput.value = String(value);
    clock.sectionInput.dispatchEvent(new Event('input'));
    clock.applySettings();
    expect(atom.config.get('pulsar-tidal-clock.cyclesPerSection')).toBe(value);
    gear.click();
  };
  const expectSection = size => expect(clock.values.section.textContent)
    .toBe(String(Math.floor(Math.max(0, clock.snapshot.cycle) / size) + 1));
  const applied = () => clock.snapshot?.ack?.id === commandId && clock.snapshot.ack.status === 'applied' && !clock.pending;

  function setup() {
    // The activated package and the specs can have separate JS contexts.
    // Configure the IPC root at process launch, before either context exists.
    fixture = process.env.TIDAL_CLOCK_INTEGRATION_FIXTURE;
    originalRoot = process.env.TIDAL_PULSAR_CLOCK_DIR;
    if (!fixture || !path.basename(fixture).startsWith('tidal-clock-integration-') ||
        fs.realpathSync(path.dirname(fixture)) !== fs.realpathSync(os.tmpdir()) ||
        !fs.lstatSync(fixture).isDirectory() || fs.readdirSync(fixture).length !== 0 ||
        !originalRoot || path.resolve(originalRoot) !== path.join(fixture, 'ipc')) {
      throw new Error('Integration requires a fresh dedicated temporary fixture and TIDAL_PULSAR_CLOCK_DIR at launch');
    }
    validatedFixture = true;
    const ghci = process.env.TIDAL_CLOCK_TEST_GHCI || execFileSync('/usr/bin/which', ['ghci'], { encoding: 'utf8' }).trim();
    const ghcPkg = execFileSync('/usr/bin/which', ['ghc-pkg'], { encoding: 'utf8' }).trim();
    fs.writeFileSync(path.join(fixture, 'ghci'), `#!/bin/sh\nexec /usr/bin/sandbox-exec -p '(version 1)(allow default)(deny network*)' ${shellQuote(ghci)} -ignore-dot-ghci "$@"\n`, { mode: 0o700 });
    fs.symlinkSync(ghcPkg, path.join(fixture, 'ghc-pkg'));
  }

  function startOwned() {
    const previous = repl.ghci;
    try {
      repl.start();
    } finally {
      const started = repl.ghci;
      if (started && started !== previous) {
        currentChild = trackChild(started.process);
        ownedChildren.add(currentChild);
        started.on('stdout', data => { output += data; });
        started.on('stderr', data => console.log(data));
      }
    }
  }

  async function cleanup() {
    try {
      if (clock) clock.stop();
      atom.views.getView(atom.workspace).remove();
    } finally {
      // Only the processes explicitly started by this fixture are eligible
      // for shutdown; never consult a possibly replaced selected REPL here.
      const children = [...ownedChildren];
      const results = await Promise.allSettled(children.map(child => shutdownChild(child)));
      if (validatedFixture && children.every(child => child.result)) fs.rmSync(fixture, { recursive: true, force: true });
      if (originalRoot === undefined) delete process.env.TIDAL_PULSAR_CLOCK_DIR;
      else process.env.TIDAL_PULSAR_CLOCK_DIR = originalRoot;
      const failures = results.filter(result => result.status === 'rejected');
      if (failures.length) throw new Error(failures.map(result => result.reason.stack || result.reason.message).join('\n'));
    }
  }

  it('starts on demand, changes real BPM and cycle, stops and restarts, tears down on GHCi exit', () => fixtureSpec(async () => {
    jasmine.useRealClock();
    setup();
    await within(atom.packages.activatePackage('status-bar'), 'status bar activation', 15000);
    const clockPackage = await within(atom.packages.activatePackage(path.resolve(__dirname, '..')), 'Clock activation', 15000);
    clock = clockPackage.mainModule;
    {
      dispatch(0);
      expect(clock.timer).toBeFalsy();
      expect(clock.tile).toBeFalsy();
    }
    {
      const sibling = path.resolve(__dirname, '../../tidalcycles');
      const pkg = atom.packages.loadPackage(fs.existsSync(path.join(sibling, 'package.json'))
        ? sibling : path.join(os.homedir(), '.pulsar/packages/tidalcycles'));
      atom.config.set('tidalcycles.bootTidalPath', path.join(__dirname, 'BootTidal.hs'));
      atom.config.set('tidalcycles.ghciPath', path.join(fixture, 'ghci'));
      atom.config.set('tidalcycles.ghciWorkingDirectory', fixture);
      atom.config.set('tidalcycles.interpreter', 'default');
      atom.config.set('tidalcycles.superDirt.autostart', false);
      atom.config.set('tidalcycles.eventHighlighting.enable', false);
      atom.config.set('tidalcycles.oscEval.enable', false);
      const ready = atom.packages.activatePackage(pkg.name);
      pkg.activateNow();
      await within(ready, 'TidalCycles package activation', 15000);
      repl = pkg.mainModule.repl;
      startOwned();
    }
    await waitFor(() => output.includes('TEST_STREAM_READY'), 'silent Tidal stream', 15000);
    {
      expect(clock.timer).toBeFalsy();
      dispatch(0);
      const token = clock.token;
      dispatch(0);
      expect(clock.token).toBe(token);
      expect(clock.tile).toBeTruthy();
      expect(clock.session).toBe(repl.ghci);
      dispatch(2);
      expect(clock.panel.isVisible()).toBe(true);
      dispatch(2);
      expect(clock.panel.isVisible()).toBe(false);
      dispatch(2);
    }
    await waitFor(() => clock.snapshot?.status === 'online', 'live clock', 10000);
    {
      firstSequence = clock.snapshot.sequence;
      expect(clock.snapshot.session.split('-')[1]).toBe(String(currentChild.pid));
      registration = path.join(fixture, 'ipc', clock.snapshot.session);
      expect(clock.snapshot.link).toBe(false);
      expect(clock.snapshot.beatsPerCycle).toBe(4);
      expect(fs.existsSync(registration)).toBe(true);
      expect(clock.rail.getAttribute('role')).toBe('slider');
      expect(clock.lengthInput.value).toBe('05:00');
      expect(clock.sectionInput.value).toBe('8');
      expect(clock.behaviorInput.value).toBe('passes');
      expectSection(8);
      expect(clock.toggle.title).toBe('Elapsed: 00:00');
      origin = clock.startedAt;
      repl.ghci.writeLine('setLength "0:01" >> setCyclesPerSection "8 16 8 32"');
    }
    {
      beforeLink = clock.snapshot.cycle;
      expect(clock.linkButton.textContent).toBe('Link off');
      clock.linkButton.click();
      commandId = clock.pending.id;
    }
    await waitFor(() => applied() && clock.snapshot.link === true, 'Link enabled by dashboard', 10000);
    {
      expect(clock.linkButton.textContent).toBe('Link on');
      expect(clock.session).toBe(repl.ghci);
      expect(clock.snapshot.cycle).toBeGreaterThan(beforeLink);
      expect(clock.startedAt).toBe(origin);
      repl.ghci.writeLine('streamDisableLink tidal');
    }
    await waitFor(() => clock.snapshot.link === false, 'direct Tidal Link disable readback', 10000);
    {
      expect(clock.linkButton.textContent).toBe('Link off');
      dispatch(5);
      commandId = clock.pending.id;
    }
    await waitFor(() => applied() && clock.snapshot.link === true, 'Link enabled by command', 10000);
    {
      clock.linkButton.click();
      commandId = clock.pending.id;
    }
    await waitFor(() => applied() && clock.snapshot.link === false, 'Link disabled by dashboard', 10000);
    {
      expect(clock.startedAt).toBe(origin);
      expect(clock.session).toBe(repl.ghci);
      expect(clock.snapshot.cycle).toBeGreaterThan(beforeLink);
      expect(path.join(fixture, 'ipc', clock.snapshot.session)).toBe(registration);
    }
    await waitFor(() => clock.lengthInput.value === '00:01', 'duration from Tidal', 5000);
    await waitFor(() => clock.sectionInput.value === '8 16 8 32', 'section pattern from Tidal', 5000);
    {
      expect(atom.config.get('pulsar-tidal-clock.cyclesPerSection')).toBe('8 16 8 32');
      setSection('4 12');
      repl.ghci.writeLine('setCyclesPerSection 8');
    }
    await waitFor(() => clock.sectionInput.value === '8', 'fixed section size from Tidal', 5000);
    await waitFor(() => clock.snapshot.sequence > firstSequence, 'second live update', 3000);
    await waitFor(() => clock.livePosition?.pass > 1, 'real timed set enters another pass', 5000);
    {
      const { pass, current, seconds, progress, remainingSeconds, overtimeSeconds } = clock.livePosition;
      expect(clock.passLabel.textContent).toContain(String(pass));
      expect(current).toBeLessThan(clock.snapshot.cycle);
      expect(seconds).toBeLessThan(1);
      expect(progress).toBeLessThan(1);
      expect(remainingSeconds).toBeGreaterThan(0);
      expect(overtimeSeconds).toBe(0);
      expect(clock.startedAt).toBe(origin);
      expect(clock.pending).toBe(null);

      const gear = clock.panel.getItem().querySelector('.tidal-clock-settings-button');
      if (gear.getAttribute('aria-expanded') !== 'true') gear.click();
      clock.behaviorInput.value = 'overtime';
      clock.behaviorInput.dispatchEvent(new Event('change'));
      clock.applySettings();
      expect(atom.config.get('pulsar-tidal-clock.endBehavior')).toBe('overtime');
      gear.click();
    }
    await waitFor(() => clock.livePosition?.seconds > 1, 'real timed set reaches overtime', 5000);
    {
      expect(railFraction(clock.livePosition.current, clock.span)).toBe(1);
      expect(clock.livePosition.remainingSeconds).toBe(0);
      expect(clock.livePosition.overtimeSeconds).toBeGreaterThan(0);
      expect(clock.startedAt).toBe(origin);
      expect(clock.pending).toBe(null);
      expect(clock.hushButton.disabled).toBe(false);
      setLength('05:00');
    }
    let previewCycle;
    {
      document.getElementById('jasmine-content').appendChild(atom.views.getView(atom.workspace));
      const rect = clock.rail.getBoundingClientRect();
      expect(rect.width).toBeGreaterThan(0);
      const clientX = rect.left + rect.width / 2;
      clock.rail.dispatchEvent(new MouseEvent('mousemove', { clientX }));
      previewCycle = Number(clock.hoverLabel.textContent.split('Cycle ')[1]);
      expect(previewCycle).toBeGreaterThan(0);
      clock.rail.dispatchEvent(new MouseEvent('click', { clientX }));
      commandId = clock.pending.id;
    }
    await waitFor(() => applied(), 'real timed bar seek acknowledgement', 13000);
    {
      expect(Math.abs(clock.snapshot.cycle - previewCycle)).toBeLessThan(2);
      expect(parseFloat(clock.playhead.style.left)).toBeGreaterThan(45);
      expect(clock.startedAt).toBe(origin);
      apply('bpm', '128');
    }
    await waitFor(() => applied(), 'real Tidal BPM acknowledgement', 13000);
    {
      expect(Number(clock.values.bpm.textContent)).toBe(128);
      expect(clock.startedAt).toBe(origin);
      repl.ghci.writeLine('streamGetBPM tidal >>= \\b -> putStrLn ("TEST_BPM " ++ show (realToFrac b :: Double))');
      // Submit the next command immediately after the terminal ack, with no UI delay.
      apply('cycle', '160');
    }
    await waitFor(() => output.includes('TEST_BPM 128.0'), 'independent GHCi BPM sample', 5000);
    await waitFor(() => applied(), 'real Tidal seek acknowledgement', 13000);
    {
      expect(clock.snapshot.cycle).toBeGreaterThan(159);
      expect(clock.snapshot.cycle).toBeLessThan(162);
      expectSection(8);
      expect(clock.startedAt).toBe(origin);
      expect(clock.livePosition.seconds).toBeGreaterThan(298);
      expect(performance.now() - origin).toBeLessThan(60000);
      repl.ghci.writeLine('setLength 200');
    }
    await waitFor(() => clock.span === 200, 'cycle length from Tidal', 5000);
    {
      expect(atom.config.get('pulsar-tidal-clock.setLength')).toBe('200');
      expect(clock.behaviorInput.value).toBe('overtime');
      expect(clock.rail.getAttribute('role')).toBe('slider');
      expect(clock.suffixes.cycle.textContent).toBe('/ 200');
      expect(railFraction(clock.livePosition.current, clock.span)).toBeGreaterThan(0.79);
      expect(railFraction(clock.livePosition.current, clock.span)).toBeLessThan(0.82);
      expect(clock.livePosition.totalSeconds).toBe(375);
      expectSection(8);
      setSection(16);
      expectSection(16);
      expect(clock.pending).toBe(null);
      expect(clock.startedAt).toBe(origin);
      repl.ghci.writeLine('streamGetNow tidal >>= \\c -> putStrLn ("TEST_CYCLE " ++ show (realToFrac c :: Double))');
    }
    await waitFor(() => /TEST_CYCLE [\d.]+/.test(output), 'independent GHCi cycle sample', 5000);
    {
      const realCycle = Number(/TEST_CYCLE ([\d.]+)/.exec(output)[1]);
      expect(realCycle).toBeGreaterThan(159);
      expect(realCycle).toBeLessThan(164);
    }
    await waitFor(() => clock.snapshot?.cycle > 160.1, 'sample in current section before adjacent seek', 5000);
    {
      const next = clock.panel.getItem().querySelector('[aria-label="Next section"]');
      expect(next.disabled).toBe(false);
      next.click();
      expect(clock.pending).toBeTruthy();
      commandId = clock.pending.id;
    }
    await waitFor(() => applied(), 'real adjacent-section seek acknowledgement', 13000);
    {
      expect(parseFloat(clock.playhead.style.left)).toBeGreaterThan(87);
      expect(clock.snapshot.cycle).toBeGreaterThan(175);
      expect(clock.snapshot.cycle).toBeLessThan(178);
      expectSection(16);
      expect(clock.startedAt).toBe(origin);
      clock.rail.dispatchEvent(new KeyboardEvent('keydown', { key: 'End' }));
      expect(clock.pending).toBeTruthy();
      commandId = clock.pending.id;
    }
    await waitFor(() => applied(), 'real cycle rail endpoint seek acknowledgement', 13000);
    await waitFor(() => clock.snapshot?.cycle > 200, 'real cycle set continues into overtime', 5000);
    {
      expect(railFraction(clock.livePosition.current, clock.span)).toBe(1);
      expect(clock.livePosition.remainingSeconds).toBe(0);
      expect(clock.livePosition.overtimeSeconds).toBeGreaterThan(0);
      expectSection(16);
      expect(clock.startedAt).toBe(origin);
      apply('position', '01:00');
    }
    await waitFor(() => applied(), 'musical time seek acknowledgement', 13000);
    {
      expect(clock.snapshot.cycle).toBeGreaterThan(31.9);
      expect(clock.snapshot.cycle).toBeLessThan(34);
      expect(clock.startedAt).toBe(origin);
      expect(clock.livePosition.remainingSeconds).toBeGreaterThan(310);
      clock.hushButton.click();
      expect(clock.pending).toBeTruthy();
      commandId = clock.pending.id;
    }
    await waitFor(() => applied(), 'real Tidal Hush acknowledgement', 13000);
    {
      expect(clock.startedAt).toBe(origin);
      setLength('05:00');
      expect(clock.startedAt).toBe(origin);
      clock.resetButton.click();
      expect(clock.pending).toBeTruthy();
      commandId = clock.pending.id;
    }
    await waitFor(() => applied(), 'real dashboard Reset acknowledgement', 13000);
    {
      expect(clock.startedAt).toBeGreaterThan(origin);
      expect(clock.livePosition.seconds).toBeLessThan(2);
      expect(clock.snapshot.cycle).toBeLessThan(2);
      expect(clock.values.section.textContent).toBe('1');
      origin = clock.startedAt;
      dispatch(1);
      expect(clock.tile).toBeFalsy();
      expect(clock.panel).toBeFalsy();
      repl.ghci.writeLine('streamGetNow tidal >>= print >> putStrLn "TEST_STILL_LIVE"');
    }
    await waitFor(() => !fs.existsSync(registration), 'bridge registration cleanup', 5000);
    await waitFor(() => output.includes('TEST_STILL_LIVE'), 'stream after stop', 5000);
    dispatch(0);
    await waitFor(() => clock.snapshot?.status === 'online', 'restarted clock', 10000);
    {
      expect(path.join(fixture, 'ipc', clock.snapshot.session)).not.toBe(registration);
      expect(clock.startedAt).toBeGreaterThan(origin);
      expect(clock.toggle.title).toBe('Elapsed: 00:00');
      expect(clock.lengthInput.value).toBe('05:00');
      expect(clock.sectionInput.value).toBe('16');
      expect(clock.behaviorInput.value).toBe('overtime');
      expectSection(16);
    }
    await shutdownChild(currentChild);
    await waitFor(() => !clock.timer && !clock.tile && !clock.panel, 'cleanup after session exit', 5000);
    {
      expect(clock.session).toBe(null);
      expect(clock.bridge).toBe(null);
      dispatch(3);
      expect(atom.config.get('pulsar-tidal-clock.startOnBoot')).toBe(true);
      startOwned();
    }
    await waitFor(() => clock.snapshot?.status === 'online', 'automatic clock on boot', 15000);
    {
      dispatch(1);
      expect(clock.session).toBe(null);
    }
    await delay(1100);
    {
      expect(clock.session).toBe(null);
    }
    await shutdownChild(currentChild);
    startOwned();
    await waitFor(() => clock.session === repl.ghci && clock.snapshot?.status === 'online', 'automatic clock on reboot', 15000);
    {
      dispatch(4);
      expect(atom.config.get('pulsar-tidal-clock.startOnBoot')).toBe(false);
      expect(clock.session).toBe(repl.ghci);
    }
    await shutdownChild(currentChild);
    { output = ''; startOwned(); }
    await waitFor(() => output.includes('TEST_STREAM_READY'), 'silent boot after removal', 15000);
    await delay(1100);
    expect(clock.session).toBe(null);
  }, cleanup, () => [...ownedChildren].map(childDetails).join('\n'), 600000));
});
