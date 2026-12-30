'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Bridge } = require('./bridge');
const Dashboard = require('./dashboard');

// tidalcycles 4.3.0 exposes its GHCi process through the active package.
function currentSession() {
  const pkg = atom.packages.getActivePackage('tidalcycles');
  const ghci = pkg?.mainModule?.repl?.ghci;
  return writable(ghci) ? ghci : null;
}

function writable(ghci) {
  const child = ghci?.process;
  return typeof ghci?.writeLine === 'function' && child?.stdin?.writable &&
    !child.killed && child.exitCode === null && child.signalCode === null;
}

const schema = require('../package.json').configSchema;
const bootKey = 'pulsar-tidal-clock.startOnBoot';

module.exports = {
  config: schema,
  provideClock() { return this.transport.api; },
  activate() {
    this.transport = require('./transport')(() => this.dashboard, currentSession);
    this.bootSubscription = atom.config.observe(bootKey, enabled => {
      clearInterval(this.bootTimer);
      this.bootSessions = null;
      if (!enabled) return;
      // Tidal queues its boot script synchronously and exposes no boot event.
      // Remember manual starts too, so Stop lasts until the next GHCi.
      this.bootSessions = new WeakSet();
      const checkBoot = () => {
        const session = currentSession();
        if (session && !this.bootSessions.has(session)) this.start();
      };
      this.bootTimer = setInterval(checkBoot, 500);
      checkBoot();
    });
    this.commands = atom.commands.add('atom-workspace', {
      'pulsar-tidal-clock:enable-auto-start': () => {
        atom.config.set(bootKey, true);
        atom.notifications.addInfo('Tidal Clock will start automatically on each Tidal boot.');
      },
      'pulsar-tidal-clock:disable-auto-start': () => {
        atom.config.set(bootKey, false);
        atom.notifications.addInfo('Automatic startup disabled. Use Stop Clock to stop the current clock.');
      },
      'pulsar-tidal-clock:start-clock': () => this.start(),
      'pulsar-tidal-clock:stop-clock': () => this.stop(),
      'pulsar-tidal-clock:link-enable': () => this.dashboard?.prepareCommand('link-enable'),
      'pulsar-tidal-clock:link-disable': () => this.dashboard?.prepareCommand('link-disable'),
      'pulsar-tidal-clock:link-toggle': () => this.dashboard?.prepareCommand('link-toggle'),
      'pulsar-tidal-clock:toggle-dashboard': () => {
        if (this.dashboard?.panel) this.dashboard.setPanelVisible(!this.dashboard.panel.isVisible());
        else atom.notifications.addInfo('Choose Tidal Clock → Start Clock first.');
      }
    });
  },

  start() {
    if (!this.transport) return;
    const session = currentSession();
    if (!session) {
      atom.notifications.addWarning('Boot TidalCycles with GHCi before starting Tidal Clock.');
      return;
    }
    this.bootSessions?.add(session);
    if (this.dashboard?.session === session) return;
    this.stop();
    // A transport subscriber can start a dashboard during withdrawal.
    if (this.dashboard || !this.transport || currentSession() !== session) return;
    try {
      const script = fs.readFileSync(path.join(__dirname, '../clock.tidal'), 'utf8');
      this.token = crypto.randomBytes(16).toString('hex');
      const bridge = new Bridge(undefined, this.token);
      // Supply an opaque token to the selected GHCi. Never start or reboot Tidal here.
      session.writeLine('let tidalPulsarToken = ' + JSON.stringify(this.token) + '\n' + script);
      const dashboard = this.dashboard = new Dashboard(this, session, bridge);
      dashboard.createDisplay();
      dashboard.attachTile(this.statusBar);
      this.timer = setInterval(() => dashboard.update(), 250);
      dashboard.update();
    } catch (error) {
      this.stop();
      atom.notifications.addError('Could not start Tidal Clock', { detail: error.message });
    }
  },

  isSelected(dashboard) {
    return this.dashboard === dashboard && currentSession() === dashboard.session;
  },

  consumeStatusBar(statusBar) {
    this.statusBar = statusBar;
    this.dashboard?.attachTile(this.statusBar);
    return { dispose: () => {
      if (this.statusBar !== statusBar) return;
      this.statusBar = null;
      this.dashboard?.attachTile(this.statusBar);
    } };
  },

  stop() {
    clearInterval(this.timer);
    this.timer = null;
    const { dashboard, token } = this;
    this.dashboard = this.token = null;
    try {
      dashboard?.dispose();
    } catch (error) {
      atom.notifications.addWarning('Could not remove the Clock dashboard', { detail: error.message });
    }
    try {
      if (token && writable(dashboard?.session)) dashboard.session.writeLine('tidalPulsarStop ' + JSON.stringify(token));
    } catch (error) {
      atom.notifications.addWarning('Could not stop the clock bridge', { detail: error.message });
    }
    this.transport?.publish();
  },

  deactivate() {
    // Block Start before disposal notifies withdrawal subscribers.
    const transport = this.transport;
    this.transport = null;
    this.bootSubscription?.dispose();
    clearInterval(this.bootTimer);
    this.bootSessions = null;
    this.commands?.dispose();
    this.stop();
    transport?.dispose();
    this.statusBar = null;
  }
};
