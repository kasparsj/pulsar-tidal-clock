'use strict';
const fs = require('fs');
const path = require('path');
const menu = require('../menus/tidal-clock.json').menu[0].submenu[0].submenu;

describe('Tidal Clock with a local, silent GHCi stream', () => {
  const dispatch = index => atom.commands.dispatch(atom.views.getView(atom.workspace), menu[index].command);
  let clock, repl, firstTick, output = '';
  afterEach(() => {
    if (clock) clock.stop();
    if (repl) repl.ghci.destroy();
  });

  it('starts on demand, toggles, stops and restarts on the same stream', () => {
    jasmine.useRealClock();
    waitsForPromise(() => atom.packages.activatePackage('status-bar'));
    waitsForPromise(() => atom.packages.activatePackage(path.resolve(__dirname, '..')).then(pkg => {
      clock = pkg.mainModule;
    }));
    runs(() => {
      dispatch(0);
      expect(clock.timer).toBeFalsy();
      expect(clock.tile).toBeFalsy();
    });
    waitsForPromise(() => {
      const pkg = atom.packages.loadPackage(path.resolve(__dirname, '../../tidalcycles'));
      atom.config.set('tidalcycles.bootTidalPath', path.join(__dirname, 'BootTidal.hs'));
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
      const dir = clock.directory;
      dispatch(0);
      expect(clock.directory).toBe(dir);
      expect(clock.tile).toBeTruthy();
      expect(clock.session).toBe(repl.ghci);
      dispatch(2);
      expect(clock.panel.isVisible()).toBe(true);
      dispatch(2);
      expect(clock.panel.isVisible()).toBe(false);
    });
    waitsFor(() => clock.connection?.classList.contains('is-live'), 'live clock', 5000);
    runs(() => { firstTick = clock.lastTickAt; });
    waitsFor(() => clock.lastTickAt > firstTick, 'second live update', 3000);
    runs(() => {
      const dir = clock.directory;
      dispatch(1);
      repl.ghci.writeLine('import qualified GHC.Conc as ClockTest');
      repl.ghci.writeLine('ClockTest.threadStatus tidalPulsarClock >>= print');
      expect(clock.tile).toBeFalsy();
      expect(clock.panel).toBeFalsy();
      expect(fs.existsSync(dir)).toBe(false);
      repl.ghci.writeLine('streamGetnow tidal >>= print >> putStrLn "TEST_STILL_LIVE"');
    });
    waitsFor(() => output.includes('TEST_STILL_LIVE'), 'stream after stop', 5000);
    runs(() => {
      expect(output).toMatch(/Thread(Finished|Died)/);
      dispatch(0);
    });
    waitsFor(() => clock.connection?.classList.contains('is-live'), 'restarted clock', 5000);
    runs(() => repl.destroy());
    waitsFor(() => !clock.timer && !clock.tile, 'cleanup after session exit', 3000);
  });
});
