'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Bridge } = require('./bridge');
const { MIN_BPM, MAX_BPM, MAX_CYCLE, parseSetLength, parseCyclesPerSection, sectionPlan, railSpan, seekTarget, railFraction, motionAnchor, frameCycle, beatInCycle, timelinePosition, position, mmss, numberInput } = require('./position');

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
const lengthKey = 'pulsar-tidal-clock.setLength';
const sectionKey = 'pulsar-tidal-clock.cyclesPerSection';
const behaviorKey = 'pulsar-tidal-clock.endBehavior';
const fieldTitles = { bpm: 'BPM', cycle: 'Cycle', position: 'Position (MM:SS)' };
const rawSetLength = () => atom.config.get(lengthKey) ?? schema.setLength.default;
const rawCyclesPerSection = () => atom.config.get(sectionKey) ?? schema.cyclesPerSection.default;
const rawBehavior = () => atom.config.get(behaviorKey) ?? schema.endBehavior.default;
const savedSettings = () => ({ length: rawSetLength(), section: rawCyclesPerSection(), behavior: rawBehavior() });
const SECTION_COLORS = ['#51d6b0', '#62b9ff', '#ac92ff', '#ed86b9', '#ff996c', '#ebcd62'];
const formatNumber = value => String(Number(value.toFixed(3)));
const linkCommand = action => ['link-enable', 'link-disable', 'link-toggle'].includes(action);

// Match mmss's tolerance for floating-point arithmetic near a whole second.
const SECOND_ROUNDING_TOLERANCE = 1e-7;

