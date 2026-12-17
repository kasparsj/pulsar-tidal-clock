'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { position, mmss, parseClock } = require('./position');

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

const configKeys = ['bpm', 'beatsPerCycle', 'cyclesPerSection', 'sectionsPerMovement', 'movements'];
const schema = require('../package.json').configSchema;
const cfg = () => Object.fromEntries(configKeys.map(k => {
  const value = atom.config.get('pulsar-tidal-clock.' + k);
  return [k, typeof value === 'number' && value >= schema[k].minimum ? value : schema[k].default];
}));

function element(tag, className, value) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (value !== undefined) el.textContent = value;
  return el;
}

module.exports = {
  config: schema,
  activate() {
    this.commands = atom.commands.add('atom-workspace', {
      'pulsar-tidal-clock:start-clock': () => this.start(),
      'pulsar-tidal-clock:stop-clock': () => this.stop(),
      'pulsar-tidal-clock:toggle-dashboard': () => {
        if (this.panel) this.setPanelVisible(!this.panel.isVisible());
        else atom.notifications.addInfo('Choose Tidal Clock → Start Clock first.');
      }
    });
  },

  start() {
    const session = currentSession();
    if (this.session && this.session === session) return;
    this.stop();
    if (!session) {
      atom.notifications.addWarning('Boot TidalCycles with GHCi before starting Tidal Clock.');
      return;
    }
    try {
      const script = fs.readFileSync(path.join(__dirname, '../clock.tidal'), 'utf8');
      this.directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pulsar-tidal-clock-'));
      this.statePath = path.join(this.directory, 'cycle');
      // Bypass editor highlighting, which rewrites quoted strings.
      session.writeLine('let tidalPulsarPath = ' + JSON.stringify(this.statePath) + '\n' + script);
      this.session = session;
      this.lastTickAt = Date.now();
      this.createDisplay();
      this.attachTile();
      this.timer = setInterval(() => this.update(), 250);
      this.update();
    } catch (error) {
      this.stop();
      atom.notifications.addError('Could not start Tidal Clock', {detail: error.message});
    }
  },

  createDisplay() {
    this.item = element('div', 'inline-block tidal-clock-tile');
    this.toggle = element('button', 'tidal-clock-toggle', 'Tidal · waiting for clock');
    this.toggle.type = 'button';
    this.toggle.title = 'Open or close the Tidal performance clock';
    this.toggle.setAttribute('aria-expanded', 'false');
    this.item.appendChild(this.toggle);

    const root = element('div', 'tidal-clock-panel');
    const heading = element('div', 'tidal-clock-heading');
    const label = element('span', 'tidal-clock-title', 'Tidal performance clock');
    this.connection = element('span', 'tidal-clock-connection', 'Waiting for clock');
    const close = element('button', 'btn btn-sm', 'Close');
    close.type = 'button';
    close.addEventListener('click', () => this.setPanelVisible(false));
    heading.append(label, this.connection, close);
    root.appendChild(heading);

    const metrics = element('div', 'tidal-clock-metrics');
    this.values = {};
    for (const [key, title] of [
      ['cycle', 'CYCLE'], ['beat', 'BEAT'], ['movement', 'MOVEMENT'],
      ['section', 'SECTION'], ['bar', 'BAR IN SECTION'],
      ['elapsed', 'SET POSITION'], ['remaining', 'REMAINING']
    ]) {
      const block = element('div', 'tidal-clock-metric');
      const name = element('div', 'tidal-clock-caption', title);
      this.values[key] = element('div', 'tidal-clock-value', '—');
      block.append(name, this.values[key]);
      metrics.appendChild(block);
    }
    root.appendChild(metrics);
    const rail = element('div', 'tidal-clock-rail');
    this.progress = element('div', 'tidal-clock-progress');
    rail.appendChild(this.progress);
    root.appendChild(rail);

    this.panel = atom.workspace.addTopPanel({ item: root, visible: false, priority: 100 });
    this.toggle.addEventListener('click', () => this.setPanelVisible(!this.panel.isVisible()));
  },

  consumeStatusBar(statusBar) {
    this.statusBar = statusBar;
    this.attachTile();
    return { dispose: () => {
      if (this.statusBar !== statusBar) return;
      this.statusBar = null;
      this.attachTile();
    }};
  },

  attachTile() {
    this.tile?.destroy();
    this.tile = null;
    if (this.statusBar && this.session) this.tile = this.statusBar.addRightTile({ item: this.item, priority: 100 });
  },

  setPanelVisible(visible) {
    if (!this.panel) return;
    if (visible) this.panel.show();
    else this.panel.hide();
    this.toggle.setAttribute('aria-expanded', String(visible));
  },

  update() {
    if (!this.session || currentSession() !== this.session) {
      this.stop();
      return;
    }
    let c = null;
    try {
      const stat = fs.statSync(this.statePath);
      if (Date.now() - stat.mtimeMs <= 3000) {
        c = parseClock(fs.readFileSync(this.statePath, 'utf8'));
        if (c !== null) this.lastTickAt = stat.mtimeMs;
      }
    } catch {
      // The first tick may still be queued in GHCi.
    }
    if (c === null) {
      if (Date.now() - this.lastTickAt > 3000) {
        this.stop();
        atom.notifications.addWarning('No Tidal clock updates. Check the Tidal console and start the clock again.');
      }
      return;
    }
    const config = cfg();
    const p = position(c, config);
    this.toggle.textContent = 'Tidal · C' + p.cycle +
      ' · M' + p.movement + '/' + config.movements +
      ' · S' + p.section + '/' + config.sectionsPerMovement +
      ' · ' + mmss(p.seconds) + '/' + mmss(p.totalSeconds);
    this.connection.textContent = 'Live · set pass ' + p.repetition;
    this.connection.classList.add('is-live');
    this.values.cycle.textContent = p.cycle;
    this.values.beat.textContent = p.beat;
    this.values.movement.textContent = p.movement + ' / ' + config.movements;
    this.values.section.textContent = p.section + ' / ' + config.sectionsPerMovement;
    this.values.bar.textContent = p.bar + ' / ' + config.cyclesPerSection;
    this.values.elapsed.textContent = mmss(p.seconds) + ' / ' + mmss(p.totalSeconds);
    this.values.remaining.textContent = mmss(p.remainingSeconds);
    this.progress.style.width = (p.progress * 100).toFixed(3) + '%';
  },

  stop() {
    clearInterval(this.timer);
    this.timer = null;
    this.tile?.destroy();
    this.panel?.destroy();
    this.tile = this.panel = this.item = this.toggle = this.values = this.connection = this.progress = null;
    try {
      if (writable(this.session)) this.session.writeLine('PulsarThread.killThread tidalPulsarClock');
    } catch (error) {
      atom.notifications.addWarning('Could not stop the clock thread', {detail: error.message});
    }
    this.session = null;
    if (this.directory) {
      try {
        fs.rmSync(this.statePath, {force: true});
        fs.rmdirSync(this.directory);
      } catch (error) {
        atom.notifications.addWarning('Could not clean up clock data', {detail: error.message});
      }
      this.directory = this.statePath = null;
    }
  },

  deactivate() {
    this.commands.dispose();
    this.stop();
    this.statusBar = null;
  }
};
