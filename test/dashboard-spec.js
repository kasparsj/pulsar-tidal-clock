'use strict';
const fs = require('fs');
const path = require('path');
const clock = require('../lib/main');

// Run through Pulsar's isolated spec runner with a synthetic bridge. This test
// deliberately never calls the real GHCi start/stop methods or reads a live bridge.
describe('Tidal clock dashboard (Pulsar renderer, simulated bridge)', () => {
  let snapshot, writes, style, workspace, selectedSession;
  const session = { process: { stdin: { writable: true }, killed: false, exitCode: null, signalCode: null }, writeLine() {} };
  const input = value => { clock.editorInput.value = value; clock.editorForm.dispatchEvent(new Event('submit', { cancelable: true })); };
  const update = patch => { snapshot = { ...snapshot, ...patch }; clock.update(); };
  const ack = (id, status, message) => update({ ack: { id, status, message } });

  beforeEach(() => {
    writes = [];
    selectedSession = session;
    snapshot = { status: 'online', session: 'fixture-a', sequence: 10, cycle: 172.5, bpm: 128, beatsPerCycle: 4, link: false, ack: { id: '', status: 'none', message: '' } };
    const original = atom.packages.getActivePackage.bind(atom.packages);
    spyOn(atom.packages, 'getActivePackage').andCallFake(name => name === 'tidalcycles' ? { mainModule: { repl: { ghci: selectedSession } } } : original(name));
    clock.activate();
    clock.session = session;
    clock.bridge = { read: () => snapshot, send: (_snapshot, action, value) => { const id = 'request-' + writes.length; writes.push({ id, action, value }); return id; } };
    workspace = atom.views.getView(atom.workspace);
    const jasmineContent = document.getElementById('jasmine-content');
    jasmineContent.appendChild(workspace);
    workspace.style.width = '100%';
    workspace.style.height = '100%';
    clock.createDisplay();
    clock.setPanelVisible(true);
    clock.update();
    style = document.createElement('style');
    style.textContent = atom.themes.loadStylesheet(path.join(__dirname, '../styles/tidal-clock.less'), true);
    document.head.appendChild(style);
  });

  afterEach(() => {
    clock.deactivate();
    style?.remove();
    workspace?.remove();
  });

  it('updates arrangement, progress and status together as the stream advances', () => {
    expect(clock.values.movement.textContent).toBe('2');
    const initialTime = clock.values.elapsed.textContent;
    const initialProgress = parseFloat(clock.progress.style.width);
    update({ cycle: 350, bpm: 140 });
    expect(clock.values.cycle.textContent).toBe('350');
    expect(clock.values.bpm.textContent).toBe('140');
    expect(clock.values.movement.textContent).toBe('3');
    expect(clock.values.elapsed.textContent).not.toBe(initialTime);
    expect(parseFloat(clock.progress.style.width)).toBeGreaterThan(initialProgress);
    expect(clock.toggle.textContent).toContain('C350 · M3/6');
    expect(clock.navigation.movement.previous.disabled).toBe(false);
    expect(clock.hushButton.disabled).toBe(false);
    expect(writes.length).toBe(0);
  });

  it('keeps live stream values and edits independent of invalid aggregate arrangement settings', () => {
    atom.config.set('pulsar-tidal-clock.cyclesPerSection', 1000000);
    atom.config.set('pulsar-tidal-clock.sectionsPerMovement', 1000000);
    clock.update();
    expect(clock.values.bpm.textContent).toBe('128');
    expect(clock.values.cycle.textContent).toBe('172');
    expect(clock.values.beat.textContent).toBe('3');
    expect(clock.suffixes.beat.textContent).toBe('/ 4');
    expect(clock.values.movement.textContent).toBe('—');
    expect(clock.toggle.textContent).toContain('C172');
    expect(clock.hint.textContent).toContain('Arrangement must contain');
    expect(Array.from(workspace.querySelectorAll('.tidal-clock-arrow')).every(control => control.disabled)).toBe(true);
    expect(clock.editButtons.movement.disabled).toBe(true);
    expect(clock.editButtons.elapsed.disabled).toBe(true);
    expect(clock.editButtons.bpm.disabled).toBe(false);
    expect(clock.editButtons.cycle.disabled).toBe(false);
    expect(clock.resetButton.disabled).toBe(false);
    expect(clock.hushButton.disabled).toBe(false);
    clock.editButtons.cycle.click();
    expect(clock.editorInput.value).toBe('172');
    input('200.5');
    expect(writes[0].action).toBe('seek');
    expect(writes[0].value).toBe(200.5);
    update({ cycle: 200.5 });
    ack(writes[0].id, 'applied', 'Seek observed');
    expect(clock.message.textContent).toBe('Seek observed');
    expect(clock.hint.textContent).toContain('Arrangement must contain');
    clock.editButtons.bpm.click();
    input('140');
    expect(writes[1].action).toBe('bpm');
    expect(writes[1].value).toBe(140);
    update({ bpm: 140 });
    ack(writes[1].id, 'applied', 'Tempo observed');
    expect(clock.values.bpm.textContent).toBe('140');
    atom.config.set('pulsar-tidal-clock.cyclesPerSection', 16);
    atom.config.set('pulsar-tidal-clock.sectionsPerMovement', 10);
    clock.update();
    expect(Array.from(workspace.querySelectorAll('.tidal-clock-arrow')).every(control => !control.disabled)).toBe(true);
    expect(clock.editButtons.elapsed.disabled).toBe(false);
    expect(clock.hint.textContent).toContain('Select a value');
  });

  it('edits with explicit apply, validates context shifts, waits for terminal ack', () => {
    clock.editButtons.bpm.click();
    clock.editorInput.value = '144';
    update({ cycle: 173.5 });
    expect(clock.editorInput.value).toBe('144');
    update({ bpm: 130 });
    input('144');
    expect(writes.length).toBe(0);
    expect(clock.message.textContent).toContain('context changed');
    input('144');
    expect(writes[0].action).toBe('bpm');
    expect(writes[0].value).toBe(144);
    expect(clock.values.bpm.textContent).toBe('130');
    ack(writes[0].id, 'accepted', 'queued');
    expect(clock.pending).not.toBe(null);
    expect(clock.navigation.movement.previous.disabled).toBe(true);
    update({ bpm: 144 });
    ack(writes[0].id, 'applied', 'Tempo observed');
    expect(clock.pending).toBe(null);
    expect(clock.values.bpm.textContent).toBe('144');
    expect(clock.message.textContent).toBe('Tempo observed');
    clock.editButtons.cycle.click();
    input('Infinity');
    expect(writes.length).toBe(1);
    clock.editorInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(clock.editorForm.hidden).toBe(true);
    expect(document.activeElement).toBe(clock.editButtons.cycle);
  });

  it('colors sections and divides bars only for a single movement', () => {
    const original = clock.rail.style.backgroundSize;
    atom.config.set('pulsar-tidal-clock.movements', 1);
    clock.update();
    // Ten sections of 16 bars, with six colors per repeating gradient.
    expect(clock.rail.style.backgroundSize).toBe('0.625% 8px, 60% 8px');
    spyOn(clock.rail, 'getBoundingClientRect').andReturn({ left: 100, width: 800 });
    for (const [clientX, bar] of [[100, 1], [105, 2], [499, 16], [500, 1], [900, 16]]) {
      clock.rail.dispatchEvent(new MouseEvent('mousemove', { clientX }));
      expect(clock.sectionPreview.textContent).toBe('Bar ' + bar);
    }
    expect(writes.length).toBe(0);
    clock.rail.dispatchEvent(new MouseEvent('click', { clientX: 500 }));
    expect(writes[0].value).toBe(240);
    atom.config.set('pulsar-tidal-clock.movements', 6);
    clock.update();
    expect(clock.rail.style.backgroundSize).toBe(original);
  });

  it('previews the section within each movement without seeking', () => {
    spyOn(clock.rail, 'getBoundingClientRect').andReturn({ left: 100, width: 600 });
    const hover = clientX => clock.rail.dispatchEvent(new MouseEvent('mousemove', { clientX }));
    for (const [x, section] of [[100, 1], [199, 10], [200, 1], [700, 10]]) {
      hover(x);
      expect(clock.sectionPreview.hidden).toBe(false);
      expect(clock.sectionPreview.textContent).toBe('Section ' + section);
    }
    clock.rail.dispatchEvent(new MouseEvent('mouseleave'));
    expect(clock.sectionPreview.hidden).toBe(true);
    expect(writes.length).toBe(0);
  });

  it('seeks directly within the current pass with Link enabled and blocks duplicate clicks', () => {
    update({ link: true, cycle: 1100 });
    spyOn(clock.rail, 'getBoundingClientRect').andReturn({ left: 100, width: 800 });
    const click = clientX => clock.rail.dispatchEvent(new MouseEvent('click', { clientX }));
    click(300);
    expect(clock.confirmBox.hidden).toBe(true);
    expect(writes[0].action).toBe('seek');
    expect(writes[0].value).toBe(1200);
    click(500);
    expect(writes.length).toBe(1);
    ack(writes[0].id, 'applied', 'Seek observed');
    click(900);
    expect(writes[1].value).toBe(1919);
    ack(writes[1].id, 'applied', 'Seek observed');
    click(100);
    expect(writes[2].value).toBe(960);
  });

  it('supports keyboard seeking and ignores edits, session changes and offline clicks', () => {
    update({ link: true });
    const right = () => clock.rail.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    clock.editButtons.bpm.click();
    right();
    expect(writes.length).toBe(0);
    clock.closeEditor(false);
    snapshot = { ...snapshot, session: 'fixture-b' };
    right();
    expect(writes.length).toBe(0);
    right();
    expect(writes[0].value).toBe(173);
    update({ status: 'offline' });
    clock.rail.dispatchEvent(new MouseEvent('click', { clientX: 200 }));
    expect(writes.length).toBe(1);
    expect(clock.rail.getAttribute('aria-disabled')).toBe('true');
  });

  it('flanks each editable value with arrows and respects its own boundaries', () => {
    const { movement, section } = clock.navigation;
    for (const [unit, pair] of Object.entries(clock.navigation)) {
      expect(clock.editButtons[unit].previousElementSibling).toBe(pair.previous);
      expect(clock.editButtons[unit].nextElementSibling).toBe(pair.next);
    }
    update({ cycle: 0 });
    for (const pair of [movement, section]) {
      expect(pair.previous.disabled).toBe(true);
      expect(pair.next.disabled).toBe(false);
    }
    update({ cycle: 959 });
    for (const pair of [movement, section]) {
      expect(pair.previous.disabled).toBe(false);
      expect(pair.next.disabled).toBe(true);
      pair.next.click();
    }
    expect(writes.length).toBe(0);
    atom.config.set('pulsar-tidal-clock.movements', 1);
    clock.update();
    expect(movement.previous.hidden && movement.next.hidden).toBe(true);
    expect(section.next.hidden).toBe(false);
    atom.config.set('pulsar-tidal-clock.sectionsPerMovement', 1);
    clock.update();
    expect(section.previous.hidden && section.next.hidden).toBe(true);
    atom.config.set('pulsar-tidal-clock.movements', 6);
    atom.config.set('pulsar-tidal-clock.sectionsPerMovement', 10);
  });

  it('does not cross into another movement if playback reaches the last section during confirmation', () => {
    update({ link: true, cycle: 143 });
    clock.navigation.section.next.click();
    snapshot = { ...snapshot, cycle: 144 };
    clock.confirmButton.click();
    expect(writes.length).toBe(0);
    expect(clock.navigation.section.next.disabled).toBe(true);
  });

  it('requires confirmation for Link seek and reset, separates hush and handles session loss', () => {
    update({ link: true });
    clock.navigation.section.next.click();
    expect(clock.confirmBox.hidden).toBe(false);
    expect(writes.length).toBe(0);
    clock.confirmButton.click();
    expect(writes[0].action).toBe('seek');
    expect(writes[0].value).toBe(176);
    ack(writes[0].id, 'applied', 'seek observed');
    clock.resetButton.click();
    expect(clock.confirmBox.hidden).toBe(false);
    clock.confirmCancel.click();
    expect(writes.length).toBe(1);
    clock.hushButton.click();
    expect(writes[1].action).toBe('hush');
    update({ status: 'offline' });
    expect(clock.pending).toBe(null);
    expect(clock.message.textContent).toContain('unknown');
    expect(clock.hushButton.disabled).toBe(true);
    update({ status: 'online', session: 'fixture-b', ack: { id: '', status: 'none', message: '' } });
    expect(writes.length).toBe(2);
    expect(clock.hushButton.disabled).toBe(false);
  });

  it('reconfirms relative navigation when the clock crosses a boundary or settings change', () => {
    update({ link: true });
    clock.navigation.section.next.click();
    expect(clock.confirmText.textContent).toContain('cycle 176');
    // The next section is now 192. Confirm must sample and propose it instead.
    snapshot = { ...snapshot, cycle: 180 };
    clock.confirmButton.click();
    expect(writes.length).toBe(0);
    expect(clock.confirmBox.hidden).toBe(false);
    expect(clock.confirmText.textContent).toContain('cycle 192');
    expect(clock.message.textContent).toContain('target changed');
    // A settings change before the second confirmation changes the target again.
    atom.config.set('pulsar-tidal-clock.cyclesPerSection', 8);
    clock.confirmButton.click();
    expect(writes.length).toBe(0);
    expect(clock.confirmText.textContent).toContain('cycle 184');
    clock.confirmButton.click();
    expect(writes.length).toBe(1);
    expect(writes[0].action).toBe('seek');
    expect(writes[0].value).toBe(184);
  });

  it('resamples elapsed-time edit context before Link confirmation', () => {
    update({ link: true });
    clock.editButtons.elapsed.click();
    input('00:30');
    expect(clock.confirmText.textContent).toContain('cycle 16');
    // Change the data upstream between polls. Confirm itself must resample.
    snapshot = { ...snapshot, bpm: 64 };
    clock.confirmButton.click();
    expect(writes.length).toBe(0);
    expect(clock.confirmBox.hidden).toBe(true);
    expect(clock.editorForm.hidden).toBe(false);
    expect(clock.editorInput.value).toBe('00:30');
    expect(clock.editorContext.textContent).toContain('64 BPM');
    expect(clock.message.textContent).toContain('context changed');
    input('00:30');
    expect(clock.confirmText.textContent).toContain('cycle 8');
    clock.confirmButton.click();
    expect(writes.length).toBe(1);
    expect(writes[0].value).toBe(8);
  });

  it('invalidates an elapsed seek when arrangement or pass changes during confirmation', () => {
    update({ link: true });
    clock.editButtons.elapsed.click();
    input('00:30');
    atom.config.set('pulsar-tidal-clock.cyclesPerSection', 8);
    snapshot = { ...snapshot, cycle: 500 };
    clock.confirmButton.click();
    expect(writes.length).toBe(0);
    expect(clock.editorContext.textContent).toContain('pass 2');
    input('00:30');
    expect(clock.confirmText.textContent).toContain('cycle 496');
    clock.closeEditor(true);
    expect(clock.confirmBox.hidden).toBe(true);
    expect(writes.length).toBe(0);
  });

  it('does not rebase a focused settings draft onto an external saved change', () => {
    clock.panel.getItem().querySelector('details').open = true;
    const cycles = clock.settingInputs.cyclesPerSection;
    cycles.focus();
    expect(document.activeElement).toBe(cycles);
    expect(cycles.value).toBe('16');
    atom.config.set('pulsar-tidal-clock.cyclesPerSection', 12);
    clock.update();
    expect(cycles.value).toBe('16');
    cycles.value = '8';
    cycles.dispatchEvent(new Event('input'));
    clock.applySettings();
    expect(atom.config.get('pulsar-tidal-clock.cyclesPerSection')).toBe(12);
    expect(clock.message.textContent).toContain('Saved settings changed');
    clock.applySettings();
    expect(atom.config.get('pulsar-tidal-clock.cyclesPerSection')).toBe(8);
  });

  it('shows actionable recovery without replacing an unknown command outcome', () => {
    clock.resetButton.click();
    update({ status: 'offline', message: 'Clock worker stopped. Stop Clock and Start Clock.' });
    expect(clock.message.textContent).toContain('unknown');
    expect(clock.hint.textContent).toContain('Clock worker stopped');
    update({ status: 'conflict', message: 'Another session owns the clock.' });
    expect(clock.hint.textContent).toContain('Another session owns');
    expect(clock.connection.textContent).toBe('Clock conflict');
    const portConflict = 'Tidal Clock conflict: Tidal could not open control listener port 6010. Resolve that port conflict, reboot TidalCycles and Start Clock again.';
    update({ status: 'conflict', message: portConflict });
    expect(clock.connection.textContent).toBe('Clock conflict');
    expect(clock.hint.textContent).toBe(portConflict);
    expect(clock.message.textContent).toContain('unknown');
    update({ status: 'online', message: undefined });
    expect(clock.hint.textContent).toContain('Select a value');
    expect(clock.message.textContent).toContain('unknown');
  });

  it('validates, saves and reloads local settings in the isolated atom environment', () => {
    update({ status: 'offline' });
    clock.settingInputs.cyclesPerSection.value = '8';
    clock.settingInputs.cyclesPerSection.dispatchEvent(new Event('input'));
    clock.applySettings();
    expect(atom.config.get('pulsar-tidal-clock.cyclesPerSection')).toBe(8);
    expect(writes.length).toBe(0);
    update({ status: 'online' });
    expect(clock.values.section.textContent).toBe('2');
    expect(clock.suffixes.bar.textContent).toBe('/ 8');
  });

  it('uses the menu commands to start and stop only the selected session', () => {
    clock.stop();
    const injected = [];
    spyOn(session, 'writeLine').andCallFake(line => injected.push(line));
    const { Bridge } = require('../lib/bridge');
    spyOn(Bridge.prototype, 'read').andCallFake(() => snapshot);
    atom.commands.dispatch(workspace, 'pulsar-tidal-clock:start-clock');
    expect(injected.length).toBe(1);
    expect(injected[0]).toContain('let tidalPulsarToken = ' + JSON.stringify(clock.token));
    expect(injected[0]).toContain('pulsarStart tidalPulsarToken tidal');
    const token = clock.token;
    atom.commands.dispatch(workspace, 'pulsar-tidal-clock:start-clock');
    expect(injected.length).toBe(1);
    atom.commands.dispatch(workspace, 'pulsar-tidal-clock:stop-clock');
    expect(injected[1]).toBe('tidalPulsarStop ' + JSON.stringify(token));
    expect(clock.panel).toBe(null);
  });

  it('rejects a stale selected session immediately before dispatch', () => {
    selectedSession = null;
    clock.hushButton.click();
    expect(writes.length).toBe(0);
    expect(clock.panel).toBe(null);
    expect(clock.timer).toBe(null);
  });

  it('blocks competing accepted commands and times out without replaying', () => {
    update({ ack: { id: 'other', status: 'accepted', message: 'queued' } });
    expect(clock.hushButton.disabled).toBe(true);
    update({ ack: { id: 'other', status: 'applied', message: 'done' } });
    clock.resetButton.click();
    expect(writes.length).toBe(1);
    clock.pending.since = Date.now() - 15001;
    clock.update();
    expect(clock.pending).toBe(null);
    expect(clock.message.textContent).toContain('unknown');
    expect(writes.length).toBe(1);
  });

  it('fits a compact and full panel with actual rendered styles', async () => {
    const root = clock.panel.getItem();
    const remote = require(path.join(process.resourcesPath, 'app.asar/node_modules/@electron/remote'));
    const win = remote.getCurrentWindow();
    const evidence = process.env.TIDAL_CLOCK_UI_EVIDENCE;
    if (evidence) {
      document.body.appendChild(workspace);
      Object.assign(workspace.style, { position: 'fixed', inset: '0 auto auto 0', display: 'flex', visibility: 'visible', zIndex: '99999', height: '100vh' });
      win.showInactive();
    }
    for (const width of [1200, 620]) {
      win.setSize(width, 720);
      workspace.style.width = `${width - 30}px`;
      if (width === 620) {
        root.querySelector('details').open = true;
        clock.editButtons.elapsed.click();
      }
      if (evidence) await new Promise(resolve => require('timers').setTimeout(resolve, 450));
      root.getBoundingClientRect();
      expect(root.scrollWidth).toBeLessThan(root.clientWidth + 2);
      if (width === 1200) expect(root.scrollHeight).toBeLessThan(160);
      expect(Number.parseFloat(getComputedStyle(clock.values.elapsed).fontSize)).toBeGreaterThan(18);
      if (evidence) {
        fs.mkdirSync(evidence, { recursive: true });
        const rect = root.getBoundingClientRect();
        expect(document.elementFromPoint(rect.x + 8, rect.y + 8)).toBe(root);
        const bar = clock.rail.getBoundingClientRect();
        clock.rail.dispatchEvent(new MouseEvent('mousemove', { clientX: Math.floor(bar.right - 2) }));
        await new Promise(resolve => require('timers').setTimeout(resolve, 100));
        expect(clock.sectionPreview.hidden).toBe(false);
        const label = clock.sectionPreview.getBoundingClientRect();
        expect(label.right).toBeLessThan(bar.right + 1);
        expect(label.bottom).toBeLessThan(bar.top + 1);
        const image = await win.webContents.capturePage({ x: Math.floor(rect.left), y: Math.floor(rect.top), width: Math.floor(rect.width), height: Math.floor(rect.height) });
        expect(image.isEmpty()).toBe(false);
        fs.writeFileSync(path.join(evidence, `dashboard-${width}.png`), image.toPNG());
      }
    }
    if (evidence) {
      clock.closeEditor(false);
      root.querySelector('details').open = true;
      root.scrollTop = root.scrollHeight;
      await new Promise(resolve => require('timers').setTimeout(resolve, 450));
      const rect = root.getBoundingClientRect();
      const image = await win.webContents.capturePage({ x: Math.floor(rect.left), y: Math.floor(rect.top), width: Math.floor(rect.width), height: Math.floor(rect.height) });
      expect(image.isEmpty()).toBe(false);
      fs.writeFileSync(path.join(evidence, 'dashboard-620-settings.png'), image.toPNG());
    }
  });
});
