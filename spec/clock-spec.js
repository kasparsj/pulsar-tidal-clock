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
  let clock, dashboard, repl, fixture, validatedFixture, originalRoot, firstSequence, registration, commandId, origin, beforeLink, output = '';
  const apply = (field, value) => {
    dashboard.editButtons[field].click();
    dashboard.editorInput.value = value;
    dashboard.editorForm.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(dashboard.pending).toBeTruthy();
    commandId = dashboard.pending.id;
  };
  const setLength = value => {
    const gear = dashboard.panel.getItem().querySelector('.tidal-clock-settings-button');
    if (gear.getAttribute('aria-expanded') !== 'true') gear.click();
    dashboard.lengthInput.value = value;
    dashboard.lengthInput.dispatchEvent(new Event('input'));
    dashboard.applySettings();
    expect(atom.config.get('pulsar-tidal-clock.setLength')).toBe(value);
    gear.click();
  };
  const setSection = value => {
    const gear = dashboard.panel.getItem().querySelector('.tidal-clock-settings-button');
    if (gear.getAttribute('aria-expanded') !== 'true') gear.click();
    dashboard.sectionInput.value = String(value);
    dashboard.sectionInput.dispatchEvent(new Event('input'));
    dashboard.applySettings();
    expect(atom.config.get('pulsar-tidal-clock.cyclesPerSection')).toBe(value);
    gear.click();
  };
  const expectSection = size => expect(dashboard.values.section.textContent)
    .toBe(String(Math.floor(Math.max(0, dashboard.snapshot.cycle) / size) + 1));
  const applied = () => dashboard.snapshot?.ack?.id === commandId && dashboard.snapshot.ack.status === 'applied' && !dashboard.pending;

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
      expect(clock.dashboard?.tile).toBeFalsy();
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
      dashboard = clock.dashboard;
      const token = clock.token;
      dispatch(0);
      expect(clock.token).toBe(token);
      expect(dashboard.tile).toBeTruthy();
      expect(dashboard.session).toBe(repl.ghci);
      dispatch(2);
      expect(dashboard.panel.isVisible()).toBe(true);
      dispatch(2);
      expect(dashboard.panel.isVisible()).toBe(false);
      dispatch(2);
    }
    await waitFor(() => dashboard?.snapshot?.status === 'online', 'live clock', 10000);
    {
      firstSequence = dashboard.snapshot.sequence;
      expect(dashboard.snapshot.session.split('-')[1]).toBe(String(currentChild.pid));
      registration = path.join(fixture, 'ipc', dashboard.snapshot.session);
      expect(dashboard.snapshot.link).toBe(false);
      expect(dashboard.snapshot.beatsPerCycle).toBe(4);
      expect(fs.existsSync(registration)).toBe(true);
      expect(dashboard.rail.getAttribute('role')).toBe('slider');
      expect(dashboard.lengthInput.value).toBe('05:00');
      expect(dashboard.sectionInput.value).toBe('8');
      expect(dashboard.behaviorInput.value).toBe('passes');
      expectSection(8);
      expect(dashboard.toggle.title).toBe('Elapsed: 00:00');
      origin = dashboard.startedAt;
      repl.ghci.writeLine('setLength "0:01" >> setCyclesPerSection "8 16 8 32"');
    }
    {
      beforeLink = dashboard.snapshot.cycle;
      expect(dashboard.linkButton.textContent).toBe('Link off');
      dashboard.linkButton.click();
      commandId = dashboard.pending.id;
    }
    await waitFor(() => applied() && dashboard?.snapshot.link === true, 'Link enabled by dashboard', 10000);
    {
      expect(dashboard.linkButton.textContent).toBe('Link on');
      expect(dashboard.session).toBe(repl.ghci);
      expect(dashboard.snapshot.cycle).toBeGreaterThan(beforeLink);
      expect(dashboard.startedAt).toBe(origin);
      repl.ghci.writeLine('streamDisableLink tidal');
    }
    await waitFor(() => dashboard?.snapshot.link === false, 'direct Tidal Link disable readback', 10000);
    {
      expect(dashboard.linkButton.textContent).toBe('Link off');
      dispatch(5);
      commandId = dashboard.pending.id;
    }
    await waitFor(() => applied() && dashboard?.snapshot.link === true, 'Link enabled by command', 10000);
    {
      dashboard.linkButton.click();
      commandId = dashboard.pending.id;
    }
    await waitFor(() => applied() && dashboard?.snapshot.link === false, 'Link disabled by dashboard', 10000);
    {
      expect(dashboard.startedAt).toBe(origin);
      expect(dashboard.session).toBe(repl.ghci);
      expect(dashboard.snapshot.cycle).toBeGreaterThan(beforeLink);
      expect(path.join(fixture, 'ipc', dashboard.snapshot.session)).toBe(registration);
    }
    await waitFor(() => dashboard.lengthInput.value === '00:01', 'duration from Tidal', 5000);
    await waitFor(() => dashboard.sectionInput.value === '8 16 8 32', 'section pattern from Tidal', 5000);
    {
      expect(atom.config.get('pulsar-tidal-clock.cyclesPerSection')).toBe('8 16 8 32');
      setSection('4 12');
      repl.ghci.writeLine('setCyclesPerSection 8');
    }
    await waitFor(() => dashboard.sectionInput.value === '8', 'fixed section size from Tidal', 5000);
    await waitFor(() => dashboard?.snapshot.sequence > firstSequence, 'second live update', 3000);
    await waitFor(() => dashboard?.livePosition?.pass > 1, 'real timed set enters another pass', 5000);
    {
      const { pass, current, seconds, remainingSeconds, overtimeSeconds } = dashboard.livePosition;
      expect(dashboard.passLabel.textContent).toContain(String(pass));
      expect(current).toBeLessThan(dashboard.snapshot.cycle);
      expect(seconds).toBeLessThan(1);
      expect(railFraction(current, dashboard.span)).toBeLessThan(1);
      expect(remainingSeconds).toBeGreaterThan(0);
      expect(overtimeSeconds).toBe(0);
      expect(dashboard.startedAt).toBe(origin);
      expect(dashboard.pending).toBe(null);

      const gear = dashboard.panel.getItem().querySelector('.tidal-clock-settings-button');
      if (gear.getAttribute('aria-expanded') !== 'true') gear.click();
      dashboard.behaviorInput.value = 'overtime';
      dashboard.behaviorInput.dispatchEvent(new Event('change'));
      dashboard.applySettings();
      expect(atom.config.get('pulsar-tidal-clock.endBehavior')).toBe('overtime');
      gear.click();
    }
    await waitFor(() => dashboard?.livePosition?.seconds > 1, 'real timed set reaches overtime', 5000);
    {
      expect(railFraction(dashboard.livePosition.current, dashboard.span)).toBe(1);
      expect(dashboard.livePosition.remainingSeconds).toBe(0);
      expect(dashboard.livePosition.overtimeSeconds).toBeGreaterThan(0);
      expect(dashboard.startedAt).toBe(origin);
      expect(dashboard.pending).toBe(null);
      expect(dashboard.hushButton.disabled).toBe(false);
      setLength('05:00');
    }
    let previewCycle;
    {
      document.getElementById('jasmine-content').appendChild(atom.views.getView(atom.workspace));
      const rect = dashboard.rail.getBoundingClientRect();
      expect(rect.width).toBeGreaterThan(0);
      const clientX = rect.left + rect.width / 2;
      dashboard.rail.dispatchEvent(new MouseEvent('mousemove', { clientX }));
      previewCycle = Number(dashboard.hoverLabel.textContent.split('Cycle ')[1]);
      expect(previewCycle).toBeGreaterThan(0);
      dashboard.rail.dispatchEvent(new MouseEvent('click', { clientX }));
      commandId = dashboard.pending.id;
    }
    await waitFor(() => applied(), 'real timed bar seek acknowledgement', 13000);
    {
      expect(Math.abs(dashboard.snapshot.cycle - previewCycle)).toBeLessThan(2);
      expect(parseFloat(dashboard.playhead.style.left)).toBeGreaterThan(45);
      expect(dashboard.startedAt).toBe(origin);
      apply('bpm', '128');
    }
    await waitFor(() => applied(), 'real Tidal BPM acknowledgement', 13000);
    {
      expect(Number(dashboard.values.bpm.textContent)).toBe(128);
      expect(dashboard.startedAt).toBe(origin);
      repl.ghci.writeLine('streamGetBPM tidal >>= \\b -> putStrLn ("TEST_BPM " ++ show (realToFrac b :: Double))');
      // Submit the next command immediately after the terminal ack, with no UI delay.
      apply('cycle', '160');
    }
    await waitFor(() => output.includes('TEST_BPM 128.0'), 'independent GHCi BPM sample', 5000);
    await waitFor(() => applied(), 'real Tidal seek acknowledgement', 13000);
    {
      expect(dashboard.snapshot.cycle).toBeGreaterThan(159);
      expect(dashboard.snapshot.cycle).toBeLessThan(162);
      expectSection(8);
      expect(dashboard.startedAt).toBe(origin);
      expect(dashboard.livePosition.seconds).toBeGreaterThan(298);
      expect(performance.now() - origin).toBeLessThan(60000);
      repl.ghci.writeLine('setLength 200');
    }
    await waitFor(() => dashboard?.span === 200, 'cycle length from Tidal', 5000);
    {
      expect(atom.config.get('pulsar-tidal-clock.setLength')).toBe('200');
      expect(dashboard.behaviorInput.value).toBe('overtime');
      expect(dashboard.rail.getAttribute('role')).toBe('slider');
      expect(dashboard.suffixes.cycle.textContent).toBe('/ 200');
      expect(railFraction(dashboard.livePosition.current, dashboard.span)).toBeGreaterThan(0.79);
      expect(railFraction(dashboard.livePosition.current, dashboard.span)).toBeLessThan(0.82);
      expect(dashboard.livePosition.totalSeconds).toBe(375);
      expectSection(8);
      setSection(16);
      expectSection(16);
      expect(dashboard.pending).toBe(null);
      expect(dashboard.startedAt).toBe(origin);
      repl.ghci.writeLine('streamGetNow tidal >>= \\c -> putStrLn ("TEST_CYCLE " ++ show (realToFrac c :: Double))');
    }
    await waitFor(() => /TEST_CYCLE [\d.]+/.test(output), 'independent GHCi cycle sample', 5000);
    {
      const realCycle = Number(/TEST_CYCLE ([\d.]+)/.exec(output)[1]);
      expect(realCycle).toBeGreaterThan(159);
      expect(realCycle).toBeLessThan(164);
    }
    await waitFor(() => dashboard?.snapshot?.cycle > 160.1, 'sample in current section before adjacent seek', 5000);
    {
      const next = dashboard.panel.getItem().querySelector('[aria-label="Next section"]');
      expect(next.disabled).toBe(false);
      next.click();
      expect(dashboard.pending).toBeTruthy();
      commandId = dashboard.pending.id;
    }
    await waitFor(() => applied(), 'real adjacent-section seek acknowledgement', 13000);
    {
      expect(parseFloat(dashboard.playhead.style.left)).toBeGreaterThan(87);
      expect(dashboard.snapshot.cycle).toBeGreaterThan(175);
      expect(dashboard.snapshot.cycle).toBeLessThan(178);
      expectSection(16);
      expect(dashboard.startedAt).toBe(origin);
      dashboard.rail.dispatchEvent(new KeyboardEvent('keydown', { key: 'End' }));
      expect(dashboard.pending).toBeTruthy();
      commandId = dashboard.pending.id;
    }
    await waitFor(() => applied(), 'real cycle rail endpoint seek acknowledgement', 13000);
    await waitFor(() => dashboard?.snapshot?.cycle > 200, 'real cycle set continues into overtime', 5000);
    {
      expect(railFraction(dashboard.livePosition.current, dashboard.span)).toBe(1);
      expect(dashboard.livePosition.remainingSeconds).toBe(0);
      expect(dashboard.livePosition.overtimeSeconds).toBeGreaterThan(0);
      expectSection(16);
      expect(dashboard.startedAt).toBe(origin);
      apply('position', '01:00');
    }
    await waitFor(() => applied(), 'musical time seek acknowledgement', 13000);
    {
      expect(dashboard.snapshot.cycle).toBeGreaterThan(31.9);
      expect(dashboard.snapshot.cycle).toBeLessThan(34);
      expect(dashboard.startedAt).toBe(origin);
      expect(dashboard.livePosition.remainingSeconds).toBeGreaterThan(310);
      dashboard.hushButton.click();
      expect(dashboard.pending).toBeTruthy();
      commandId = dashboard.pending.id;
    }
    await waitFor(() => applied(), 'real Tidal Hush acknowledgement', 13000);
    {
      expect(dashboard.startedAt).toBe(origin);
      setLength('05:00');
      expect(dashboard.startedAt).toBe(origin);
      dashboard.resetButton.click();
      expect(dashboard.pending).toBeTruthy();
      commandId = dashboard.pending.id;
    }
    await waitFor(() => applied(), 'real dashboard Reset acknowledgement', 13000);
    {
      expect(dashboard.startedAt).toBeGreaterThan(origin);
      expect(dashboard.livePosition.seconds).toBeLessThan(2);
      expect(dashboard.snapshot.cycle).toBeLessThan(2);
      expect(dashboard.values.section.textContent).toBe('1');
      origin = dashboard.startedAt;
      dispatch(1);
      expect(clock.dashboard?.tile).toBeFalsy();
      expect(clock.dashboard?.panel).toBeFalsy();
      repl.ghci.writeLine('streamGetNow tidal >>= print >> putStrLn "TEST_STILL_LIVE"');
    }
    await waitFor(() => !fs.existsSync(registration), 'bridge registration cleanup', 5000);
    await waitFor(() => output.includes('TEST_STILL_LIVE'), 'stream after stop', 5000);
    dispatch(0);
    await waitFor(() => clock.dashboard?.snapshot?.status === 'online', 'restarted clock', 10000);
    dashboard = clock.dashboard;
    {
      expect(path.join(fixture, 'ipc', dashboard.snapshot.session)).not.toBe(registration);
      expect(dashboard.startedAt).toBeGreaterThan(origin);
      expect(dashboard.toggle.title).toBe('Elapsed: 00:00');
      expect(dashboard.lengthInput.value).toBe('05:00');
      expect(dashboard.sectionInput.value).toBe('16');
      expect(dashboard.behaviorInput.value).toBe('overtime');
      expectSection(16);
    }
    await shutdownChild(currentChild);
    await waitFor(() => !clock.timer && !clock.dashboard?.tile && !clock.dashboard?.panel, 'cleanup after session exit', 5000);
    {
      expect(clock.dashboard).toBe(null);
      dispatch(3);
      expect(atom.config.get('pulsar-tidal-clock.startOnBoot')).toBe(true);
      startOwned();
    }
    await waitFor(() => clock.dashboard?.snapshot?.status === 'online', 'automatic clock on boot', 15000);
    {
      dispatch(1);
      expect(clock.dashboard).toBe(null);
    }
    await delay(1100);
    {
      expect(clock.dashboard).toBe(null);
    }
    await shutdownChild(currentChild);
    startOwned();
    await waitFor(() => clock.dashboard?.session === repl.ghci && clock.dashboard?.snapshot?.status === 'online', 'automatic clock on reboot', 15000);
    {
      dispatch(4);
      expect(atom.config.get('pulsar-tidal-clock.startOnBoot')).toBe(false);
      expect(clock.dashboard.session).toBe(repl.ghci);
    }
    await shutdownChild(currentChild);
    { output = ''; startOwned(); }
    await waitFor(() => output.includes('TEST_STREAM_READY'), 'silent boot after removal', 15000);
    await delay(1100);
    expect(clock.dashboard).toBe(null);
  }, cleanup, () => [...ownedChildren].map(childDetails).join('\n'), 600000));
});