function countdownSeconds(seconds) {
  return seconds > 0 ? Math.max(1, Math.ceil(seconds - SECOND_ROUNDING_TOLERANCE)) : 0;
}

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
  provideClock() { return this.transport.api; },
  activate() {
    this.transport = require('./transport')(this, currentSession);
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
      'pulsar-tidal-clock:link-enable': () => this.prepareCommand('link-enable'),
      'pulsar-tidal-clock:link-disable': () => this.prepareCommand('link-disable'),
      'pulsar-tidal-clock:link-toggle': () => this.prepareCommand('link-toggle'),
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
    this.bootSessions?.add(session);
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
    this.captions[key] = name;
    this.values[key] = element('span', 'tidal-clock-value', '—');
    this.suffixes[key] = element('span', 'tidal-clock-suffix');
    const valueRow = element('span', 'tidal-clock-value-row');
    valueRow.append(this.values[key], this.suffixes[key]);
    block.append(name, valueRow);
    parent.appendChild(block);
  },

  createDisplay() {
    this.pending = null;
    this.confirmation = null;
    this.editor = null;
    this.settingsDirty = false;
    this.snapshot = null;
    this.livePosition = null;
    this.liveConfig = null;
    this.lengthError = null;
    this.liveGrid = null;
    this.sections = null;
    this.currentSection = null;
    this.sectionError = null;
    this.startedAt = null;
    this.timingSession = null;
    this.railPress = null;
    this.item = element('div', 'inline-block tidal-clock-tile');
    this.toggle = button('Tidal · waiting for clock', () => this.setPanelVisible(!this.panel.isVisible()), 'tidal-clock-toggle');
    this.toggle.setAttribute('aria-expanded', 'false');
    this.item.appendChild(this.toggle);

    const root = element('section', 'tidal-clock-panel');
    root.setAttribute('aria-label', 'Tidal performance clock');
    this.connection = element('span', 'tidal-clock-connection', 'Waiting for clock');
    const close = button('Close', () => this.setPanelVisible(false));
    this.overflow = element('div', 'tidal-clock-overflow');
    this.overflow.hidden = true;

    this.values = {};
    this.captions = {};
    this.suffixes = {};
    this.editButtons = {};
    const metrics = element('div', 'tidal-clock-metrics');
    const liveValues = element('div', 'tidal-clock-values tidal-clock-live-group');
    this.metric(liveValues, 'bpm', 'BPM', true);
    this.metric(liveValues, 'beat', 'Beat');
    this.metric(liveValues, 'bar', 'Bar');

    const sectionStepper = element('div', 'tidal-clock-stepper');
    this.previousSectionButton = button('', () => this.navigateSection(-1), 'tidal-clock-arrow');
    this.nextSectionButton = button('', () => this.navigateSection(1), 'tidal-clock-arrow');
    this.previousSectionButton.title = 'Previous section';
    this.nextSectionButton.title = 'Next section';
    for (const control of [this.previousSectionButton, this.nextSectionButton]) {
      control.setAttribute('aria-label', control.title);
    }
    sectionStepper.appendChild(this.previousSectionButton);
    this.metric(sectionStepper, 'section', 'Section');
    sectionStepper.appendChild(this.nextSectionButton);
    liveValues.appendChild(sectionStepper);

    const setValues = element('div', 'tidal-clock-values tidal-clock-set-group');
    this.metric(setValues, 'position', 'Position (time)', true);
    this.metric(setValues, 'cycle', 'Position (cycle)', true);
    const rail = element('div', 'tidal-clock-rail');
    this.rail = rail;
    this.hoverLabel = element('div', 'tidal-clock-hover');
    this.hoverLabel.hidden = true;
    rail.addEventListener('mousemove', event => this.showHover(event.clientX));
    rail.addEventListener('mouseleave', () => this.showHover(null));
    rail.addEventListener('pointerdown', event => {
      if (event.button === 0 && event.isPrimary !== false) this.railPress = this.railContext() || false;
    });
    rail.addEventListener('pointercancel', () => { this.railPress = false; });
    rail.addEventListener('click', event => {
      const press = this.railPress;
      this.railPress = null;
      if (press !== null && press !== this.railContext()) return;
      const cycle = this.pointerCycle(event.clientX);
      if (cycle !== null) this.seekOnRail(() => cycle);
    });
    rail.addEventListener('keydown', event => {
      if (!this.canSeek() || this.editor) return;
      const steps = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 };
      const key = event.key;
      if (key !== 'Home' && key !== 'End' && !Object.hasOwn(steps, key)) return;
      event.preventDefault();
      event.stopPropagation();
      this.seekOnRail((total, current) => key === 'Home' ? 0 : key === 'End' ? total : current + steps[key]);
    });
    this.sectionCanvas = element('canvas', 'tidal-clock-section-grid');
    this.sectionCanvas.setAttribute('aria-hidden', 'true');
    this.sectionCanvas.height = 18;
    this.progress = element('div', 'tidal-clock-progress');
    this.playhead = element('div', 'tidal-clock-playhead');
    rail.append(this.sectionCanvas, this.progress, this.playhead);
    const timeline = element('div', 'tidal-clock-timeline');
    timeline.append(rail, this.hoverLabel);
    root.append(metrics, timeline, this.overflow);

    const transport = element('div', 'tidal-clock-transport');
    this.resetButton = button('Reset cycle', () => this.prepareCommand('reset'));
    this.resetButton.title = 'Seek Tidal to cycle zero and restart elapsed time on acknowledgement; patterns continue';
    this.hushButton = button('Hush', () => this.prepareCommand('hush'), 'btn btn-sm btn-error');
    this.hushButton.title = 'Silence active patterns; already scheduled events and tails can continue';
    this.linkButton = button('Link unavailable', () => this.prepareCommand('link-toggle'), 'btn btn-sm tidal-clock-link');
    transport.append(this.connection, this.linkButton, this.resetButton, this.hushButton, close);
    metrics.append(liveValues, setValues, transport);

    this.editorForm = element('form', 'tidal-clock-editor');
    this.editorForm.hidden = true;
    this.editorLabel = element('label', 'tidal-clock-editor-label');
    this.editorInput = element('input', 'tidal-clock-input native-key-bindings');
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

    const settingsForm = element('form', 'tidal-clock-settings-form');
    settingsForm.id = 'tidal-clock-settings';
    settingsForm.hidden = true;
    const settingsButton = button('', () => {
      settingsForm.hidden = !settingsForm.hidden;
      settingsButton.setAttribute('aria-expanded', String(!settingsForm.hidden));
    }, 'tidal-clock-settings-button icon icon-gear');
    settingsButton.title = 'Set length, section size and end behavior';
    settingsButton.setAttribute('aria-label', settingsButton.title);
    settingsButton.setAttribute('aria-controls', settingsForm.id);
    settingsButton.setAttribute('aria-expanded', 'false');
    const setControls = element('div', 'tidal-clock-set-controls');
    this.passLabel = element('span', 'tidal-clock-pass');
    setControls.append(this.passLabel, settingsButton);
    setValues.appendChild(setControls);
    const label = element('label', 'tidal-clock-setting', 'Set length');
    const input = element('input', 'tidal-clock-input native-key-bindings');
    this.lengthInput = input;
    input.type = 'text';
    input.autocomplete = 'off';
    input.setAttribute('aria-describedby', 'tidal-clock-length-hint tidal-clock-length-feedback');
    label.appendChild(input);
    const sectionLabel = element('label', 'tidal-clock-setting', 'Cycles per section');
    this.sectionInput = element('input', 'tidal-clock-input native-key-bindings');
    this.sectionInput.type = 'text';
    this.sectionInput.autocomplete = 'off';
    this.sectionInput.setAttribute('aria-describedby', 'tidal-clock-section-hint tidal-clock-length-feedback');
    sectionLabel.appendChild(this.sectionInput);
    const behaviorLabel = element('label', 'tidal-clock-setting', 'At set end');
    this.behaviorInput = element('select', 'tidal-clock-input native-key-bindings');
    for (const value of schema.endBehavior.enum) {
      const option = element('option', '', value === 'passes' ? 'Passes' : 'Overtime');
      option.value = value;
      this.behaviorInput.appendChild(option);
    }
    behaviorLabel.appendChild(this.behaviorInput);
    for (const field of [input, this.sectionInput, this.behaviorInput]) {
      field.addEventListener('input', () => {
        this.settingsDirty = true;
        this.settingsFeedback.textContent = '';
        field.removeAttribute('aria-invalid');
      });
    }
    settingsForm.append(label, sectionLabel, behaviorLabel);
    const hint = element('span', 'tidal-clock-context', 'MM:SS for time, or a whole number for cycles.');
    hint.id = 'tidal-clock-length-hint';
    const sectionHint = element('span', 'tidal-clock-context', 'Sections: 8 or a repeating list like 8 16 8 32.');
    sectionHint.id = 'tidal-clock-section-hint';
    this.settingsFeedback = element('span', 'tidal-clock-context tidal-clock-settings-feedback');
    this.settingsFeedback.id = 'tidal-clock-length-feedback';
    this.settingsFeedback.setAttribute('role', 'status');
    this.settingsApply = element('button', 'btn btn-sm', 'Apply settings');
    this.settingsApply.type = 'submit';
    const cancelSettings = button('Cancel edits', () => this.cancelSettings());
    settingsForm.append(this.settingsApply, cancelSettings, hint, sectionHint, this.settingsFeedback);
    settingsForm.addEventListener('submit', event => { event.preventDefault(); this.applySettings(); });
    settingsForm.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.cancelSettings(); }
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
    if (visible) {
      this.panel.show();
      this.renderSectionGrid();
      this.paintMotion();
    }
    else {
      this.closeEditor(false);
      this.clearConfirmation(false);
      this.showHover(null);
      if (this.railPress !== null) this.railPress = false;
      this.panel.hide();
      this.cancelMotion();
    }
    this.toggle.setAttribute('aria-expanded', String(visible));
  },

  logStatus(message) {
    console.log('[Tidal Clock]', message);
  },

  syncSettings(force = false) {
    if (this.settingsDirty) return;
    const saved = savedSettings();
    if (!force && ((document.activeElement === this.lengthInput && this.lengthInput.value !== String(saved.length)) ||
        (document.activeElement === this.sectionInput && this.sectionInput.value !== String(saved.section)))) return;
    this.settingsBaseline = saved;
    if (this.lengthInput.value !== String(saved.length)) this.lengthInput.value = saved.length;
    if (this.sectionInput.value !== String(saved.section)) this.sectionInput.value = saved.section;
    if (this.behaviorInput.value !== saved.behavior) this.behaviorInput.value = saved.behavior;
  },

  cancelSettings() {
    this.settingsDirty = false;
    this.syncSettings(true);
    this.settingsFeedback.textContent = '';
    this.lengthInput.removeAttribute('aria-invalid');
    this.sectionInput.removeAttribute('aria-invalid');
    this.behaviorInput.removeAttribute('aria-invalid');
  },

  saveLength(config, options) {
    const target = this.resolveTarget(config, options);
    if (target?.error) throw target.error;
    atom.config.set(lengthKey, config.value);
    this.target = target;
  },

  applySettings() {
    if (this.pending || this.confirmation) {
      this.settingsFeedback.textContent = 'Finish the pending command before changing settings.';
      return;
    }
    let field = this.lengthInput;
    try {
      const config = parseSetLength(this.lengthInput.value);
      field = this.sectionInput;
      const sectionSize = parseCyclesPerSection(this.sectionInput.value);
      field = this.behaviorInput;
      const behavior = field.value;
      if (!schema.endBehavior.enum.includes(behavior)) throw new Error('Select Passes or Overtime.');
      // Keep the submitted draft intact while checking for concurrent Tidal edits.
      this.settingsDirty = true;
      this.update();
      if (!this.panel) return;
      const saved = savedSettings();
      if (this.settingsBaseline.length !== saved.length || this.settingsBaseline.section !== saved.section ||
          this.settingsBaseline.behavior !== saved.behavior) {
        this.settingsBaseline = saved;
        this.settingsFeedback.textContent = 'Saved settings changed. Review the draft and apply again.';
        this.logStatus(this.settingsFeedback.textContent);
        return;
      }
      field = this.lengthInput;
      this.saveLength(config);
      atom.config.set(sectionKey, sectionSize);
      atom.config.set(behaviorKey, behavior);
      this.cancelSettings();
      this.settingsFeedback.textContent = 'Settings saved.';
      this.logStatus('Settings saved. Tidal position is unchanged.');
      this.refreshDisplay();
    } catch (error) {
      field.setAttribute('aria-invalid', 'true');
      this.settingsFeedback.textContent = error.message;
      this.logStatus(error.message);
    }
  },

  online() { return this.snapshot?.status === 'online' && this.snapshot.ack?.status !== 'accepted' && !this.pending && !this.confirmation; },
  knownLink() { return typeof this.snapshot?.link === 'boolean' && Number.isSafeInteger(this.snapshot.linkRevision); },
  canControl(action) { return this.online() && (action === 'hush' || this.knownLink()); },
  canSeek() { return this.canControl('seek') && !!this.livePosition && this.span > 0; },
  canEdit(field) { return Object.hasOwn(fieldTitles, field) && this.canControl('seek') && (field !== 'position' || !!this.livePosition); },

  editContext(key) {
    const { session, link, linkRevision, bpm } = this.snapshot;
    const parts = [session, link, linkRevision];
    if (key === 'bpm') parts.push(formatNumber(bpm));
    if (key === 'position') parts.push(bpm, this.snapshot.beatsPerCycle, this.span, this.livePosition.pass);
    return parts.join('|');
  },

  describeEditor() {
    if (this.editor.field === 'bpm') return this.snapshot.link ? 'Changing BPM can change Link peers.' : 'Apply a live Tidal tempo.';
    if (this.editor.field === 'position') {
      const origin = this.livePosition.pass ? `Pass ${this.livePosition.pass}` : 'From cycle zero';
      return `${origin} at ${this.snapshot.bpm} BPM, ${this.snapshot.beatsPerCycle} beats/cycle.`;
    }
    return 'Absolute cycle, starting at zero.';
  },

  openEditor(field) {
    if (!this.canEdit(field)) return;
    const value = field === 'position' ? mmss(this.livePosition.seconds) :
      field === 'bpm' ? formatNumber(this.snapshot.bpm) : Math.max(0, Math.floor(this.snapshot.cycle));
    this.editor = { field, baseline: this.editContext(field) };
    this.editorLabel.textContent = fieldTitles[field];
    this.editorInput.value = value;
    this.editorInput.inputMode = field === 'position' ? 'text' : 'decimal';
    this.editorContext.textContent = this.describeEditor();
    this.editorForm.hidden = false;
    this.render();
    this.editorInput.focus();
    this.editorInput.select();
  },

  closeEditor(restoreFocus, render = true) {
    if (!this.editor) return;
    const control = this.editButtons[this.editor.field];
    const linkedConfirmation = this.confirmation?.editor === this.editor;
    this.editor = null;
    this.editorForm.hidden = true;
    if (linkedConfirmation) this.clearConfirmation(false, render);
    else if (render) this.render();
    if (restoreFocus) {
      this.logStatus('Edit cancelled.');
      if (!control.disabled) control.focus();
    }
  },

  validateEditorContext(editor) {
    if (!editor || this.editor !== editor) return false;
    if (!this.canEdit(editor.field)) return false;
    const current = this.editContext(editor.field);
    if (editor.baseline === current) return true;
    editor.baseline = current;
    this.editorContext.textContent = this.describeEditor();
    this.logStatus('Live edit context changed. Review the target and apply again.');
    this.editorInput.focus();
    return false;
  },

  applyEditor() {
    if (!this.editor) return;
    const editor = this.editor;
    this.update();
    if (!this.validateEditorContext(editor)) return;
    const { field } = editor;
    try {
      const value = field === 'bpm' ? numberInput(this.editorInput.value, 'BPM', MIN_BPM, MAX_BPM) :
        field === 'position' ? seekTarget(this.editorInput.value, this.snapshot, this.livePosition) :
        numberInput(this.editorInput.value, 'Cycle', 0, MAX_CYCLE);
      this.prepareCommand(field === 'bpm' ? 'bpm' : 'seek', value,
        field === 'position' ? { requireSameRate: true, passSpan: this.passSpan } : undefined);
    } catch (error) { this.logStatus(error.message); }
  },

  pointerCycle(x, rect = this.rail.getBoundingClientRect()) {
    if (!this.livePosition || !rect.width || !this.span) return null;
    // The right border itself isn't hit-testable. Reserve the final pixel for End.
    if (x >= rect.left + rect.width - 1) return this.span;
    return Math.floor(Math.max(0, (x - rect.left) / rect.width) * this.span);
  },

  showHover(x) {
    this.hoverX = x;
    this.hoverLabel.hidden = true;
    if (x == null || !this.livePosition) return;
    const rect = this.rail.getBoundingClientRect();
    const cycle = this.pointerCycle(x, rect);
    if (cycle === null) return;
    const next = this.livePosition.pass && cycle === this.span;
    const section = this.sections ? 'Section ' + this.sections.at(next ? 0 : cycle).index + ' · ' : '';
    this.hoverLabel.textContent = section + 'Cycle ' + formatNumber(this.livePosition.start + cycle);
    this.hoverLabel.hidden = false;
    const width = this.hoverLabel.offsetWidth;
    this.hoverLabel.style.left = Math.max(0, Math.min(rect.width - width, x - rect.left - width / 2)) + 'px';
  },

  railContext() {
    if (!this.panel?.isVisible() || !this.canSeek() || this.editor) return null;
    const { session, link, linkRevision } = this.snapshot;
    const { left, width } = this.rail.getBoundingClientRect();
    return JSON.stringify([session, link, linkRevision, this.span, this.livePosition.pass, this.liveConfig.value, this.sections?.value, left, width]);
  },

  seekOnRail(getTarget) {
    const context = this.railContext();
    if (!context) return;
    const span = this.span;
    this.update();
    if (context !== this.railContext()) return;
    // A fractional End is one keypress beyond the last whole cycle.
    const { current: offset, start } = this.livePosition;
    const current = offset >= span ? Math.ceil(span) : Math.floor(offset);
    const target = start + Math.max(0, Math.min(span, getTarget(span, current)));
    if (target <= MAX_CYCLE) this.sendCommand('seek', target, { passSpan: this.passSpan });
  },

  sectionTarget(direction) {
    if (!this.canSeek() || this.editor || !this.livePosition || !this.currentSection) return null;
    const { start, end } = this.currentSection;
    if (direction === 1 ? end >= this.span : start === 0) return null;
    const offset = direction === 1 ? end : this.sections.at(start - 1).start;
    const target = this.livePosition.start + offset;
    return target <= MAX_CYCLE ? target : null;
  },

  navigateSection(direction) {
    if (this.sectionTarget(direction) === null) return;
    const { session, link, linkRevision } = this.snapshot;
    const { value } = this.liveConfig;
    const sections = this.sections.value;
    const { pass } = this.livePosition;
    this.update();
    const target = this.sectionTarget(direction);
    if (target === null || session !== this.snapshot.session || link !== this.snapshot.link || linkRevision !== this.snapshot.linkRevision ||
        value !== this.liveConfig.value || sections !== this.sections.value || pass !== this.livePosition.pass) return;
    this.sendCommand('seek', target, { passSpan: this.passSpan });
  },

  showConfirmation(command) {
    const { action, value } = command;
    const text = action === 'bpm' ? `Set ${formatNumber(value)} BPM` : action === 'reset' ? 'Reset to cycle zero and restart elapsed time' : `Seek to cycle ${formatNumber(value)}`;
    this.confirmation = command;
    this.confirmText.textContent = `${text}?${this.snapshot.link ? ' Link is on; this may affect peer timing.' : ''}`;
    this.confirmBox.hidden = false;
    this.render();
    this.confirmButton.focus();
  },

  prepareCommand(action, value, options) {
    if (!this.canControl(action) || (linkCommand(action) && this.editor)) return;
    if (action === 'link-toggle') action = this.snapshot.link ? 'link-disable' : 'link-enable';
    if (this.snapshot.link && action !== 'hush' && !linkCommand(action)) {
      this.showConfirmation({ action, value, options, session: this.snapshot.session, link: this.snapshot.link,
        linkRevision: this.snapshot.linkRevision, editor: this.editor, focus: document.activeElement });
      return;
    }
    this.sendCommand(action, value, options);
  },

  clearConfirmation(restoreFocus, render = true) {
    if (!this.confirmation) return;
    const focus = this.confirmation.focus;
    this.confirmation = null;
    this.confirmBox.hidden = true;
    if (render) this.render();
    if (restoreFocus && focus && !focus.disabled) focus.focus();
  },

  confirmCommand() {
    const command = this.confirmation;
    if (!command) return;
    this.update();
    if (!this.panel) return;
    if (this.confirmation !== command) {
      this.logStatus('Clock session changed. Review and apply again.');
      return;
    }
    this.clearConfirmation(false);
    if (!this.online() || this.snapshot.session !== command.session) {
      this.logStatus('Clock unavailable. Review and apply again.');
      return;
    }
    if (command.editor && !this.validateEditorContext(command.editor)) return;
    if (this.snapshot.link !== command.link || this.snapshot.linkRevision !== command.linkRevision) {
      this.logStatus('Link state changed. Review and apply again.');
      return;
    }
    this.sendCommand(command.action, command.value, command.options);
  },

  sendCommand(action, value, options) {
    if (!this.canControl(action)) return;
    if (currentSession() !== this.session) {
      this.stop();
      atom.notifications.addWarning('The selected Tidal session changed. Start Clock in the intended session.');
      return;
    }
    try {
      const id = this.bridge.send(this.snapshot, action, value, options);
      this.pending = { id, action, session: this.snapshot.session, since: Date.now() };
      this.closeEditor(false, false);
      this.logStatus('Command sent. Waiting for Tidal confirmation.');
    } catch (error) { this.logStatus(error.message); }
    this.render();
  },

  update() {
    if (!this.panel) return;
    if (!this.session || currentSession() !== this.session) {
      this.stop();
      return;
    }
    const panel = this.panel;
    const changedSession = this.reconcileHeartbeat(this.bridge.read());
    this.refreshDisplay();
    if (changedSession && this.panel === panel) this.closeEditor(false);
  },

  reconcileHeartbeat(snapshot) {
    const now = performance.now();
    const wallAt = Date.now();
    const prior = this.highWater;
    const sameSession = snapshot.status === 'online' && snapshot.session === prior?.session;
    const regressed = sameSession && snapshot.sequence < prior.sequence;
    const duplicate = sameSession && snapshot.sequence === prior.sequence;
    const fresh = snapshot.status === 'online' && !regressed && !duplicate;
    const unusable = regressed || (duplicate && this.snapshot?.status !== 'online');
    if (unusable) snapshot = { status: 'offline', message: 'Waiting for a newer clock heartbeat.' };
    else if (duplicate) snapshot = prior;
    else if (fresh) this.highWater = snapshot;
    const recovering = this.snapshot?.status !== 'online';
    const changedSession = !recovering && (snapshot.status !== 'online' || snapshot.session !== this.snapshot.session);
    this.snapshot = snapshot;
    // Invalidate before rendering or publishing a replacement snapshot to
    // subscribers, even if a later heartbeat returns to the same Link value.
    if (this.confirmation && (changedSession ||
        snapshot.link !== this.confirmation.link ||
        snapshot.linkRevision !== this.confirmation.linkRevision)) {
      this.clearConfirmation(false, false);
      this.logStatus('Link state or Clock session changed. Review and apply again.');
    }
    if (snapshot.status === 'online' && snapshot.session !== this.timingSession) {
      this.timingSession = snapshot.session;
      this.startedAt = now;
      this.target = null;
    }
    let discontinuity = false;
    if (this.pending) {
      if ((!unusable && (snapshot.status !== 'online' || this.pending.session !== snapshot.session)) || wallAt - this.pending.since > 15000) {
        this.logStatus('Command outcome unknown. Check Tidal before sending another command.');
        this.pending = null;
      } else if (fresh && snapshot.ack?.id === this.pending.id && ['applied', 'rejected', 'uncertain'].includes(snapshot.ack.status)) {
        const { status, message } = snapshot.ack;
        discontinuity = status === 'applied' && ['reset', 'seek'].includes(this.pending.action);
        if (status === 'applied' && this.pending.action === 'reset') {
          this.startedAt = now;
          this.target = null;
        }
        this.pending = null;
        this.logStatus(message || `Command ${status}.`);
      }
    }
    // The bridge repeats its latest edit so a missed heartbeat can't lose it.
    // Apply each call once, leaving subsequent dashboard changes in place.
    const edit = snapshot.lengthEdit;
    if (fresh && edit && (!sameSession || edit.revision > (prior.lengthEdit?.revision ?? 0))) {
      try {
        this.saveLength(parseSetLength(edit.value), { rebase: true });
      } catch (error) {
        this.logStatus(`setLength rejected: ${error.message}`);
      }
    }
    const sectionEdit = snapshot.sectionEdit;
    if (fresh && sectionEdit && (!sameSession || sectionEdit.revision > (prior.sectionEdit?.revision ?? 0))) {
      try {
        atom.config.set(sectionKey, parseCyclesPerSection(sectionEdit.value));
      } catch (error) {
        this.logStatus(`setCyclesPerSection rejected: ${error.message}`);
      }
    }
    this.syncSettings();
    // Keep the last accepted timestamp across gaps, but do not blend across a recovery.
    if (fresh) this.anchor = motionAnchor(snapshot, now, wallAt, this.anchor, discontinuity || recovering);
    return changedSession;
  },

  get span() { return this.target?.span; },
  get passSpan() { return this.livePosition?.pass ? this.span : undefined; },

  resolveTarget(config, { rebase = false } = {}) {
    // Cache a failed offline conversion too: a tempo edit must not activate it.
    if (!rebase && config.value === this.target?.value) return this.target;
    if (this.snapshot.status !== 'online') return null;
    try {
      return { value: config.value, span: railSpan(config, this.snapshot) };
    } catch (error) {
      return { value: config.value, error };
    }
  },

  refreshDisplay() {
    this.deriveDisplay();
    this.render();
    this.transport?.publish();
  },

  deriveDisplay() {
    const snapshot = this.snapshot;
    this.livePosition = null;
    this.liveConfig = null;
    this.lengthError = null;
    this.liveGrid = null;
    this.currentSection = null;
    this.sectionError = null;
    try {
      const raw = rawCyclesPerSection();
      if (this.sections?.value !== raw) this.sections = sectionPlan(raw);
    } catch (error) {
      this.sections = null;
      this.sectionError = error.message;
    }
    try {
      const config = parseSetLength(rawSetLength());
      this.liveConfig = config;
      // Reuse the committed span across ordinary tempo and meter changes.
      this.target = this.resolveTarget(config);
      if (this.target?.error) throw this.target.error;
      if (snapshot.status === 'online') {
        this.livePosition = position(snapshot.cycle, snapshot, this.span, rawBehavior());
        if (this.sections) {
          this.liveGrid = { cycleSpan: this.span, cyclesPerSection: this.sections.value, count: this.sections.count(this.span) };
        }
      }
    } catch (error) {
      this.livePosition = null;
      if (!this.liveConfig) this.target = null;
      this.lengthError = error.message;
    }
    if (snapshot.status === 'online' && this.sections) {
      try {
        this.currentSection = this.sections.at(this.livePosition?.current ?? snapshot.cycle);
      } catch (error) { this.sectionError = error.message; }
    }
  },

  cancelMotion() {
    if (this.motionFrame != null) cancelAnimationFrame(this.motionFrame);
    this.motionFrame = null;
  },

  paintMotion() {
    this.cancelMotion();
    if (!this.panel?.isVisible() || !this.livePosition || !this.anchor) return;
    const now = performance.now();
    const cycle = frameCycle(this.anchor, now);
    const { current } = timelinePosition(cycle, this.span, !!this.livePosition.pass);
    const percent = (railFraction(current, this.span) * 100).toFixed(8) + '%';
    this.playhead.style.left = this.progress.style.width = percent;
    if (this.anchor.valid && now - this.anchor.receivedAt < this.anchor.horizon && (this.livePosition.pass || cycle < this.span)) {
      const panel = this.panel;
      const frame = requestAnimationFrame(() => {
        if (this.panel === panel && this.motionFrame === frame) {
          this.motionFrame = null;
          this.paintMotion();
        }
      });
      this.motionFrame = frame;
    }
  },

  renderSectionGrid() {
    const canvas = this.sectionCanvas;
    const grid = this.liveGrid;
    this.rail.classList.toggle('has-sections', !!grid);
    const density = window.devicePixelRatio || 1;
    const width = Math.min(4096, Math.round(canvas.clientWidth * density));
    if (!width) {
      // The panel may be hidden. Drop the old paint until it is visible again.
      if (canvas.width) canvas.width = 0;
      this.gridPaintKey = null;
      return;
    }
    const height = Math.max(1, Math.round(18 * density));
    const key = [width, height, grid?.cycleSpan, grid?.cyclesPerSection].join('|');
    if (this.gridPaintKey === key) return;
    this.gridPaintKey = key;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!grid) return;

    const { cycleSpan, count } = grid;
    const cycleWidth = width / cycleSpan;
    // At less than two pixels per section the palette would alias into stripes.
    const dense = width < count * 2;
    const showDividers = cycleWidth >= 3;
    let previousCycle = null;
    for (let x = 0; x < width; x++) {
      const cycle = ((x + 0.5) / width) * cycleSpan;
      const wholeCycle = Math.floor(cycle);
      ctx.fillStyle = dense ? '#9aafbe' : SECTION_COLORS[(this.sections.at(wholeCycle).index - 1) % SECTION_COLORS.length];
      ctx.fillRect(x, 0, 1, canvas.height);
      if (showDividers && previousCycle !== null && wholeCycle !== previousCycle) {
        ctx.fillStyle = 'rgba(20, 24, 30, 0.64)';
        ctx.fillRect(x, 0, 1, canvas.height);
      }
      previousCycle = wholeCycle;
    }
  },

  render() {
    if (!this.panel) return;
    const live = this.snapshot?.status === 'online';
    const p = this.livePosition;
    const seekable = this.canSeek();
    const editable = this.canControl('reset');
    const confirmation = !!this.confirmation;
    this.connection.textContent = this.snapshot?.status === 'conflict' ? 'Clock conflict' :
      live ? 'Live' : 'Clock offline';
    const knownLink = live && this.knownLink();
    const enabled = knownLink && this.snapshot.link;
    this.linkButton.textContent = knownLink ? (enabled ? 'Link on' : 'Link off') : 'Link unavailable';
    this.linkButton.setAttribute('aria-label', knownLink ? 'Ableton Link' : 'Ableton Link unavailable');
    if (knownLink) this.linkButton.setAttribute('aria-pressed', String(enabled));
    else this.linkButton.removeAttribute('aria-pressed');
    this.linkButton.title = knownLink ? (enabled ? 'Disable Ableton Link' : 'Enable Ableton Link') : 'Waiting for reliable Link state';
    this.linkButton.classList.toggle('is-on', enabled);
    this.linkButton.disabled = !editable || !!this.editor;
    this.connection.classList.toggle('is-live', live);
    this.connection.classList.toggle('is-warning', this.snapshot?.status === 'conflict');
    this.values.bpm.textContent = live ? formatNumber(this.snapshot.bpm) : '—';
    this.values.cycle.textContent = live ? Math.floor(this.snapshot.cycle) : '—';
    this.values.beat.textContent = live ? beatInCycle(this.snapshot.cycle, this.snapshot.beatsPerCycle) : '—';
    this.suffixes.beat.textContent = live ? '/ ' + formatNumber(this.snapshot.beatsPerCycle) : '';
    this.passLabel.hidden = !p?.pass;
    this.passLabel.textContent = p?.pass ? `Pass ${p.pass}` : '';
    const section = this.currentSection;
    this.values.bar.textContent = section?.bar ?? '—';
    this.suffixes.bar.textContent = section ? '/ ' + section.size : '';
    const config = this.liveConfig;
    const estimate = ' (est.)';
    const overtime = !!p && p.overtimeSeconds > 0;
    this.suffixes.position.textContent = p ? '/ ' + mmss(p.totalSeconds) : '';
    this.suffixes.cycle.textContent = p ? '/ ' + formatNumber(this.span) : '';
    this.captions.position.textContent = this.lengthError ? 'Set length (invalid)' : 'Position (time)';
    this.editButtons.position.title = this.lengthError || (config ?
      `Edit time at current tempo · Set length: ${config.value}${config.mode === 'cycles' ? ' cycles' : ''}` : '');
    this.values.section.textContent = section?.index ?? '—';
    this.suffixes.section.textContent = this.liveGrid ? '/ ' + this.liveGrid.count : '';
    this.captions.section.textContent = this.sectionError ? 'Section (invalid)' : 'Section';
    this.values.section.title = this.sectionError || (this.sections ? this.sections.value + ' cycles per section' : '');
    this.previousSectionButton.disabled = this.sectionTarget(-1) === null;
    this.nextSectionButton.disabled = this.sectionTarget(1) === null;
    this.toggle.title = this.startedAt == null ? 'Open or close the Tidal performance clock' :
      'Elapsed: ' + mmss((performance.now() - this.startedAt) / 1000);
    this.rail.setAttribute('role', 'slider');
    this.rail.setAttribute('aria-label', 'Seek to cycle without confirmation');
    this.rail.setAttribute('aria-description', 'Click to seek immediately. This can affect Link peers. Arrow keys move one cycle. Home and End select the visible bounds.');
    this.rail.setAttribute('aria-valuemin', '0');
    this.rail.setAttribute('aria-valuemax', p ? this.span : 0);
    this.playhead.hidden = !p;
    this.showHover(live ? this.hoverX : null);
    this.rail.classList.toggle('is-overtime', overtime);
    this.renderSectionGrid();
    if (p && live) {
      this.values.position.textContent = mmss(p.seconds);
      const subsecondOvertime = overtime && p.overtimeSeconds + SECOND_ROUNDING_TOLERANCE < 1;
      const duration = subsecondOvertime ? '<1s' :
        mmss(overtime ? p.overtimeSeconds : countdownSeconds(p.remainingSeconds));
      const cycle = Math.min(this.span, p.current);
      const sliderValue = cycle === this.span ? cycle : Math.floor(cycle);
      const beyond = p.current > this.span;
      this.rail.setAttribute('aria-valuenow', sliderValue);
      this.rail.setAttribute('aria-valuetext', (p.pass ? `Pass ${p.pass} · ` : '') +
        'Cycle ' + (beyond ? this.snapshot.cycle : p.start + sliderValue) +
        (section ? ' · Section ' + section.index : ''));
      this.overflow.hidden = !beyond || !!this.sectionError || !!this.lengthError;
      const endLabel = 'Beyond bar · ends at cycle ';
      this.overflow.textContent = beyond ? endLabel + formatNumber(this.span) : '';
      if (beyond) this.rail.setAttribute('aria-valuetext', this.rail.getAttribute('aria-valuetext') + ' · ' + endLabel + this.span);
      this.paintMotion();
      const timeLeft = (overtime && !subsecondOvertime ? '+' : '') + duration;
      const sectionLabel = section ? ` · S${section.index}` : '';
      this.toggle.textContent = `Tidal · C${Math.floor(this.snapshot.cycle)}${sectionLabel} · ${timeLeft} ${overtime ? 'overtime' : 'left'}${estimate}`;
    } else {
      this.values.position.textContent = '—';
      this.rail.setAttribute('aria-valuenow', '0');
      this.rail.setAttribute('aria-valuetext', 'Unavailable');
      this.progress.style.width = '0%';
      this.overflow.hidden = true;
      this.cancelMotion();
      this.toggle.textContent = live ? `Tidal · C${Math.floor(this.snapshot.cycle)} · set length unavailable` : (this.snapshot?.status === 'conflict' ? 'Tidal · clock conflict' : 'Tidal · waiting for clock');
    }
    this.rail.tabIndex = seekable && !this.editor ? 0 : -1;
    this.rail.setAttribute('aria-disabled', this.rail.tabIndex < 0);
    if (this.railPress && this.railPress !== this.railContext()) this.railPress = false;
    for (const [key, control] of Object.entries(this.editButtons)) control.disabled = !this.canEdit(key) || !!this.editor;
    this.resetButton.disabled = !editable || !!this.editor;
    this.hushButton.disabled = !this.canControl('hush');
    this.settingsApply.disabled = !!this.pending || confirmation;
    if (this.editor) {
      const disabled = !this.canEdit(this.editor.field);
      this.editorApply.disabled = disabled;
      this.editorInput.disabled = disabled;
    }
    const error = this.lengthError || this.sectionError;
    const hint = live && error ? error : live && this.snapshot.cycle < 0 ? 'Tidal is before cycle zero.' : live ? '' : (this.snapshot?.message || 'Check the Tidal console, then Stop Clock and Start Clock to reconnect.');
    if (hint && hint !== this.lastHint) this.logStatus(hint);
    this.lastHint = hint;
  },

  stop() {
    this.cancelMotion();
    clearInterval(this.timer);
    this.timer = null;
    this.tile?.destroy();
    this.panel?.destroy();
    this.tile = this.panel = this.item = this.toggle = null;
    if (this.pending) atom.notifications.addWarning('Clock stopped with an unconfirmed command. Check Tidal before retrying.');
    for (const key of [
      'values', 'captions', 'suffixes', 'editButtons', 'connection', 'linkButton', 'rail', 'progress', 'resetButton', 'hushButton', 'editorForm', 'editorLabel', 'editorInput',
      'editorApply', 'editorContext', 'confirmBox', 'confirmText', 'confirmButton', 'confirmCancel',
      'lastHint', 'lengthInput', 'sectionInput', 'settingsFeedback', 'settingsApply', 'livePosition', 'liveConfig', 'lengthError',
      'playhead', 'hoverLabel', 'hoverX', 'target', 'sectionCanvas', 'liveGrid', 'sections', 'currentSection', 'sectionError',
      'previousSectionButton', 'nextSectionButton', 'passLabel', 'behaviorInput',
      'startedAt', 'timingSession', 'anchor', 'highWater', 'overflow', 'gridPaintKey', 'railPress'
    ]) this[key] = null;
    try {
      if (this.token && writable(this.session)) this.session.writeLine('tidalPulsarStop ' + JSON.stringify(this.token));
    } catch (error) {
      atom.notifications.addWarning('Could not stop the clock bridge', { detail: error.message });
    }
    this.session = this.bridge = this.token = this.snapshot = null;
    this.pending = this.confirmation = this.editor = null;
    this.transport?.publish();
  },

  deactivate() {
    this.bootSubscription?.dispose();
    clearInterval(this.bootTimer);
    this.bootSessions = null;
    this.commands?.dispose();
    this.stop();
    this.transport?.dispose();
    this.transport = null;
    this.statusBar = null;
  }
};
