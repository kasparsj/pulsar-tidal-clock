'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Bridge } = require('./bridge');
const { MIN_BPM, MAX_BPM, arrangement, beatInCycle, position, mmss, numberInput, seekTarget, adjacentCycle } = require('./position');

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
const configKeys = Object.keys(schema);
const configPrefix = 'pulsar-tidal-clock.';
const fieldTitles = { bpm: 'BPM', cycle: 'Cycle', movement: 'Movement', section: 'Section', bar: 'Bar in section', elapsed: 'Set position' };
const settingTitles = { cyclesPerSection: 'Cycles per section', sectionsPerMovement: 'Sections per movement', movements: 'Movements' };
const defaults = Object.fromEntries(configKeys.map(key => [key, schema[key].default]));
const rawSettings = () => Object.fromEntries(configKeys.map(key => [key, atom.config.get(configPrefix + key) ?? defaults[key]]));
const settingsKey = config => configKeys.map(key => config[key]).join('/');
const formatNumber = value => String(Number(value.toFixed(3)));

function element(tag, className, value) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (value !== undefined) el.textContent = value;
  return el;
}

function button(label, action, className = 'btn btn-sm') {
  const control = element('button', className, label);
  control.type = 'button';
  control.addEventListener('click', action);
  return control;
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
    if (!session) {
      atom.notifications.addWarning('Boot TidalCycles with GHCi before starting Tidal Clock.');
      return;
    }
    if (this.session === session) return;
    this.stop();
    try {
      const script = fs.readFileSync(path.join(__dirname, '../clock.tidal'), 'utf8');
      this.token = crypto.randomBytes(16).toString('hex');
      this.bridge = new Bridge(undefined, this.token);
      // Supply an opaque token to the selected GHCi. Never start or reboot Tidal here.
      session.writeLine('let tidalPulsarToken = ' + JSON.stringify(this.token) + '\n' + script);
      this.session = session;
      this.createDisplay();
      this.attachTile();
      this.timer = setInterval(() => this.update(), 250);
      this.update();
    } catch (error) {
      this.stop();
      atom.notifications.addError('Could not start Tidal Clock', { detail: error.message });
    }
  },

  metric(parent, key, title, editable = false) {
    const block = element(editable ? 'button' : 'div', 'tidal-clock-metric' + (editable ? ' tidal-clock-editable' : ''));
    if (editable) {
      block.type = 'button';
      block.title = 'Edit ' + title;
      block.addEventListener('click', () => this.openEditor(key));
      this.editButtons[key] = block;
    }
    const name = element('span', 'tidal-clock-caption', title);
    this.values[key] = element('span', 'tidal-clock-value', '—');
    this.suffixes[key] = element('span', 'tidal-clock-suffix');
    const valueRow = element('span', 'tidal-clock-value-row');
    valueRow.append(this.values[key], this.suffixes[key]);
    block.append(name, valueRow);
    parent.appendChild(block);
  },

  navigableMetric(parent, unit, title) {
    const group = element('div', 'tidal-clock-stepper');
    const arrow = (label, direction) => {
      const control = button('', () => this.navigate(unit, direction), 'tidal-clock-arrow');
      control.title = label + ' ' + unit;
      control.setAttribute('aria-label', control.title);
      return control;
    };
    const previous = arrow('Previous', -1);
    const next = arrow('Next', 1);
    this.navigation[unit] = { previous, next };
    group.appendChild(previous);
    this.metric(group, unit, title, true);
    group.appendChild(next);
    parent.appendChild(group);
  },

  createDisplay() {
    this.pending = null;
    this.confirmation = null;
    this.editor = null;
    this.settingsDirty = false;
    this.snapshot = null;
    this.livePosition = null;
    this.liveConfig = null;
    this.arrangementError = null;
    this.item = element('div', 'inline-block tidal-clock-tile');
    this.toggle = button('Tidal · waiting for clock', () => this.setPanelVisible(!this.panel.isVisible()), 'tidal-clock-toggle');
    this.toggle.title = 'Open or close the Tidal performance clock';
    this.toggle.setAttribute('aria-expanded', 'false');
    this.item.appendChild(this.toggle);

    const root = element('section', 'tidal-clock-panel');
    root.setAttribute('aria-label', 'Tidal performance clock');
    const heading = element('div', 'tidal-clock-heading');
    const title = element('h2', 'tidal-clock-title', 'Tidal performance clock');
    this.connection = element('span', 'tidal-clock-connection', 'Waiting for clock');
    const close = button('Close', () => this.setPanelVisible(false));
    heading.append(title, this.connection);
    root.appendChild(heading);

    this.values = {};
    this.suffixes = {};
    this.editButtons = {};
    const metrics = element('div', 'tidal-clock-metrics');
    const liveGroup = element('div', 'tidal-clock-group tidal-clock-live-group');
    const liveValues = element('div', 'tidal-clock-values');
    this.metric(liveValues, 'bpm', 'BPM', true);
    this.metric(liveValues, 'cycle', 'Cycle', true);
    this.metric(liveValues, 'beat', 'Beat');
    liveGroup.appendChild(liveValues);

    const arrangementGroup = element('div', 'tidal-clock-group tidal-clock-arrangement-group');
    const arrangementValues = element('div', 'tidal-clock-values');
    this.navigation = {};
    this.navigableMetric(arrangementValues, 'movement', 'Movement');
    this.navigableMetric(arrangementValues, 'section', 'Section');
    this.metric(arrangementValues, 'bar', 'Bar in section', true);
    this.metric(arrangementValues, 'elapsed', 'Set position', true);
    const remaining = element('div', 'tidal-clock-remaining');
    this.metric(remaining, 'remaining', 'Remaining');
    arrangementValues.appendChild(remaining);
    const rail = element('div', 'tidal-clock-rail');
    this.rail = rail;
    rail.setAttribute('role', 'slider');
    rail.setAttribute('aria-label', 'Seek within current pass without confirmation');
    rail.setAttribute('aria-description', 'Click to seek immediately. This can affect Link peers.');
    const timeline = element('div', 'tidal-clock-timeline');
    const preview = element('span', 'tidal-clock-section-preview');
    this.sectionPreview = preview;
    preview.hidden = true;
    rail.addEventListener('mousemove', event => {
      const { left, width } = rail.getBoundingClientRect();
      if (!this.livePosition || !width) return;
      const { movements, sectionsPerMovement, cyclesPerSection, total } = this.liveConfig;
      const single = movements === 1;
      const count = single ? total : movements * sectionsPerMovement;
      const x = event.clientX - left;
      const index = Math.max(0, Math.min(count - 1, Math.floor(x * count / width)));
      preview.textContent = single ? 'Bar ' + (index % cyclesPerSection + 1) : 'Section ' + (index % sectionsPerMovement + 1);
      preview.style.left = `clamp(0px, ${x}px - 4.5em, 100% - 9em)`;
      preview.hidden = false;
    });
    rail.addEventListener('mouseleave', () => { preview.hidden = true; });
    rail.addEventListener('click', event => {
      const { left, width } = rail.getBoundingClientRect();
      if (width > 0) this.seekOnRail(total => Math.floor((event.clientX - left) * total / width));
    });
    rail.addEventListener('keydown', event => {
      const steps = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 };
      const key = event.key;
      if (key !== 'Home' && key !== 'End' && !Object.hasOwn(steps, key)) return;
      event.preventDefault();
      event.stopPropagation();
      this.seekOnRail((total, current) => key === 'Home' ? 0 : key === 'End' ? total - 1 : current + steps[key]);
    });
    this.progress = element('div', 'tidal-clock-progress');
    rail.appendChild(this.progress);
    timeline.append(rail, preview);
    arrangementGroup.append(arrangementValues, timeline);
    metrics.append(liveGroup, arrangementGroup);
    root.appendChild(metrics);

    const transport = element('div', 'tidal-clock-transport');
    this.resetButton = button('Reset cycle', () => this.prepareCommand('reset'));
    this.resetButton.title = 'Seek Tidal to cycle zero; patterns continue';
    this.hushButton = button('Hush', () => this.prepareCommand('hush'), 'btn btn-sm btn-error');
    this.hushButton.title = 'Silence active patterns; already scheduled events and tails can continue';
    transport.append(this.resetButton, this.hushButton);
    heading.append(transport, close);

    this.editorForm = element('form', 'tidal-clock-editor');
    this.editorForm.hidden = true;
    this.editorLabel = element('label', 'tidal-clock-editor-label');
    this.editorInput = element('input', 'tidal-clock-input');
    this.editorInput.type = 'text';
    this.editorInput.id = 'tidal-clock-editor-value';
    this.editorInput.autocomplete = 'off';
    this.editorLabel.htmlFor = this.editorInput.id;
    this.editorApply = element('button', 'btn btn-sm btn-primary', 'Apply');
    this.editorApply.type = 'submit';
    const cancelEdit = button('Cancel', () => this.closeEditor(true));
    this.editorContext = element('span', 'tidal-clock-context');
    this.editorForm.append(this.editorLabel, this.editorInput, this.editorApply, cancelEdit, this.editorContext);
    this.editorForm.addEventListener('submit', event => { event.preventDefault(); this.applyEditor(); });
    this.editorForm.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.closeEditor(true); }
    });
    root.appendChild(this.editorForm);

    this.confirmBox = element('div', 'tidal-clock-confirm');
    this.confirmBox.hidden = true;
    this.confirmText = element('span', 'tidal-clock-context');
    this.confirmButton = button('Confirm', () => this.confirmCommand(), 'btn btn-sm btn-primary');
    this.confirmCancel = button('Cancel', () => this.clearConfirmation(true));
    this.confirmBox.append(this.confirmText, this.confirmButton, this.confirmCancel);
    this.confirmBox.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.clearConfirmation(true); }
    });
    root.appendChild(this.confirmBox);

    const status = element('div', 'tidal-clock-status-row');
    this.message = element('span', 'tidal-clock-message');
    this.message.setAttribute('role', 'status');
    this.message.setAttribute('aria-live', 'polite');
    this.hint = element('span', 'tidal-clock-hint');
    status.append(this.message, this.hint);
    root.appendChild(status);

    const settingsForm = element('form', 'tidal-clock-settings-form');
    settingsForm.id = 'tidal-clock-settings';
    settingsForm.hidden = true;
    const settingsButton = button('', () => {
      settingsForm.hidden = !settingsForm.hidden;
      settingsButton.setAttribute('aria-expanded', String(!settingsForm.hidden));
    }, 'tidal-clock-settings-button icon icon-gear');
    settingsButton.title = 'Arrangement settings';
    settingsButton.setAttribute('aria-label', settingsButton.title);
    settingsButton.setAttribute('aria-controls', settingsForm.id);
    settingsButton.setAttribute('aria-expanded', 'false');
    const settings = element('div', 'tidal-clock-settings');
    this.pass = element('span', 'tidal-clock-caption');
    settings.append(this.pass, settingsButton);
    remaining.appendChild(settings);
    this.settingInputs = {};
    for (const key of configKeys) {
      const label = element('label', 'tidal-clock-setting', settingTitles[key]);
      const input = element('input', 'tidal-clock-input');
      input.type = 'number';
      input.min = String(schema[key].minimum);
      input.max = String(schema[key].maximum);
      input.step = '1';
      input.required = true;
      input.addEventListener('input', () => { this.settingsDirty = true; });
      label.appendChild(input);
      settingsForm.appendChild(label);
      this.settingInputs[key] = input;
    }
    this.settingsApply = element('button', 'btn btn-sm', 'Apply settings');
    this.settingsApply.type = 'submit';
    const cancelSettings = button('Cancel edits', () => { this.settingsDirty = false; this.syncSettings(true); });
    settingsForm.append(this.settingsApply, cancelSettings);
    settingsForm.addEventListener('submit', event => { event.preventDefault(); this.applySettings(); });
    settingsForm.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.settingsDirty = false; this.syncSettings(true); }
    });
    root.appendChild(settingsForm);

    this.panel = atom.workspace.addTopPanel({ item: root, visible: false, priority: 100 });
    this.syncSettings();
  },

  consumeStatusBar(statusBar) {
    this.statusBar = statusBar;
    this.attachTile();
    return { dispose: () => {
      if (this.statusBar !== statusBar) return;
      this.statusBar = null;
      this.attachTile();
    } };
  },

  attachTile() {
    this.tile?.destroy();
    this.tile = null;
    if (this.statusBar && this.session && this.item) this.tile = this.statusBar.addRightTile({ item: this.item, priority: 100 });
  },

  setPanelVisible(visible) {
    if (!this.panel) return;
    if (visible) this.panel.show();
    else {
      this.closeEditor(false);
      this.clearConfirmation(false);
      this.panel.hide();
    }
    this.toggle.setAttribute('aria-expanded', String(visible));
  },

  setMessage(message, kind = '') {
    if (this.message.textContent !== message) this.message.textContent = message;
    this.message.className = 'tidal-clock-message' + (kind ? ' is-' + kind : '');
  },

  syncSettings(force = false) {
    if (this.settingsDirty) return;
    const saved = rawSettings();
    if (!force && configKeys.some(key => {
      const input = this.settingInputs[key];
      return document.activeElement === input && input.value !== String(saved[key]);
    })) return;
    this.settingsBaseline = settingsKey(saved);
    for (const key of configKeys) {
      const input = this.settingInputs[key];
      if ((force || document.activeElement !== input) && input.value !== String(saved[key])) input.value = saved[key];
    }
  },

  applySettings() {
    if (this.pending || this.confirmation) { this.setMessage('Finish the pending command before changing the arrangement.', 'warning'); return; }
    try {
      const config = arrangement(Object.fromEntries(configKeys.map(key => [key, this.settingInputs[key].value])));
      if (this.settingsBaseline !== settingsKey(rawSettings())) {
        this.settingsBaseline = settingsKey(rawSettings());
        this.setMessage('Saved settings changed. Review the draft and apply again.', 'warning');
        return;
      }
      for (const key of configKeys) atom.config.set(configPrefix + key, config[key]);
      this.settingsDirty = false;
      this.syncSettings(true);
      this.setMessage('Arrangement settings saved. Tidal position is unchanged.', 'success');
      this.update();
    } catch (error) { this.setMessage(error.message, 'error'); }
  },

  online() { return this.snapshot?.status === 'online' && this.snapshot.ack?.status !== 'accepted' && !this.pending && !this.confirmation; },
  canSeek() { return this.online() && !!this.livePosition; },
  canEdit(field) { return field === 'bpm' || field === 'cycle' ? this.online() : this.canSeek(); },

  editContext(key) {
    const snapshot = this.snapshot;
    const p = this.livePosition;
    const config = this.liveConfig;
    const context = { session: snapshot.session, cycle: snapshot.cycle, config };
    const parts = [snapshot.session, snapshot.link];
    if (key === 'bpm') parts.push(formatNumber(snapshot.bpm));
    else if (key !== 'cycle') {
      parts.push(p.repetition, settingsKey(config));
      if (key === 'elapsed') parts.push(snapshot.bpm, snapshot.beatsPerCycle);
    }
    context.key = parts.join('|');
    return context;
  },

  describeEditor() {
    const { field, baseline } = this.editor;
    if (field === 'bpm') return this.snapshot.link ? 'Changing BPM can change Link peers.' : 'Apply a live Tidal tempo.';
    if (field === 'cycle') return 'Absolute cycle, starting at zero.';
    const p = position(baseline.cycle, baseline.config);
    if (field === 'elapsed') return `Musical time in pass ${p.repetition}, at ${formatNumber(baseline.config.bpm)} BPM. Format MM:SS.`;
    const coordinates = [['movement', 'movement'], ['section', 'section'], ['bar', 'bar']]
      .filter(([key]) => key !== field).map(([key, title]) => `${title} ${p[key]}`).join(', ');
    return `Pass ${p.repetition}; keep ${coordinates} from the start of this edit.`;
  },

  openEditor(field) {
    if (!this.canEdit(field)) return;
    const p = this.livePosition;
    const value = field === 'bpm' ? formatNumber(this.snapshot.bpm) : field === 'cycle' ? Math.max(0, Math.floor(this.snapshot.cycle)) :
      field === 'elapsed' ? mmss(p.seconds) : p[field];
    this.editor = { field, baseline: this.editContext(field) };
    this.editorLabel.textContent = fieldTitles[field];
    this.editorInput.value = value;
    this.editorInput.inputMode = field === 'elapsed' ? 'text' : 'decimal';
    this.editorContext.textContent = this.describeEditor();
    this.editorForm.hidden = false;
    this.render();
    this.editorInput.focus();
    this.editorInput.select();
  },

  closeEditor(restoreFocus) {
    if (!this.editor) return;
    const control = this.editButtons[this.editor.field];
    const linkedConfirmation = this.confirmation?.editor === this.editor;
    this.editor = null;
    this.editorForm.hidden = true;
    if (linkedConfirmation) this.clearConfirmation(false);
    else this.render();
    if (restoreFocus) {
      this.setMessage('Edit cancelled.');
      if (!control.disabled) control.focus();
    }
  },

  validateEditorContext(editor) {
    if (!editor || this.editor !== editor) return false;
    if (!this.canEdit(editor.field)) return false;
    const current = this.editContext(editor.field);
    if (editor.baseline.key === current.key) return true;
    editor.baseline = current;
    this.editorContext.textContent = this.describeEditor();
    this.setMessage('Live edit context changed. Review the target and apply again.', 'warning');
    this.editorInput.focus();
    return false;
  },

  applyEditor() {
    if (!this.editor) return;
    const editor = this.editor;
    this.update();
    if (!this.validateEditorContext(editor)) return;
    const { field, baseline } = editor;
    try {
      const value = field === 'bpm' ? numberInput(this.editorInput.value, 'BPM', MIN_BPM, MAX_BPM) :
        seekTarget(field, this.editorInput.value, baseline.cycle, baseline.config);
      this.prepareCommand(field === 'bpm' ? 'bpm' : 'seek', value);
    } catch (error) { this.setMessage(error.message, 'error'); }
  },

  seekOnRail(getOffset) {
    if (!this.canSeek() || this.editor) return;
    const { session } = this.snapshot;
    this.update();
    if (!this.canSeek() || this.editor || session !== this.snapshot.session) return;
    const { total } = this.liveConfig;
    const start = (this.livePosition.repetition - 1) * total;
    const current = Math.max(0, this.livePosition.cycle) - start;
    const offset = Math.max(0, Math.min(total - 1, getOffset(total, current)));
    this.sendCommand('seek', start + offset);
  },

  navigate(unit, direction) {
    if (!this.canSeek() || this.editor) return;
    const { session } = this.snapshot;
    this.update();
    if (!this.canSeek() || this.editor || session !== this.snapshot.session) return;
    try {
      this.sendCommand('seek', adjacentCycle(this.snapshot.cycle, this.liveConfig, unit, direction));
    } catch (error) { this.setMessage(error.message, 'error'); }
  },

  showConfirmation(command) {
    const { action, value } = command;
    const text = action === 'bpm' ? `Set ${formatNumber(value)} BPM` : action === 'reset' ? 'Reset to cycle zero' : `Seek to cycle ${formatNumber(value)}`;
    this.confirmation = command;
    this.confirmText.textContent = `${text}?${this.snapshot.link ? ' Link is configured on; this may affect peer timing.' : ''}`;
    this.confirmBox.hidden = false;
    this.render();
    this.confirmButton.focus();
  },

  prepareCommand(action, value) {
    if (!this.online()) return;
    if (this.snapshot.link && action !== 'hush') {
      this.showConfirmation({ action, value, session: this.snapshot.session, editor: this.editor, focus: document.activeElement });
      return;
    }
    this.sendCommand(action, value);
  },

  clearConfirmation(restoreFocus) {
    if (!this.confirmation) return;
    const focus = this.confirmation.focus;
    this.confirmation = null;
    this.confirmBox.hidden = true;
    this.render();
    if (restoreFocus && focus && !focus.disabled) focus.focus();
  },

  confirmCommand() {
    const command = this.confirmation;
    if (!command) return;
    this.update();
    if (!this.panel) return;
    if (this.confirmation !== command) {
      this.setMessage('Clock session changed. Review and apply again.', 'warning');
      return;
    }
    this.clearConfirmation(false);
    if (!this.online() || this.snapshot.session !== command.session) {
      this.setMessage('Clock unavailable. Review and apply again.', 'warning');
      return;
    }
    if (command.editor && !this.validateEditorContext(command.editor)) return;
    this.sendCommand(command.action, command.value);
  },

  sendCommand(action, value) {
    if (!this.online()) return;
    if (currentSession() !== this.session) {
      this.stop();
      atom.notifications.addWarning('The selected Tidal session changed. Start Clock in the intended session.');
      return;
    }
    try {
      const id = this.bridge.send(this.snapshot, action, value);
      this.pending = { id, action, session: this.snapshot.session, since: Date.now() };
      this.closeEditor(false);
      this.setMessage('Command sent. Waiting for Tidal confirmation.', 'pending');
    } catch (error) { this.setMessage(error.message, 'error'); }
    this.render();
  },

  update() {
    if (!this.panel) return;
    if (!this.session || currentSession() !== this.session) {
      this.stop();
      return;
    }
    this.syncSettings();
    const snapshot = this.bridge.read();
    const changedSession = this.snapshot?.status === 'online' && (snapshot.status !== 'online' || snapshot.session !== this.snapshot.session);
    this.snapshot = snapshot;
    if (this.pending) {
      if (snapshot.status !== 'online' || this.pending.session !== snapshot.session || Date.now() - this.pending.since > 15000) {
        this.setMessage('Command outcome unknown. Check Tidal before sending another command.', 'warning');
        this.pending = null;
      } else if (snapshot.ack?.id === this.pending.id && ['applied', 'rejected', 'uncertain'].includes(snapshot.ack.status)) {
        const { status, message } = snapshot.ack;
        const { action } = this.pending;
        this.pending = null;
        if (status === 'applied' && action !== 'hush') {
          this.setMessage('');
          console.log('[Tidal Clock]', message || 'Command applied.');
        } else {
          this.setMessage(message || `Command ${status}.`, status === 'applied' ? 'success' : status === 'rejected' ? 'error' : 'warning');
        }
      }
    }
    if (changedSession) {
      this.clearConfirmation(false);
      this.closeEditor(false);
    }
    this.livePosition = null;
    this.liveConfig = null;
    this.arrangementError = null;
    if (snapshot.status === 'online') {
      try {
        this.liveConfig = { ...arrangement(rawSettings()), bpm: snapshot.bpm, beatsPerCycle: snapshot.beatsPerCycle };
        this.livePosition = position(snapshot.cycle, this.liveConfig);
      } catch (error) {
        this.arrangementError = error.message + ' Check arrangement settings.';
      }
    }
    this.render();
  },

  render() {
    if (!this.panel) return;
    const live = this.snapshot?.status === 'online';
    const p = this.livePosition;
    const seekable = this.canSeek();
    const editable = this.online();
    const confirmation = !!this.confirmation;
    this.connection.textContent = this.snapshot?.status === 'conflict' ? 'Clock conflict' :
      live ? (this.snapshot.link ? 'Live · Link configured on' : 'Live · Link configured off') : 'Clock offline';
    this.connection.classList.toggle('is-live', live);
    this.connection.classList.toggle('is-warning', this.snapshot?.status === 'conflict');
    this.values.bpm.textContent = live ? formatNumber(this.snapshot.bpm) : '—';
    this.values.cycle.textContent = live ? Math.floor(this.snapshot.cycle) : '—';
    this.values.beat.textContent = live ? beatInCycle(this.snapshot.cycle, this.snapshot.beatsPerCycle) : '—';
    this.suffixes.beat.textContent = live ? '/ ' + formatNumber(this.snapshot.beatsPerCycle) : '';
    if (p && live) {
      const config = this.liveConfig;
      this.values.movement.textContent = p.movement;
      this.values.section.textContent = p.section;
      this.values.bar.textContent = p.bar;
      this.suffixes.movement.textContent = '/ ' + config.movements;
      this.suffixes.section.textContent = '/ ' + config.sectionsPerMovement;
      this.suffixes.bar.textContent = '/ ' + config.cyclesPerSection;
      this.values.elapsed.textContent = mmss(p.seconds);
      this.suffixes.elapsed.textContent = '/ ' + mmss(p.totalSeconds);
      this.values.remaining.textContent = mmss(p.remainingSeconds);
      this.pass.textContent = 'Pass ' + p.repetition;
      const single = config.movements === 1;
      const bands = single ? config.sectionsPerMovement : config.movements;
      const divisions = single ? config.total : config.movements * config.sectionsPerMovement;
      this.rail.style.backgroundSize = `${100 / divisions}% 8px, ${600 / bands}% 8px`;
      this.rail.setAttribute('aria-valuemax', config.total - 1);
      this.rail.setAttribute('aria-valuenow', Math.max(0, p.cycle) % config.total);
      this.rail.setAttribute('aria-valuetext', this.values.elapsed.textContent + ' of ' + mmss(p.totalSeconds));
      this.progress.style.width = (p.progress * 100).toFixed(3) + '%';
      this.toggle.textContent = `Tidal · C${Math.floor(this.snapshot.cycle)} · M${p.movement}/${config.movements} · S${p.section}/${config.sectionsPerMovement} · ${mmss(p.seconds)}/${mmss(p.totalSeconds)}`;
    } else {
      for (const key of ['movement', 'section', 'bar', 'elapsed', 'remaining']) {
        this.values[key].textContent = '—';
        this.suffixes[key].textContent = '';
      }
      this.pass.textContent = '';
      this.sectionPreview.hidden = true;
      this.rail.style.backgroundSize = '0 0';
      this.rail.setAttribute('aria-valuenow', '0');
      this.rail.setAttribute('aria-valuetext', 'Unavailable');
      this.progress.style.width = '0%';
      this.toggle.textContent = live ? `Tidal · C${Math.floor(this.snapshot.cycle)} · arrangement unavailable` : (this.snapshot?.status === 'conflict' ? 'Tidal · clock conflict' : 'Tidal · waiting for clock');
    }
    this.rail.tabIndex = seekable && !this.editor ? 0 : -1;
    this.rail.setAttribute('aria-disabled', this.rail.tabIndex < 0);
    for (const [key, control] of Object.entries(this.editButtons)) control.disabled = !this.canEdit(key) || !!this.editor;
    for (const [unit, { previous, next }] of Object.entries(this.navigation)) {
      const limit = unit === 'movement' ? this.liveConfig?.movements : this.liveConfig?.sectionsPerMovement;
      previous.hidden = next.hidden = limit === 1;
      previous.disabled = !seekable || !!this.editor || p[unit] === 1;
      next.disabled = !seekable || !!this.editor || p[unit] === limit;
    }
    this.resetButton.disabled = !editable || !!this.editor;
    this.hushButton.disabled = !editable;
    this.settingsApply.disabled = !!this.pending || confirmation;
    if (this.editor) {
      const disabled = !this.canEdit(this.editor.field);
      this.editorApply.disabled = disabled;
      this.editorInput.disabled = disabled;
    }
    this.hint.textContent = live && this.arrangementError ? this.arrangementError : live && this.snapshot.cycle < 0 ? 'Tidal is before cycle zero.' : live ? '' : (this.snapshot?.message || 'Check the Tidal console, then Stop Clock and Start Clock to reconnect.');
  },

  stop() {
    clearInterval(this.timer);
    this.timer = null;
    this.tile?.destroy();
    this.panel?.destroy();
    this.tile = this.panel = this.item = this.toggle = null;
    if (this.pending) atom.notifications.addWarning('Clock stopped with an unconfirmed command. Check Tidal before retrying.');
    for (const key of [
      'values', 'suffixes', 'editButtons', 'connection', 'pass', 'rail', 'sectionPreview', 'progress',
      'navigation', 'resetButton', 'hushButton', 'editorForm', 'editorLabel', 'editorInput',
      'editorApply', 'editorContext', 'confirmBox', 'confirmText', 'confirmButton', 'confirmCancel',
      'message', 'hint', 'settingInputs', 'settingsApply', 'livePosition', 'liveConfig', 'arrangementError'
    ]) this[key] = null;
    try {
      if (this.token && writable(this.session)) this.session.writeLine('tidalPulsarStop ' + JSON.stringify(this.token));
    } catch (error) {
      atom.notifications.addWarning('Could not stop the clock bridge', { detail: error.message });
    }
    this.session = this.bridge = this.token = this.snapshot = null;
    this.pending = this.confirmation = this.editor = null;
  },

  deactivate() {
    this.commands?.dispose();
    this.stop();
    this.statusBar = null;
  }
};
