'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const menu = require('../menus/tidal-clock.json').menu[0].submenu[0].submenu;
const shellQuote = value => "'" + value.replace(/'/g, "'\\''") + "'";

describe('Tidal Clock with a local, silent GHCi stream', () => {
  const dispatch = index => atom.commands.dispatch(atom.views.getView(atom.workspace), menu[index].command);
  let clock, repl, fixture, originalRoot, firstSequence, registration, commandId, origin, output = '';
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

  beforeEach(() => {
    fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'tidal-clock-integration-'));
    originalRoot = process.env.TIDAL_PULSAR_CLOCK_DIR;
    process.env.TIDAL_PULSAR_CLOCK_DIR = path.join(fixture, 'ipc');
    const ghci = process.env.TIDAL_CLOCK_TEST_GHCI || execFileSync('/usr/bin/which', ['ghci'], { encoding: 'utf8' }).trim();
    const ghcPkg = execFileSync('/usr/bin/which', ['ghc-pkg'], { encoding: 'utf8' }).trim();
    fs.writeFileSync(path.join(fixture, 'ghci'), `#!/bin/sh\nexec ${shellQuote(ghci)} -ignore-dot-ghci "$@"\n`, { mode: 0o700 });
    fs.symlinkSync(ghcPkg, path.join(fixture, 'ghc-pkg'));
  });

  afterEach(() => {
    if (clock) clock.stop();
    atom.views.getView(atom.workspace).remove();
    const child = repl?.ghci?.process;
    if (child && child.exitCode === null && child.signalCode === null) {
      repl.ghci.writeLine(':quit');
      waitsFor(() => child.exitCode !== null || child.signalCode !== null, 'test GHCi exit', 5000);
    }
    runs(() => {
      if (!child || child.exitCode !== null || child.signalCode !== null) fs.rmSync(fixture, { recursive: true, force: true });
      if (originalRoot === undefined) delete process.env.TIDAL_PULSAR_CLOCK_DIR;
      else process.env.TIDAL_PULSAR_CLOCK_DIR = originalRoot;
    });
  });

  it('starts on demand, changes real BPM and cycle, stops and restarts, tears down on GHCi exit', () => {
    jasmine.useRealClock();
    waitsForPromise(() => atom.packages.activatePackage('status-bar'));
    waitsForPromise(() => atom.packages.activatePackage(path.resolve(__dirname, '..')).then(pkg => { clock = pkg.mainModule; }));
    runs(() => {
      dispatch(0);
      expect(clock.timer).toBeFalsy();
      expect(clock.tile).toBeFalsy();
    });
    waitsForPromise(() => {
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
      return ready.then(() => {
        repl = pkg.mainModule.repl;
        repl.start();
        repl.ghci.on('stdout', data => { output += data; });
        repl.ghci.on('stderr', data => console.log(data));
      });
    });
    waitsFor(() => output.includes('TEST_STREAM_READY'), 'silent Tidal stream', 15000);
    runs(() => {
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
    });
    waitsFor(() => clock.snapshot?.status === 'online', 'live clock', 10000);
    runs(() => {
      firstSequence = clock.snapshot.sequence;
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
    });
    waitsFor(() => clock.lengthInput.value === '00:01', 'duration from Tidal', 5000);
    waitsFor(() => clock.sectionInput.value === '8 16 8 32', 'section pattern from Tidal', 5000);
    runs(() => {
      expect(atom.config.get('pulsar-tidal-clock.cyclesPerSection')).toBe('8 16 8 32');
      setSection('4 12');
      repl.ghci.writeLine('setCyclesPerSection 8');
    });
    waitsFor(() => clock.sectionInput.value === '8', 'fixed section size from Tidal', 5000);
    waitsFor(() => clock.snapshot.sequence > firstSequence, 'second live update', 3000);
    waitsFor(() => clock.livePosition?.pass > 1, 'real timed set enters another pass', 5000);
    runs(() => {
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
    });
    waitsFor(() => clock.livePosition?.seconds > 1, 'real timed set reaches overtime', 5000);
    runs(() => {
      expect(clock.livePosition.progress).toBe(1);
      expect(clock.livePosition.remainingSeconds).toBe(0);
      expect(clock.livePosition.overtimeSeconds).toBeGreaterThan(0);
      expect(clock.startedAt).toBe(origin);
      expect(clock.pending).toBe(null);
      expect(clock.hushButton.disabled).toBe(false);
      setLength('05:00');
    });
    let previewCycle;
    runs(() => {
      document.getElementById('jasmine-content').appendChild(atom.views.getView(atom.workspace));
      const rect = clock.rail.getBoundingClientRect();
      expect(rect.width).toBeGreaterThan(0);
      const clientX = rect.left + rect.width / 2;
      clock.rail.dispatchEvent(new MouseEvent('mousemove', { clientX }));
      previewCycle = Number(clock.hoverLabel.textContent.split('Cycle ')[1]);
      expect(previewCycle).toBeGreaterThan(0);
      clock.rail.dispatchEvent(new MouseEvent('click', { clientX }));
      commandId = clock.pending.id;
    });
    waitsFor(() => applied(), 'real timed bar seek acknowledgement', 13000);
    runs(() => {
      expect(Math.abs(clock.snapshot.cycle - previewCycle)).toBeLessThan(2);
      expect(parseFloat(clock.playhead.style.left)).toBeGreaterThan(45);
      expect(clock.startedAt).toBe(origin);
      apply('bpm', '128');
    });
    waitsFor(() => applied(), 'real Tidal BPM acknowledgement', 13000);
    runs(() => {
      expect(Number(clock.values.bpm.textContent)).toBe(128);
      expect(clock.startedAt).toBe(origin);
      repl.ghci.writeLine('streamGetBPM tidal >>= \\b -> putStrLn ("TEST_BPM " ++ show (realToFrac b :: Double))');
      // Submit the next command immediately after the terminal ack, with no UI delay.
      apply('cycle', '160');
    });
    waitsFor(() => output.includes('TEST_BPM 128.0'), 'independent GHCi BPM sample', 5000);
    waitsFor(() => applied(), 'real Tidal seek acknowledgement', 13000);
    runs(() => {
      expect(clock.snapshot.cycle).toBeGreaterThan(159);
      expect(clock.snapshot.cycle).toBeLessThan(162);
      expectSection(8);
      expect(clock.startedAt).toBe(origin);
      expect(clock.livePosition.seconds).toBeGreaterThan(298);
      expect(performance.now() - origin).toBeLessThan(60000);
      repl.ghci.writeLine('setLength "200"');
    });
    waitsFor(() => clock.span === 200, 'cycle length from Tidal', 5000);
    runs(() => {
      expect(atom.config.get('pulsar-tidal-clock.setLength')).toBe('200');
      expect(clock.behaviorInput.value).toBe('overtime');
      expect(clock.rail.getAttribute('role')).toBe('slider');
      expect(clock.suffixes.cycle.textContent).toBe('/ 200');
      expect(clock.livePosition.progress).toBeGreaterThan(0.79);
      expect(clock.livePosition.progress).toBeLessThan(0.82);
      expect(clock.livePosition.totalSeconds).toBe(375);
      expectSection(8);
      setSection(16);
      expectSection(16);
      expect(clock.pending).toBe(null);
      expect(clock.startedAt).toBe(origin);
      repl.ghci.writeLine('streamGetnow tidal >>= \\c -> putStrLn ("TEST_CYCLE " ++ show (realToFrac c :: Double))');
    });
    waitsFor(() => /TEST_CYCLE [\d.]+/.test(output), 'independent GHCi cycle sample', 5000);
    runs(() => {
      const realCycle = Number(/TEST_CYCLE ([\d.]+)/.exec(output)[1]);
      expect(realCycle).toBeGreaterThan(159);
      expect(realCycle).toBeLessThan(164);
    });
    waitsFor(() => clock.snapshot?.cycle > 160.1, 'sample in current section before adjacent seek', 5000);
    runs(() => {
      const next = clock.panel.getItem().querySelector('[aria-label="Next section"]');
      expect(next.disabled).toBe(false);
      next.click();
      expect(clock.pending).toBeTruthy();
      commandId = clock.pending.id;
    });
    waitsFor(() => applied(), 'real adjacent-section seek acknowledgement', 13000);
    runs(() => {
      expect(parseFloat(clock.playhead.style.left)).toBeGreaterThan(87);
      expect(clock.snapshot.cycle).toBeGreaterThan(175);
      expect(clock.snapshot.cycle).toBeLessThan(178);
      expectSection(16);
      expect(clock.startedAt).toBe(origin);
      clock.rail.dispatchEvent(new KeyboardEvent('keydown', { key: 'End' }));
      expect(clock.pending).toBeTruthy();
      commandId = clock.pending.id;
    });
    waitsFor(() => applied(), 'real cycle rail endpoint seek acknowledgement', 13000);
    waitsFor(() => clock.snapshot?.cycle > 200, 'real cycle set continues into overtime', 5000);
    runs(() => {
      expect(clock.livePosition.progress).toBe(1);
      expect(clock.livePosition.remainingSeconds).toBe(0);
      expect(clock.livePosition.overtimeSeconds).toBeGreaterThan(0);
      expectSection(16);
      expect(clock.startedAt).toBe(origin);
      apply('position', '01:00');
    });
    waitsFor(() => applied(), 'musical time seek acknowledgement', 13000);
    runs(() => {
      expect(clock.snapshot.cycle).toBeGreaterThan(31.9);
      expect(clock.snapshot.cycle).toBeLessThan(34);
      expect(clock.startedAt).toBe(origin);
      expect(clock.livePosition.remainingSeconds).toBeGreaterThan(310);
      clock.hushButton.click();
      expect(clock.pending).toBeTruthy();
      commandId = clock.pending.id;
    });
    waitsFor(() => applied(), 'real Tidal Hush acknowledgement', 13000);
    runs(() => {
      expect(clock.startedAt).toBe(origin);
      setLength('05:00');
      expect(clock.startedAt).toBe(origin);
      clock.resetButton.click();
      expect(clock.pending).toBeTruthy();
      commandId = clock.pending.id;
    });
    waitsFor(() => applied(), 'real dashboard Reset acknowledgement', 13000);
    runs(() => {
      expect(clock.startedAt).toBeGreaterThan(origin);
      expect(clock.livePosition.seconds).toBeLessThan(2);
      expect(clock.snapshot.cycle).toBeLessThan(2);
      expect(clock.values.section.textContent).toBe('1');
      origin = clock.startedAt;
      dispatch(1);
      expect(clock.tile).toBeFalsy();
      expect(clock.panel).toBeFalsy();
      repl.ghci.writeLine('streamGetnow tidal >>= print >> putStrLn "TEST_STILL_LIVE"');
    });
    waitsFor(() => !fs.existsSync(registration), 'bridge registration cleanup', 5000);
    waitsFor(() => output.includes('TEST_STILL_LIVE'), 'stream after stop', 5000);
    runs(() => dispatch(0));
    waitsFor(() => clock.snapshot?.status === 'online', 'restarted clock', 10000);
    runs(() => {
      expect(path.join(fixture, 'ipc', clock.snapshot.session)).not.toBe(registration);
      expect(clock.startedAt).toBeGreaterThan(origin);
      expect(clock.toggle.title).toBe('Elapsed: 00:00');
      expect(clock.lengthInput.value).toBe('05:00');
      expect(clock.sectionInput.value).toBe('16');
      expect(clock.behaviorInput.value).toBe('overtime');
      expectSection(16);
      repl.ghci.writeLine(':quit');
    });
    waitsFor(() => !clock.timer && !clock.tile && !clock.panel, 'cleanup after session exit', 5000);
    runs(() => {
      expect(clock.session).toBe(null);
      expect(clock.bridge).toBe(null);
      dispatch(3);
      expect(atom.config.get('pulsar-tidal-clock.startOnBoot')).toBe(true);
      repl.start();
    });
    waitsFor(() => clock.snapshot?.status === 'online', 'automatic clock on boot', 15000);
    runs(() => {
      dispatch(1);
      expect(clock.session).toBe(null);
    });
    waits(1100);
    runs(() => {
      expect(clock.session).toBe(null);
      repl.destroy();
      repl.start();
    });
    waitsFor(() => clock.session === repl.ghci && clock.snapshot?.status === 'online', 'automatic clock on reboot', 15000);
    runs(() => {
      dispatch(4);
      expect(atom.config.get('pulsar-tidal-clock.startOnBoot')).toBe(false);
      expect(clock.session).toBe(repl.ghci);
      repl.destroy();
      repl.start();
      output = '';
      repl.ghci.on('stdout', data => { output += data; });
    });
    waitsFor(() => output.includes('TEST_STREAM_READY'), 'silent boot after removal', 15000);
    waits(1100);
    runs(() => expect(clock.session).toBe(null));
  });
});
