'use strict';
const { railFraction } = require('../lib/position');
const fs = require('fs');
const path = require('path');
const clockPackage = require('../lib/main');
const Dashboard = require('../lib/dashboard');

// Run through Pulsar's isolated spec runner with a synthetic bridge. This test
// deliberately never calls the real GHCi start/stop methods or reads a live bridge.
describe('Tidal clock dashboard (Pulsar renderer, simulated bridge)', () => {
  let clock, log, snapshot, writes, style, workspace, selectedSession;
  const session = { process: { stdin: { writable: true }, killed: false, exitCode: null, signalCode: null }, writeLine() {} };
  const input = value => { clock.editorInput.value = value; clock.editorForm.dispatchEvent(new Event('submit', { cancelable: true })); };
  const publish = patch => {
    const linkRevision = snapshot.linkRevision + (Object.hasOwn(patch, 'link') && patch.link !== snapshot.link ? 1 : 0);
    snapshot = { ...snapshot, sequence: snapshot.sequence + 1, sampledAt: Date.now(), linkRevision, ...patch };
  };
  const update = patch => { publish(patch); clock.update(); };
  const expectLogged = text => {
    const messages = log.argsForCall.filter(([tag]) => tag === '[Tidal Clock]').map(([, message]) => message);
    expect(messages.join('\n')).toContain(text);
  };
  const ack = (id, status, message) => update({ ack: { id, status, message } });
  const behaviorKey = 'pulsar-tidal-clock.endBehavior';
  const useOvertime = () => {
    atom.config.set(behaviorKey, 'overtime');
    clock.update();
  };
  const draftBehavior = value => {
    clock.behaviorInput.value = value;
    clock.behaviorInput.dispatchEvent(new Event('input'));
  };

  const setLength = value => {
    atom.config.set('pulsar-tidal-clock.setLength', value);
    clock.update();
  };
  const draftLength = value => {
    clock.lengthInput.value = value;
    clock.lengthInput.dispatchEvent(new Event('input'));
  };
  const draftSection = value => {
    clock.sectionInput.value = value;
    clock.sectionInput.dispatchEvent(new Event('input'));
  };
  const pointer = (type, clientX) => clock.rail.dispatchEvent(new MouseEvent(type, { clientX }));
  const playhead = () => parseFloat(clock.playhead.style.left);
  const fill = () => parseFloat(clock.progress.style.width);
  const railKey = key => clock.rail.dispatchEvent(new KeyboardEvent('keydown', { key }));
  const sectionArrow = direction => clock.panel.getItem().querySelector('[aria-label="' + direction + ' section"]');
  const caption = key => clock.values[key].closest('.tidal-clock-metric').querySelector('.tidal-clock-caption').textContent;

  beforeEach(() => {
    atom.config.unset(behaviorKey);
    atom.config.set('pulsar-tidal-clock.setLength', '05:00');
    atom.config.set('pulsar-tidal-clock.cyclesPerSection', 8);
    log = spyOn(console, 'log');
    writes = [];
    selectedSession = session;
    snapshot = { status: 'online', session: 'fixture-a', sequence: 10, sampledAt: Date.now(), cycle: 172.5, bpm: 128, beatsPerCycle: 4, link: false, linkRevision: 1, ack: { id: '', status: 'none', message: '' } };
    const original = atom.packages.getActivePackage.bind(atom.packages);
    spyOn(atom.packages, 'getActivePackage').andCallFake(name => name === 'tidalcycles' ? { mainModule: { repl: { ghci: selectedSession } } } : original(name));
    clockPackage.activate();
    const bridge = { read: () => snapshot, send: (_snapshot, action, value) => { const id = 'request-' + writes.length; writes.push({ id, action, value }); return id; } };
    workspace = atom.views.getView(atom.workspace);
    const jasmineContent = document.getElementById('jasmine-content');
    jasmineContent.appendChild(workspace);
    workspace.style.width = '100%';
    workspace.style.height = '100%';
    clock = clockPackage.dashboard = new Dashboard(clockPackage, session, bridge);
    clock.createDisplay();
    clock.setPanelVisible(true);
    clock.update();
    style = document.createElement('style');
    style.textContent = atom.themes.loadStylesheet(path.join(__dirname, '../styles/tidal-clock.less'), true);
    document.head.appendChild(style);
  });

  afterEach(() => {
    clockPackage.deactivate();
    style?.remove();
    workspace?.remove();
  });

  it('keeps service requests behind the same Link confirmation and stops delivery on disposal', () => {
    const api = clockPackage.provideClock();
    const seen = [];
    const subscription = api.subscribe(value => seen.push(value));
    const initial = api.snapshot();
    expect(seen).toEqual([initial]);
    expect(Object.isFrozen(initial.ack)).toBe(true);
    expect(initial.linkRevision).toBe(snapshot.linkRevision);
    update({ link: true });
    expect(api.snapshot().linkRevision).toBeGreaterThan(initial.linkRevision);
    expect(() => api.request(initial, 'reset')).toThrow();
    clock.setPanelVisible(false);
    expect(api.request(api.snapshot(), 'reset')).toBe('confirmation');
    expect(clock.panel.isVisible()).toBe(true);
    expect(writes.length).toBe(0);
    update({ link: false });
    clock.confirmButton.click();
    expect(writes.length).toBe(0);
    update({ link: true });
    expect(api.request(api.snapshot(), 'seek', 9.5)).toBe('confirmation');
    clock.confirmButton.click();
    expect(writes.length).toBe(1);
    expect(writes[0].value).toBe(9.5);
    subscription.dispose();
    const count = seen.length;
    ack(writes[0].id, 'applied', 'OK');
    expect(seen.length).toBe(count);
    clockPackage.stop();
    expect(clockPackage.dashboard).toBeNull();
    expect(api.snapshot()).toBe(null);
  });

  it('expires the transport frame at three seconds and requires a newer heartbeat', () => {
    const api = clockPackage.provideClock();
    const frame = api.snapshot();
    const now = spyOn(Date, 'now').andReturn(frame.sampledAt + 2999);
    expect(api.snapshot()).toBe(frame);
    now.andReturn(frame.sampledAt + 3000);
    expect(api.snapshot()).toBe(null);
    expect(() => api.request(frame, 'hush')).toThrow();
    expect(writes.length).toBe(0);
    clock.update();
    expect(api.snapshot()).toBe(null);
    update({ cycle: 172.6 });
    expect(api.snapshot().sequence).toBe(frame.sequence + 1);
    expect(api.request(api.snapshot(), 'hush')).toBe('request-0');
  });

  it('renders once when sending an edit after the heartbeat preflight', () => {
    clock.editButtons.cycle.click();
    spyOn(clock, 'render').andCallThrough();
    input('10');
    expect(writes.length).toBe(1);
    expect(clock.editorForm.hidden).toBe(true);
    expect(clock.render.callCount).toBe(2);
  });

  it('uses the live Link readback for the native toggle and never optimistically flips it', () => {
    const control = clock.linkButton;
    expect(control.tagName).toBe('BUTTON');
    expect(control.textContent).toBe('Link off');
    expect(control.getAttribute('aria-pressed')).toBe('false');
    control.focus();
    expect(document.activeElement).toBe(control);
    control.click();
    expect(writes[0].action).toBe('link-enable');
    expect(control.textContent).toBe('Link off');
    expect(control.disabled).toBe(true);
    update({ link: true, ack: { id: writes[0].id, status: 'applied', message: 'Link enabled' } });
    expect(control.textContent).toBe('Link on');
    expect(control.getAttribute('aria-pressed')).toBe('true');
    control.click();
    expect(writes[1].action).toBe('link-disable');
    ack(writes[1].id, 'rejected', 'Link changed');
    expect(control.textContent).toBe('Link on');
    expect(control.disabled).toBe(false);
    update({ link: false });
    expect(control.textContent).toBe('Link off');

    update({ link: null });
    expect(control.textContent).toBe('Link unavailable');
    expect(control.hasAttribute('aria-pressed')).toBe(false);
    expect(control.disabled).toBe(true);
    expect(clock.resetButton.disabled).toBe(true);
    expect(clock.editButtons.bpm.disabled).toBe(true);
    expect(clock.rail.getAttribute('aria-disabled')).toBe('true');
    expect(clock.previousSectionButton.disabled).toBe(true);
    expect(() => clockPackage.provideClock().request(clockPackage.provideClock().snapshot(), 'link-enable')).toThrow();
    expect(() => clockPackage.provideClock().request(clockPackage.provideClock().snapshot(), 'seek', 1)).toThrow();
    expect(writes.length).toBe(2);
    expect(clock.hushButton.disabled).toBe(false);
    clock.hushButton.click();
    expect(writes[2].action).toBe('hush');
    update({ link: false, ack: { id: writes[2].id, status: 'applied', message: 'Hushed' } });
    expect(control.disabled).toBe(false);
    update({ status: 'offline' });
    expect(control.disabled).toBe(true);
  });

  it('exposes all explicit and toggle Link commands through the transport and package commands', () => {
    const api = clockPackage.provideClock();
    expect(api.request(api.snapshot(), 'link-enable')).toBe('request-0');
    expect(writes[0].action).toBe('link-enable');
    update({ link: true, ack: { id: writes[0].id, status: 'applied', message: 'Enabled' } });
    expect(api.request(api.snapshot(), 'link-toggle')).toBe('request-1');
    expect(writes[1].action).toBe('link-disable');
    update({ link: false, ack: { id: writes[1].id, status: 'applied', message: 'Disabled' } });
    atom.commands.dispatch(atom.views.getView(atom.workspace), 'pulsar-tidal-clock:link-enable');
    expect(writes[2].action).toBe('link-enable');
  });

  it('logs command progress and outcomes once without displaying status messages', () => {
    const observed = 'Observed requested Tidal position or tempo';
    clock.editButtons.cycle.click();
    input('176');
    ack(writes[0].id, 'applied', observed);
    clock.update();
    expect(log).toHaveBeenCalledWith('[Tidal Clock]', observed);
    expect(log).toHaveBeenCalledWith('[Tidal Clock]', 'Command sent. Waiting for Tidal confirmation.');
    expect(log.callCount).toBe(2);
    clock.editButtons.bpm.click();
    input('140');
    ack(writes[1].id, 'applied', observed);
    expect(log.callCount).toBe(4);
    clock.resetButton.click();
    ack(writes[2].id, 'rejected', 'Scheduler busy');
    expect(log).toHaveBeenCalledWith('[Tidal Clock]', 'Scheduler busy');
    clock.hushButton.click();
    const hush = 'Hush applied; sounding tails may continue';
    ack(writes[3].id, 'applied', hush);
    clock.update();
    expect(log).toHaveBeenCalledWith('[Tidal Clock]', hush);
    expect(log.callCount).toBe(8);
    const root = clock.panel.getItem();
    expect(root.textContent).not.toContain(hush);
    expect(root.querySelector('.tidal-clock-status-row')).toBe(null);
  });

  it('seeks backward by time and agrees with cycle, rail and section navigation', () => {
    update({ session: 'rehearsal', cycle: 60, bpm: 120 });
    clock.startedAt = performance.now() - 120250;
    const origin = clock.startedAt;
    clock.editButtons.position.click();
    expect(clock.editorInput.value).toBe('02:00');
    spyOn(clock.bridge, 'send').andCallThrough();
    input('01:60');
    expect(writes.length).toBe(0);
    input('01:00');
    expect(writes[0].value).toBe(30);
    expect(clock.bridge.send.mostRecentCall.args[3].requireSameRate).toBe(true);
    update({ cycle: 30, ack: { id: writes[0].id, status: 'applied' } });
    expect(clock.values.position.textContent).toBe('01:00');
    expect(clock.toggle.textContent).toContain(' · 04:00 ');
    expect(clock.toggle.title).toBe('Elapsed: 02:00');
    expect(playhead()).toBeCloseTo(20, 0);
    expect(fill()).toBe(playhead());
    clock.editButtons.cycle.click();
    input('24');
    ack(writes[1].id, 'applied');
    spyOn(clock.rail, 'getBoundingClientRect').andReturn({ left: 0, width: 150 });
    pointer('click', 24);
    ack(writes[2].id, 'applied');
    update({ cycle: 32 });
    sectionArrow('Previous').click();
    expect(writes.slice(1).map(w => w.value)).toEqual([24, 24, 24]);
    update({ cycle: 24, ack: { id: writes[3].id, status: 'applied' } });
    expect(clock.values.position.textContent).toBe('00:48');
    expect(clock.startedAt).toBe(origin);
  });

  it('rechecks exact rate and meter on time edits and Link confirmation', () => {
    useOvertime();
    update({ link: true, bpm: 120 });
    clock.editButtons.position.click();
    publish({ bpm: 120.0001 });
    input('00:01');
    expect(clock.confirmation).toBeNull();
    input('00:01');
    expect(clock.confirmation).toBeTruthy();
    publish({ beatsPerCycle: 3 });
    clock.confirmButton.click();
    expect(writes).toEqual([]);
    input('00:01');
    clock.confirmButton.click();
    expect(writes[0].value).toBeCloseTo(120.0001 / 180, 9);
  });

  it('rejects stale Link and registration confirmations for Position', () => {
    update({ link: true });
    clock.editButtons.position.click();
    input('00:00');
    publish({ link: false });
    clock.confirmButton.click();
    expect(writes).toEqual([]);
    update({ link: true });
    input('00:00');
    input('00:00');
    expect(clock.confirmation).toBeTruthy();
    publish({ session: 'new' });
    clock.confirmButton.click();
    expect(writes).toEqual([]);
    expect(clock.editor).toBeNull();
  });

  it('rejects a Reset confirmation after Link changes', () => {
    update({ link: true });
    clock.resetButton.click();
    publish({ link: false });
    clock.confirmButton.click();
    expect(writes).toEqual([]);
  });

  it('invalidates each pending Link confirmation on first observed change and keeps Hush available', () => {
    update({ link: true });
    for (const action of ['bpm', 'seek', 'reset']) {
      if (action === 'reset') clock.resetButton.click();
      else {
        clock.editButtons[action === 'bpm' ? 'bpm' : 'cycle'].click();
        input(action === 'bpm' ? '140' : '176');
      }
      expect(clock.confirmation).toBeTruthy();
      update({ link: null });
      expect(clock.confirmation).toBeNull();
      expect(clock.confirmBox.hidden).toBe(true);
      expect(clock.hushButton.disabled).toBe(false);
      update({ link: false });
      update({ link: true });
      clock.confirmButton.click();
      expect(writes.length).toBe(0);
      clock.closeEditor(false);
    }
    clock.resetButton.click();
    expect(clock.confirmation).toBeTruthy();
    // Heartbeat can skip intermediate states; the native revision records
    // observed transitions even when the value has returned to Link on.
    update({ linkRevision: snapshot.linkRevision + 2 });
    expect(clock.confirmation).toBeNull();
    clock.confirmButton.click();
    expect(writes.length).toBe(0);
    clock.resetButton.click();
    update({ link: null });
    clock.hushButton.click();
    expect(writes.length).toBe(1);
    expect(writes[0].action).toBe('hush');
  });

  it('resolves changed offline durations on return and preserves fractions through a section save', () => {
    useOvertime();
    const origin = clock.startedAt;
    update({ status: 'offline' });
    draftLength('00:01');
    clock.applySettings();
    update({ status: 'online', bpm: 120, cycle: 0 });
    expect(clock.span).toBe(0.5);
    update({ bpm: 240 });
    draftSection('4');
    clock.applySettings();
    expect(clock.rail.getAttribute('aria-valuemax')).toBe('0.5');
    railKey('End');
    expect(writes[0].value).toBe(0.5);
    update({ cycle: 0.5, ack: { id: writes[0].id, status: 'applied' } });
    expect(clock.rail.getAttribute('aria-valuenow')).toBe('0.5');
    expect(clock.rail.getAttribute('aria-valuetext')).toContain('Cycle 0.5');
    update({ cycle: 0.75 });
    expect(clock.rail.getAttribute('aria-valuetext')).toContain('Cycle 0.75 · Section 1 · Beyond bar · ends at cycle 0.5');
    spyOn(clock.rail, 'getBoundingClientRect').andReturn({ left: 0, width: 100 });
    pointer('mousemove', 99);
    expect(clock.hoverLabel.textContent).toContain('Cycle 0.5');
    pointer('click', 99);
    expect(writes[1].value).toBe(0.5);
    expect(clock.startedAt).toBe(origin);
  });

  it('rejects impossible online targets and surfaces deferred conversion errors', () => {
    update({ bpm: 120 });
    draftLength('999999999:00');
    clock.applySettings();
    expect(clock.lengthInput.getAttribute('aria-invalid')).toBe('true');
    expect(atom.config.get('pulsar-tidal-clock.setLength')).toBe('05:00');
    expect(clock.span).toBe(160);
    update({ status: 'offline' });
    clock.applySettings();
    update({ status: 'online' });
    expect(clock.lengthError).toBeTruthy();
    expect(clock.rail.tabIndex).toBe(-1);
    expect(clock.toggle.title).toBe('Elapsed: 00:00');
    expect(writes).toEqual([]);
  });

  it('resolves restored settings after an invalid saved length, unlike a rejected draft', () => {
    for (const invalid of ['00:00', '999999999:00']) {
      setLength(invalid);
      expect(clock.livePosition).toBeNull();
      update({ bpm: snapshot.bpm + 4 });
      setLength('05:00');
      expect(clock.span).toBe(snapshot.bpm * 1.25);
    }
  });

  it('does not silently activate a failed offline length on a tempo change', () => {
    update({ status: 'offline' });
    setLength('20000000:00');
    update({ status: 'online', bpm: 240 });
    expect(clock.lengthError).toBeTruthy();
    update({ bpm: 120 });
    expect(clock.lengthError).toBeTruthy();
    expect(clock.rail.tabIndex).toBe(-1);
    clock.resetButton.click();
    ack(writes[0].id, 'applied');
    expect(clock.lengthError).toBeNull();
    expect(clock.span).toBe(600000000);
  });

  it('steps between a fractional endpoint and the preceding whole cycle', () => {
    useOvertime();
    update({ bpm: 120, cycle: 10 });
    setLength('00:21');
    railKey('ArrowRight');
    expect(writes[0].value).toBe(10.5);
    update({ cycle: 10.5, ack: { id: writes[0].id, status: 'applied' } });
    railKey('ArrowLeft');
    expect(writes[1].value).toBe(10);
  });

  it('announces the exact end when rounding would put it after the live cycle', () => {
    useOvertime();
    update({ bpm: 160, cycle: 0.6668 });
    setLength('00:01');
    expect(clock.rail.getAttribute('aria-valuetext')).toContain('Cycle 0.6668 · Section 1 · Beyond bar · ends at cycle ' + (2 / 3));
  });

  it('defaults to passes on late attachment and rolls over without resetting elapsed or sending commands', () => {
    expect(clockPackage.config.endBehavior.default).toBe('passes');
    expect(clock.behaviorInput.value).toBe('passes');
    expect(clock.livePosition.pass).toBe(2);
    expect(clock.livePosition.current).toBe(12.5);
    expect(clock.passLabel.textContent).toBe('Pass 2');
    expect(clock.values.cycle.textContent).toBe('172');
    expect(clock.suffixes.cycle.textContent).toBe('/ 160');
    expect(clock.values.section.textContent).toBe('2');
    expect(clock.values.bar.textContent).toBe('5');
    expect(clock.values.position.textContent).toBe('00:23');
    expect(clock.toggle.textContent).toContain(' · 04:37 ');
    expect(clock.overflow.hidden).toBe(true);
    expect(playhead()).toBeCloseTo(100 * 12.5 / 160, 0);
    const origin = clock.startedAt;
    update({ cycle: 319.5, bpm: 120 });
    expect(clock.values.section.textContent).toBe('20');
    update({ cycle: 320 });
    expect(clock.span).toBe(160);
    expect(clock.passLabel.textContent).toBe('Pass 3');
    expect(clock.livePosition.current).toBe(0);
    expect(clock.values.position.textContent).toBe('00:00');
    expect(clock.values.section.textContent).toBe('1');
    expect(clock.values.bar.textContent).toBe('1');
    expect(clock.toggle.textContent).toContain(' · 05:20 ');
    expect(clock.rail.getAttribute('aria-valuenow')).toBe('0');
    expect(playhead()).toBeCloseTo(0, 0);
    update({ cycle: 159 });
    expect(clock.passLabel.textContent).toBe('Pass 1');
    expect(clock.startedAt).toBe(origin);
    expect(writes).toEqual([]);
  });

  it('wraps projected motion between heartbeats while controls follow the measured pass', () => {
    update({ session: 'projection', cycle: 159.95, sampledAt: Date.now() - 200 });
    expect(clock.livePosition.pass).toBe(1);
    expect(playhead()).toBeGreaterThan(0);
    expect(playhead()).toBeLessThan(1);
    expect(fill()).toBe(playhead());
    expect(clock.motionFrame).not.toBe(null);
    update({ cycle: 160 });
    expect(clock.passLabel.textContent).toBe('Pass 2');
    expect(clock.values.section.textContent).toBe('1');
    update({ cycle: 168 });
    expect(clock.values.section.textContent).toBe('2');
    expect(railFraction(clock.livePosition.current, clock.span)).toBe(0.05);
    expect(writes).toEqual([]);
  });

  it('does not invent a short last section when a decimal tempo yields exactly 248 cycles', () => {
    update({ bpm: 148.8, cycle: 488 });
    setLength('06:40');
    expect(clock.values.section.textContent).toBe('31');
    expect(clock.suffixes.section.textContent).toBe('/ 31');
    expect(sectionArrow('Next').disabled).toBe(true);
    sectionArrow('Next').click();
    expect(writes).toEqual([]);
  });

  it('bounds absolute pass targets even when local cycle marks are in range', () => {
    setLength('17');
    update({ cycle: 1000000000 });
    railKey('End');
    railKey('ArrowRight');
    expect(sectionArrow('Next').disabled).toBe(true);
    expect(writes).toEqual([]);
    railKey('ArrowLeft');
    expect(writes[0].value).toBe(999999999);
  });

  it('maps rail and section gestures to absolute cycles in a pass with a partial last section', () => {
    setLength('10');
    update({ cycle: 22, link: true });
    expect(clock.livePosition.pass).toBe(3);
    expect(sectionArrow('Previous').disabled).toBe(true);
    expect(clock.values.bar.textContent).toBe('3');
    expect(clock.rail.getAttribute('aria-valuenow')).toBe('2');
    expect(clock.rail.getAttribute('aria-valuemax')).toBe('10');
    spyOn(clock.rail, 'getBoundingClientRect').andReturn({ left: 0, width: 100 });
    pointer('mousemove', 80);
    expect(clock.hoverLabel.textContent).toContain('Section 2');
    expect(clock.hoverLabel.textContent).toContain('Cycle 28');
    pointer('click', 80);
    expect(clock.confirmBox.hidden).toBe(true);
    expect(writes[0].value).toBe(28);
    update({ cycle: 28, ack: { id: writes[0].id, status: 'applied' } });
    expect(clock.values.section.textContent).toBe('2');
    expect(clock.values.bar.textContent).toBe('1');
    expect(sectionArrow('Next').disabled).toBe(true);
    sectionArrow('Previous').click();
    expect(writes[1].value).toBe(20);
    update({ cycle: 20, ack: { id: writes[1].id, status: 'applied' } });
    sectionArrow('Next').click();
    expect(writes[2].value).toBe(28);
    update({ cycle: 28, ack: { id: writes[2].id, status: 'applied' } });
    railKey('Home');
    expect(writes[3].value).toBe(20);
    update({ cycle: 20, ack: { id: writes[3].id, status: 'applied' } });
    railKey('End');
    expect(writes[4].value).toBe(30);
    update({ cycle: 30, ack: { id: writes[4].id, status: 'applied' } });
    expect(clock.passLabel.textContent).toBe('Pass 4');
    expect(clock.rail.getAttribute('aria-valuenow')).toBe('0');
  });

  it('seeks exact fractional pass boundaries with End and the last rail pixel', () => {
    update({ bpm: 120, cycle: 11 });
    setLength('00:21');
    expect(clock.livePosition.current).toBe(0.5);
    railKey('End');
    expect(writes[0].value).toBe(21);
    update({ cycle: 21, ack: { id: writes[0].id, status: 'applied' } });
    spyOn(clock.rail, 'getBoundingClientRect').andReturn({ left: 0, width: 100 });
    pointer('mousemove', 99);
    expect(clock.hoverLabel.textContent).toContain('Cycle 31.5');
    pointer('click', 99);
    expect(writes[1].value).toBe(31.5);
  });

  it('reviews time edits after rollover and rejects Link confirmation against a different pass', () => {
    setLength('10');
    update({ cycle: 22, bpm: 120, link: true });
    clock.editButtons.position.click();
    expect(clock.editorInput.value).toBe('00:04');
    input('00:20');
    expect(clock.confirmation).toBeNull();
    publish({ cycle: 30 });
    input('00:06');
    expect(clock.confirmation).toBeNull();
    input('00:06');
    expect(clock.confirmation).toBeTruthy();
    publish({ cycle: 40 });
    clock.confirmButton.click();
    expect(writes).toEqual([]);
    input('00:06');
    clock.confirmButton.click();
    expect(writes[0].value).toBe(43);
  });

  it('discards stale pointer, keyboard and section targets across passes and behavior changes', () => {
    setLength('24');
    update({ cycle: 1, link: true });
    spyOn(clock.rail, 'getBoundingClientRect').andReturn({ left: 0, width: 100 });
    clock.rail.dispatchEvent(new PointerEvent('pointerdown', { clientX: 50, isPrimary: true }));
    update({ cycle: 25 });
    pointer('click', 50);
    expect(writes).toEqual([]);
    publish({ cycle: 49 });
    sectionArrow('Next').click();
    expect(writes).toEqual([]);
    update({ cycle: 1 });
    atom.config.set(behaviorKey, 'overtime');
    railKey('Home');
    expect(writes).toEqual([]);
    railKey('Home');
    expect(writes[0].value).toBe(0);
  });

  it('attaches late without extending the musical set', () => {
    useOvertime();
    expect(clock.values.cycle.textContent).toBe('172');
    expect(clock.values.section.textContent).toBe('22');
    expect(clock.rail.getAttribute('aria-valuenow')).toBe('160');
    expect(clock.rail.getAttribute('aria-valuetext')).toContain('Cycle 172.5 · Section 22 · Beyond bar · ends at cycle 160');
    expect(caption('section')).toBe('Section');
    expect(clock.toggle.title).toBe('Elapsed: 00:00');
    expect(clock.toggle.textContent).toContain(' · +00:23 ');
    expect(clock.lengthInput.value).toBe('05:00');
    expect(clock.rail.getAttribute('role')).toBe('slider');
    expect(clock.rail.tabIndex).toBe(0);
    expect(Object.keys(clock.editButtons).sort()).toEqual(['bpm', 'cycle', 'position']);
    expect(sectionArrow('Previous').disabled).toBe(false);
    expect(sectionArrow('Next').disabled).toBe(true);
    expect(clock.panel.getItem().querySelectorAll('.tidal-clock-arrow').length).toBe(2);
    const origin = clock.startedAt;
    clock.startedAt = origin - 60500;
    clock.update();
    expect(clock.toggle.title).toBe('Elapsed: 01:00');
    expect(clock.toggle.textContent).toContain(' · +00:23 ');
    expect(fill()).toBe(100);
    const runningOrigin = clock.startedAt;
    update({ cycle: 350, bpm: 140, beatsPerCycle: 3 });
    expect(clock.values.cycle.textContent).toBe('350');
    expect(clock.values.bpm.textContent).toBe('140');
    expect(clock.toggle.title).toBe('Elapsed: 01:00');
    expect(clock.toggle.textContent).toContain('C350');
    expect(clock.startedAt).toBe(runningOrigin);
    expect(writes.length).toBe(0);
  });

  it('shows the bar within each section and both absolute positions against their totals', () => {
    useOvertime();
    setLength('250');
    update({ cycle: 120.25, bpm: 120 });
    expect(Object.values(clock.captions).map(label => label.textContent)).toEqual([
      'BPM', 'Beat', 'Bar', 'Section', 'Position (time)', 'Position (cycle)'
    ]);
    expect(clock.values.cycle.textContent).toBe('120');
    expect(clock.suffixes.cycle.textContent).toBe('/ 250');
    expect(clock.values.position.textContent).toBe('04:00');
    expect(clock.suffixes.position.textContent).toBe('/ 08:20');
    update({ bpm: 60 });
    expect(clock.suffixes.position.textContent).toBe('/ 16:40');
    expect(clock.suffixes.cycle.textContent).toBe('/ 250');
    for (const [cycle, bar] of [[-0.1, 1], [7.99, 8], [8, 1], [70.5, 7], [250, 3]]) {
      update({ cycle });
      expect(clock.values.bar.textContent).toBe(String(bar));
      expect(clock.suffixes.bar.textContent).toBe('/ 8');
    }
    atom.config.set('pulsar-tidal-clock.cyclesPerSection', 5);
    clock.update();
    expect(clock.values.bar.textContent).toBe('1');
    expect(clock.suffixes.bar.textContent).toBe('/ 5');
    update({ status: 'offline' });
    expect(clock.values.bar.textContent).toBe('—');
    expect(clock.suffixes.position.textContent).toBe('');
    expect(clock.suffixes.cycle.textContent).toBe('');
    expect(writes).toEqual([]);
  });

  it('displays the live absolute section across cycle boundaries, set targets and mode changes', () => {
    useOvertime();
    for (const length of ['05:00', '10']) {
      setLength(length);
      for (const [cycle, section] of [
        [-0.5, '1'], [0, '1'], [7.999, '1'], [8, '2'], [15.999, '2'],
        [16, '3'], [64, '9'], [172.5, '22']
      ]) {
        update({ cycle });
        expect(clock.values.section.textContent).toBe(section);
        expect(clock.suffixes.section.textContent).toBe(length === '05:00' ? '/ 20' : '/ 2');
      }
    }
    const origin = clock.startedAt;
    atom.config.set('pulsar-tidal-clock.cyclesPerSection', 5);
    clock.update();
    expect(clock.values.section.textContent).toBe('35');
    expect(clock.suffixes.section.textContent).toBe('/ 2');
    setLength('17');
    expect(clock.suffixes.section.textContent).toBe('/ 4');
    update({ status: 'offline' });
    expect(clock.suffixes.section.textContent).toBe('');
    update({ status: 'online' });
    expect(clock.suffixes.section.textContent).toBe('/ 4');
    expect(clock.values.cycle.textContent).toBe('172');
    expect(clock.startedAt).toBe(origin);
    expect(writes).toEqual([]);
  });

  it('navigates adjacent absolute sections with focusable native buttons and immediate Link seeks', () => {
    update({ cycle: 70.5, link: true });
    const previous = sectionArrow('Previous');
    const next = sectionArrow('Next');
    const section = clock.values.section.closest('.tidal-clock-metric');
    expect(previous.tagName).toBe('BUTTON');
    expect(next.tagName).toBe('BUTTON');
    expect(previous.type).toBe('button');
    expect(next.type).toBe('button');
    expect(previous.tabIndex).toBe(0);
    expect(next.tabIndex).toBe(0);
    expect(previous.getBoundingClientRect().right).toBeLessThan(section.getBoundingClientRect().right);
    expect(next.getBoundingClientRect().left).toBeGreaterThan(section.getBoundingClientRect().left);
    previous.focus();
    expect(document.activeElement).toBe(previous);
    next.focus();
    expect(document.activeElement).toBe(next);

    clock.startedAt = performance.now() - 74500;
    const origin = clock.startedAt;
    // The sample advances into Section 10 before dispatch. Next must use it.
    publish({ cycle: 74.25 });
    next.click();
    expect(writes.length).toBe(1);
    expect(writes[0].action).toBe('seek');
    expect(writes[0].value).toBe(80);
    expect(clock.confirmBox.hidden).toBe(true);
    expect(previous.disabled).toBe(true);
    expect(next.disabled).toBe(true);
    previous.click();
    next.click();
    expect(writes.length).toBe(1);
    const before = playhead();
    update({ cycle: 80.25 });
    ack(writes[0].id, 'applied', 'Seek observed');
    const after = playhead();
    expect(after).toBeGreaterThan(before);
    expect(clock.values.section.textContent).toBe('11');
    expect(clock.startedAt).toBe(origin);
    previous.click();
    expect(writes[1].action).toBe('seek');
    expect(writes[1].value).toBe(72);
    expect(clock.confirmBox.hidden).toBe(true);
    update({ cycle: 72.25 });
    expect(playhead()).toBeLessThan(after);
    ack(writes[1].id, 'applied', 'Seek observed');
    expect(clock.values.section.textContent).toBe('10');
    expect(clock.startedAt).toBe(origin);
    expect(clock.toggle.title).toBe('Elapsed: 01:14');
    expect(clock.rail.getAttribute('role')).toBe('slider');
  });

  it('bounds arrows at section one, a cycle set endpoint, overtime and transport limits', () => {
    useOvertime();
    const previous = sectionArrow('Previous');
    const next = sectionArrow('Next');
    for (const cycle of [-0.5, 0, 7.999]) {
      update({ cycle });
      expect(previous.disabled).toBe(true);
      expect(next.disabled).toBe(false);
      previous.click();
    }
    expect(writes).toEqual([]);
    update({ cycle: 8 });
    expect(previous.disabled).toBe(false);
    previous.click();
    expect(writes[0].value).toBe(0);
    ack(writes[0].id, 'applied', 'Seek observed');
    setLength('16');
    update({ cycle: 7.999 });
    expect(next.disabled).toBe(false);
    publish({ cycle: 8 });
    next.click();
    expect(writes.length).toBe(1);
    expect(next.disabled).toBe(true);
    next.click();
    expect(writes.length).toBe(1);
    setLength('17');
    expect(next.disabled).toBe(false);
    next.click();
    expect(writes[1].value).toBe(16);
    ack(writes[1].id, 'applied', 'Seek observed');
    update({ cycle: 25.5 });
    expect(next.disabled).toBe(true);
    expect(previous.disabled).toBe(false);
    previous.click();
    expect(writes[2].value).toBe(16);
    ack(writes[2].id, 'applied', 'Seek observed');
    setLength('05:00');
    update({ cycle: 999999992 });
    expect(next.disabled).toBe(true);
    next.click();
    expect(writes.length).toBe(3);
    update({ cycle: 1000000000 });
    expect(next.disabled).toBe(true);
    update({ cycle: 1000000020 });
    expect(previous.disabled).toBe(true);
    expect(next.disabled).toBe(true);
    previous.click();
    next.click();
    expect(writes.length).toBe(3);
  });

  it('rejects stale section gestures and disables arrows while unsafe', () => {
    setLength('200');
    update({ cycle: 70.5 });
    const previous = sectionArrow('Previous');
    const next = sectionArrow('Next');
    publish({ session: 'fixture-b' });
    next.click();
    expect(writes).toEqual([]);
    publish({ link: true });
    previous.click();
    expect(writes).toEqual([]);
    atom.config.set('pulsar-tidal-clock.cyclesPerSection', 4);
    next.click();
    expect(writes).toEqual([]);
    atom.config.set('pulsar-tidal-clock.setLength', '300');
    previous.click();
    expect(writes).toEqual([]);
    expect(next.disabled).toBe(false);
    next.click();
    expect(writes[0].value).toBe(72);
    ack(writes[0].id, 'applied', 'Seek observed');
    for (const status of ['offline', 'conflict']) {
      update({ status });
      expect(previous.disabled).toBe(true);
      expect(next.disabled).toBe(true);
      next.click();
    }
    update({ status: 'online', ack: { id: 'other', status: 'accepted', message: 'queued' } });
    expect(previous.disabled).toBe(true);
    expect(next.disabled).toBe(true);
    next.click();
    update({ ack: { id: 'other', status: 'applied', message: 'done' } });
    clock.editButtons.cycle.click();
    expect(previous.disabled).toBe(true);
    expect(next.disabled).toBe(true);
    previous.click();
    input('0');
    expect(clock.confirmBox.hidden).toBe(false);
    expect(previous.disabled).toBe(true);
    expect(next.disabled).toBe(true);
    next.click();
    clock.confirmCancel.click();
    clock.closeEditor(false);
    setLength('00:00');
    expect(previous.disabled).toBe(true);
    expect(next.disabled).toBe(true);
    previous.click();
    setLength('300');
    expect(next.disabled).toBe(false);
    expect(writes.length).toBe(1);
  });

  it('keeps elapsed time running when hidden, reconnecting to the same registration and switching targets', () => {
    useOvertime();
    clock.startedAt = performance.now() - 74500;
    const origin = clock.startedAt;
    clock.setPanelVisible(false);
    update({ status: 'offline', session: undefined });
    expect(clock.hushButton.disabled).toBe(true);
    clock.startedAt -= 10000;
    update({ status: 'online', session: 'fixture-a', cycle: 400 });
    expect(clock.startedAt).toBe(origin - 10000);
    clock.setPanelVisible(true);
    expect(clock.toggle.title).toBe('Elapsed: 01:24');
    setLength('200');
    expect(clock.rail.getAttribute('role')).toBe('slider');
    expect(railFraction(clock.livePosition.current, clock.span)).toBe(1);
    setLength('01:00');
    expect(railFraction(clock.livePosition.current, clock.span)).toBe(1);
    expect(clock.lengthInput.value).toBe('01:00');
    expect(clock.toggle.textContent).toContain('overtime');
    expect(clock.toggle.textContent).toContain(' · +11:30 ');
    setLength('05:00');
    expect(clock.toggle.title).toBe('Elapsed: 01:24');
    update({ session: 'fixture-b' });
    expect(clock.toggle.title).toBe('Elapsed: 00:00');
    expect(clock.toggle.textContent).toContain(' · +07:30 ');
    expect(fill()).toBe(100);
    expect(writes).toEqual([]);
  });

  it('uses cycle position and current tempo/meter for cycle-mode progress and estimates', () => {
    useOvertime();
    setLength('200');
    update({ cycle: 100, bpm: 120, beatsPerCycle: 4 });
    expect(clock.suffixes.cycle.textContent).toBe('/ 200');
    expect(clock.values.position.textContent).toBe('03:20');
    expect(clock.toggle.textContent).toContain(' · 03:20 ');
    expect(clock.toggle.title).toBe('Elapsed: 00:00');
    expect(clock.toggle.textContent).toContain('est');
    expect(railFraction(clock.livePosition.current, clock.span)).toBe(0.5);
    expect(clock.rail.getAttribute('role')).toBe('slider');
    expect(clock.rail.getAttribute('aria-valuemax')).toBe('200');
    update({ bpm: 60, beatsPerCycle: 3 });
    expect(clock.values.position.textContent).toBe('05:00');
    expect(clock.toggle.textContent).toContain(' · 05:00 ');
    expect(railFraction(clock.livePosition.current, clock.span)).toBe(0.5);
    update({ cycle: -0.5 });
    expect(clock.values.cycle.textContent).toBe('-1');
    expect(clock.toggle.title).toBe('Elapsed: 00:00');
    expect(clock.toggle.textContent).toContain(' · 10:00 ');
    expect(railFraction(clock.livePosition.current, clock.span)).toBe(0);
    update({ cycle: 200 });
    expect(railFraction(clock.livePosition.current, clock.span)).toBe(1);
    expect(clock.toggle.textContent).toContain(' · 00:00 ');
    update({ cycle: 200.125 });
    expect(clock.toggle.textContent).toContain(' · <1s ');
    expect(clock.toggle.textContent).toContain('overtime');
    expect(clock.toggle.textContent).toContain(' · <1s overtime (est.)');
    update({ cycle: 210 });
    expect(clock.values.position.textContent).toBe('10:30');
    expect(clock.toggle.textContent).toContain(' · +00:30 ');
    expect(clock.toggle.textContent).toContain('overtime');
    expect(railFraction(clock.livePosition.current, clock.span)).toBe(1);
    expect(clock.rail.getAttribute('aria-valuenow')).toBe('200');
    expect(clock.hushButton.disabled).toBe(false);
    expect(writes).toEqual([]);
  });

  it('previews and seeks the same timed cycle as both musical indicators while elapsed stays independent', () => {
    useOvertime();
    update({ cycle: 0, bpm: 120, beatsPerCycle: 4, link: true });
    setLength('00:20');
    clock.startedAt = performance.now() - 10500;
    const origin = clock.startedAt;
    update({ cycle: 2.5 });
    spyOn(clock.rail, 'getBoundingClientRect').andReturn({ left: 100, width: 800 });
    expect(clock.span).toBe(10);
    expect(playhead()).toBeCloseTo(25, 0);
    expect(playhead()).toBe(parseFloat(clock.progress.style.width));
    pointer('mousemove', 740);
    expect(clock.hoverLabel.textContent).toBe('Section 2 · Cycle 8');
    expect(clock.hoverLabel.hidden).toBe(false);
    publish({ bpm: 240 });
    pointer('click', 740);
    expect(clock.hoverLabel.textContent).toBe('Section 2 · Cycle 8');
    expect(writes[0].value).toBe(8);
    expect(clock.span).toBe(10);
    expect(playhead()).toBeCloseTo(25, 0);
    update({ cycle: 8 });
    ack(writes[0].id, 'applied', 'Seek observed');
    expect(playhead()).toBeCloseTo(80, 0);
    expect(playhead()).toBe(parseFloat(clock.progress.style.width));
    expect(clock.startedAt).toBe(origin);
    expect(clock.toggle.title).toBe('Elapsed: 00:10');
    pointer('mouseleave');
    expect(clock.hoverLabel.hidden).toBe(true);
    railKey('Home');
    expect(writes[1].value).toBe(0);
  });

  it('keeps one timed rail through seeks, rate changes and overtime, and rebases only on explicit changes', () => {
    useOvertime();
    update({ session: 'near-end', cycle: 0 });
    expect(clock.span).toBe(160);
    update({ cycle: 159.99 });
    expect(clock.span).toBe(160);
    const before = playhead();
    update({ cycle: 160.13 });
    expect(playhead()).toBe(100);
    expect(playhead() >= before).toBe(true);
    expect(fill()).toBe(playhead());
    expect(clock.overflow.hidden).toBe(false);
    expect(clock.rail.getAttribute('aria-valuetext')).toContain('Beyond bar · ends at cycle 160');
    expect(clock.rail.getAttribute('aria-valuetext')).toContain('Cycle 160');
    expect(clock.toggle.textContent).toContain('overtime');
    expect(sectionArrow('Next').disabled).toBe(true);
    clock.startedAt = performance.now() - 310000;
    const origin = clock.startedAt;
    update({ cycle: 40, bpm: 120, beatsPerCycle: 3 });
    expect(clock.overflow.hidden).toBe(true);
    expect(clock.span).toBe(160);
    expect(playhead()).toBeCloseTo(25, 0);
    expect(playhead()).toBe(parseFloat(clock.progress.style.width));
    expect(clock.toggle.textContent).toContain('left');
    update({ status: 'offline' });
    update({ status: 'online', cycle: 50 });
    expect(clock.startedAt).toBe(origin);
    expect(clock.span).toBe(160);
    setLength('00:20');
    expect(clock.span).toBeCloseTo(120 / 60 / 3 * 20, 8);
    clock.resetButton.click();
    update({ cycle: 0.125 });
    ack(writes[0].id, 'applied', 'Reset observed');
    expect(clock.span).toBeCloseTo(120 / 60 / 3 * 20, 8);
    expect(clock.startedAt).toBeGreaterThan(origin);
  });

  it('keeps duplicate samples immutable, disables motion and commands on regression and ignores stale Reset acks', () => {
    const initial = clock.anchor;
    clock.update();
    expect(clock.anchor).toBe(initial);
    clock.setPanelVisible(false);
    expect(clock.motionFrame).toBe(null);
    clock.setPanelVisible(true);
    clock.startedAt = performance.now() - 10000;
    const origin = clock.startedAt;
    clock.resetButton.click();
    const id = writes[0].id;
    const sequence = clock.snapshot.sequence;
    const matchingAck = { id, status: 'applied', message: 'Reset observed' };
    update({ sequence: sequence - 1, cycle: 0, ack: matchingAck });
    expect(clock.startedAt).toBe(origin);
    expect(clock.pending.id).toBe(id);
    expect(clock.motionFrame).toBe(null);
    expect(clock.playhead.hidden).toBe(true);
    expect(clock.rail.getAttribute('aria-disabled')).toBe('true');
    update({ sequence, cycle: 0, ack: matchingAck });
    expect(clock.startedAt).toBe(origin);
    expect(clock.pending.id).toBe(id);
    railKey('Home');
    expect(writes.length).toBe(1);
    update({ sequence: sequence + 1, cycle: 0, ack: matchingAck });
    expect(clock.pending).toBe(null);
    expect(clock.startedAt).toBeGreaterThan(origin);
    const resetOrigin = clock.startedAt;
    clock.update();
    expect(clock.startedAt).toBe(resetOrigin);
    expect(clock.anchor.sample.sequence).toBe(sequence + 1);
    expect(clock.span).toBe(160);
    expect(clock.playhead.hidden).toBe(false);
    clockPackage.stop();
    expect(clock.motionFrame).toBe(null);
  });

  it('keeps projected bands fixed from zero to the cycle target and paints a single bounded grid', () => {
    setLength('10');
    update({ cycle: 4.5, bpm: 120 });
    const grid = clock.liveGrid;
    expect(grid.cycleSpan).toBe(10);
    expect(clock.rail.querySelectorAll('canvas').length).toBe(1);
    expect(clock.panel.getItem().querySelectorAll('.tidal-clock-rail').length).toBe(1);
    expect(parseFloat(clock.progress.style.width)).toBeCloseTo(45, 0);
    const canvas = clock.sectionCanvas;
    const context = canvas.getContext('2d');
    const pixel = (fraction, row = Math.floor(canvas.height / 2)) =>
      Array.from(context.getImageData(Math.min(canvas.width - 1, Math.floor(fraction * canvas.width)), row, 1, 1).data);
    expect(canvas.width).toBeGreaterThan(100);
    expect(pixel(0.05)).toEqual(pixel(0.15));
    expect(pixel(0.05)).toEqual(pixel(0.75));
    expect(pixel(0.75)).not.toEqual(pixel(0.85));
    expect(pixel(0.85)).toEqual(pixel(0.95));
    expect(pixel(0.05)[3]).toBe(255);
    const internalBoundary = Math.floor(canvas.width / 10);
    const aroundBoundary = [internalBoundary - 1, internalBoundary, internalBoundary + 1]
      .map(x => Array.from(context.getImageData(x, Math.floor(canvas.height / 2), 1, 1).data));
    expect(aroundBoundary.some(color => color.join(',') !== pixel(0.05).join(','))).toBe(true);
    update({ cycle: 7.5, bpm: 180, beatsPerCycle: 3 });
    expect(clock.liveGrid).toEqual(grid);
    expect(railFraction(clock.livePosition.current, clock.span)).toBe(0.75);

    setLength('52');
    expect(pixel(4.5 / 52)).not.toEqual(pixel(12.5 / 52));
    expect(pixel(4.5 / 52)).toEqual(pixel(49.5 / 52));
    update({ sectionEdit: { revision: 1, value: '8 16 8 32' } });
    expect(pixel(7.5 / 52)).not.toEqual(pixel(8.5 / 52));
    expect(pixel(8.5 / 52)).toEqual(pixel(23.5 / 52));
    expect(pixel(23.5 / 52)).not.toEqual(pixel(24.5 / 52));
    setLength('1000000000');
    expect(clock.liveGrid.cycleSpan).toBe(1000000000);
    expect(clock.sectionCanvas.width).toBeLessThan(4097);
    expect(clock.rail.querySelectorAll('canvas').length).toBe(1);

    setLength('00:20');
    clock.startedAt = performance.now() - 10500;
    update({ cycle: 2.5, bpm: 120, beatsPerCycle: 4 });
    expect(pixel(0.05)[3]).toBe(255);
    expect(pixel(0.95)[3]).toBe(255);
    expect(clock.rail.getAttribute('role')).toBe('slider');
    expect(writes).toEqual([]);
  });

  it('keeps set timing and seeking usable if the saved section setting is invalid', () => {
    setLength('200');
    const readConfig = atom.config.get.bind(atom.config);
    spyOn(atom.config, 'get').andCallFake((key, ...args) =>
      key === 'pulsar-tidal-clock.cyclesPerSection' ? 0 : readConfig(key, ...args));
    clock.update();
    expect(clock.values.section.textContent).toBe('—');
    expect(clock.values.bar.textContent).toBe('—');
    expect(clock.suffixes.bar.textContent).toBe('');
    expect(sectionArrow('Previous').disabled).toBe(true);
    expect(sectionArrow('Next').disabled).toBe(true);
    sectionArrow('Next').click();
    expect(writes).toEqual([]);
    expect(clock.liveGrid).toBe(null);
    expect(clock.suffixes.cycle.textContent).toBe('/ 200');
    expect(railFraction(clock.livePosition.current, clock.span)).toBe(172.5 / 200);
    expect(clock.rail.tabIndex).toBe(0);
    expect(clock.hushButton.disabled).toBe(false);
    railKey('End');
    expect(writes[0].action).toBe('seek');
    expect(writes[0].value).toBe(200);
  });

  it('rounds cycle countdowns without adding a second for floating-point noise', () => {
    useOvertime();
    setLength('200');
    update({ cycle: 84, bpm: 116, beatsPerCycle: 4 });
    expect(clock.toggle.textContent).toContain(' · 04:00 ');
    update({ cycle: 83.99999 });
    expect(clock.toggle.textContent).toContain(' · 04:01 ');
    update({ cycle: 200 - 2 ** -40 });
    expect(clock.livePosition.remainingSeconds).toBeGreaterThan(0);
    expect(clock.toggle.textContent).toContain(' · 00:01 ');
    update({ cycle: 200 });
    expect(clock.toggle.textContent).toContain(' · 00:00 ');
    update({ cycle: 199.45, bpm: 132 });
    expect(clock.toggle.textContent).toContain(' · 00:01 ');
    expect(clock.toggle.textContent).toContain('left');
    update({ cycle: 200.6, bpm: 144 });
    expect(clock.toggle.textContent).toContain(' · +00:01 ');
    expect(clock.toggle.textContent).toContain('overtime');
    expect(clock.toggle.textContent).toContain(' · +00:01 overtime (est.)');
  });

  it('leaves timed overtime when seeking back to zero', () => {
    useOvertime();
    clock.startedAt = performance.now() - 300100;
    update({ cycle: 160.1, bpm: 80 });
    expect(clock.toggle.textContent).toContain(' · <1s ');
    expect(clock.toggle.textContent).toContain('overtime');
    expect(clock.toggle.textContent).toContain(' · <1s overtime');
    clock.startedAt = performance.now() - 310500;
    update({ cycle: 163.5, bpm: 80 });
    expect(clock.toggle.title).toBe('Elapsed: 05:10');
    expect(clock.toggle.textContent).toContain(' · +00:10 ');
    expect(clock.toggle.textContent).toContain('overtime');
    expect(railFraction(clock.livePosition.current, clock.span)).toBe(1);
    expect(clock.rail.getAttribute('role')).toBe('slider');
    clock.editButtons.cycle.click();
    input('0');
    expect(writes[0].action).toBe('seek');
    expect(writes[0].value).toBe(0);
    const origin = clock.startedAt;
    update({ cycle: 0 });
    ack(writes[0].id, 'applied', 'Seek observed');
    expect(clock.startedAt).toBe(origin);
    expect(railFraction(clock.livePosition.current, clock.span)).toBe(0);
    expect(clock.toggle.title).toBe('Elapsed: 05:10');
  });

  it('keeps live stream values and transport independent of an invalid saved set length', () => {
    setLength('00:00');
    expect(clock.values.bpm.textContent).toBe('128');
    expect(clock.values.cycle.textContent).toBe('172');
    expect(clock.values.beat.textContent).toBe('3');
    expect(clock.suffixes.beat.textContent).toBe('/ 4');
    expect(clock.toggle.title).toBe('Elapsed: 00:00');
    expect(clock.toggle.textContent).toContain('set length unavailable');
    expect(clock.values.section.textContent).toBe('22');
    expect(clock.toggle.textContent).toContain('C172');
    expect(clock.rail.tabIndex).toBe(-1);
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
    clock.editButtons.bpm.click();
    input('140');
    expect(writes[1].action).toBe('bpm');
    expect(writes[1].value).toBe(140);
    update({ bpm: 140 });
    ack(writes[1].id, 'applied', 'Tempo observed');
    expect(clock.values.bpm.textContent).toBe('140');
    setLength('300');
    expect(clock.rail.tabIndex).toBe(0);
    expect(clock.lastHint).toBe('');
  });

  it('edits with explicit apply, validates context shifts, waits for terminal ack', () => {
    clock.editButtons.bpm.click();
    clock.editorInput.value = '144';
    update({ cycle: 173.5 });
    expect(clock.editorInput.value).toBe('144');
    update({ bpm: 130 });
    input('144');
    expect(writes.length).toBe(0);
    expectLogged('context changed');
    input('144');
    expect(writes[0].action).toBe('bpm');
    expect(writes[0].value).toBe(144);
    expect(clock.values.bpm.textContent).toBe('130');
    ack(writes[0].id, 'accepted', 'queued');
    expect(clock.pending).not.toBe(null);
    expect(clock.resetButton.disabled).toBe(true);
    update({ bpm: 144 });
    ack(writes[0].id, 'applied', 'Tempo observed');
    expect(clock.pending).toBe(null);
    expect(clock.values.bpm.textContent).toBe('144');
    clock.editButtons.cycle.click();
    input('Infinity');
    expect(writes.length).toBe(1);
    clock.editorInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(clock.editorForm.hidden).toBe(true);
    expect(document.activeElement).toBe(clock.editButtons.cycle);
  });

  it('seeks absolute cycles immediately with Link enabled, including the target endpoint', () => {
    useOvertime();
    setLength('200');
    update({ link: true, cycle: 1100 });
    spyOn(clock.rail, 'getBoundingClientRect').andReturn({ left: 100, width: 800 });
    const click = clientX => clock.rail.dispatchEvent(new MouseEvent('click', { clientX }));
    pointer('mousemove', 100);
    expect(clock.hoverLabel.textContent).toBe('Section 1 · Cycle 0');
    pointer('mousemove', 900);
    expect(clock.hoverLabel.textContent).toBe('Section 26 · Cycle 200');
    pointer('mousemove', 300);
    expect(clock.hoverLabel.textContent).toBe('Section 7 · Cycle 50');
    click(300);
    expect(clock.confirmBox.hidden).toBe(true);
    expect(writes[0].action).toBe('seek');
    expect(writes[0].value).toBe(50);
    click(500);
    expect(writes.length).toBe(1);
    ack(writes[0].id, 'applied', 'Seek observed');
    click(900);
    expect(writes[1].value).toBe(200);
    ack(writes[1].id, 'applied', 'Seek observed');
    click(100);
    expect(writes[2].value).toBe(0);
  });

  it('supports keyboard seeking and ignores pending, editing, stale session and offline gestures', () => {
    setLength('200');
    update({ link: true });
    clock.editButtons.bpm.click();
    railKey('ArrowRight');
    expect(writes.length).toBe(0);
    clock.closeEditor(false);
    publish({ session: 'fixture-b' });
    railKey('ArrowRight');
    expect(writes.length).toBe(0);
    railKey('ArrowRight');
    expect(writes[0].value).toBe(173);
    railKey('Home');
    expect(writes.length).toBe(1);
    ack(writes[0].id, 'applied', 'Seek observed');
    publish({ cycle: 190.5 });
    railKey('ArrowLeft');
    expect(writes[1].value).toBe(189);
    ack(writes[1].id, 'applied', 'Seek observed');
    railKey('End');
    expect(writes[2].value).toBe(200);
    ack(writes[2].id, 'applied', 'Seek observed');
    railKey('Home');
    expect(writes[3].value).toBe(0);
    update({ status: 'offline' });
    clock.rail.dispatchEvent(new MouseEvent('click', { clientX: 200 }));
    expect(writes.length).toBe(4);
    expect(clock.rail.getAttribute('role')).toBe('slider');
    expect(clock.rail.getAttribute('aria-disabled')).toBe('true');
    expect(clock.rail.getAttribute('aria-valuenow')).toBe('0');
    expect(clock.rail.getAttribute('aria-valuetext')).toBe('Unavailable');
  });

  it('cancels an in-flight Link click when the rail changes under the pointer', () => {
    setLength('200');
    update({ link: true });
    spyOn(clock.rail, 'getBoundingClientRect').andReturn({ left: 100, width: 800 });
    const press = () => clock.rail.dispatchEvent(new PointerEvent('pointerdown', { clientX: 500, isPrimary: true }));
    press();
    setLength('300');
    pointer('click', 500);
    expect(writes).toEqual([]);
    press();
    clock.setPanelVisible(false);
    clock.setPanelVisible(true);
    pointer('click', 500);
    expect(writes).toEqual([]);
    press();
    pointer('click', 500);
    expect(writes[0].value).toBe(150);
  });

  it('checks timestamp continuity across offline gaps before resuming prediction', () => {
    const stamp = snapshot.sampledAt;
    const span = clock.span;
    update({ status: 'offline' });
    expect(clock.motionFrame).toBe(null);
    update({ status: 'online', sampledAt: stamp, cycle: 20 });
    expect(clock.anchor.valid).toBe(false);
    expect(clock.motionFrame).toBe(null);
    expect(playhead()).toBeCloseTo(2000 / span, 4);
    update({ sampledAt: Date.now() + 1, cycle: 20.1 });
    expect(clock.anchor.valid).toBe(true);
    expect(clock.anchor.correction).toBe(0);
    expect(clock.motionFrame).not.toBe(null);
  });

  it('blocks stale cycle rail gestures when the target or Link context changes before dispatch', () => {
    setLength('200');
    update({ link: false, cycle: 100 });
    spyOn(clock.rail, 'getBoundingClientRect').andReturn({ left: 100, width: 800 });
    const click = () => clock.rail.dispatchEvent(new MouseEvent('click', { clientX: 500 }));
    atom.config.set('pulsar-tidal-clock.setLength', '300');
    click();
    expect(writes).toEqual([]);
    publish({ link: true });
    click();
    expect(writes).toEqual([]);
    atom.config.set('pulsar-tidal-clock.cyclesPerSection', 4);
    click();
    expect(writes).toEqual([]);
    click();
    expect(writes[0].value).toBe(150);
    ack(writes[0].id, 'applied', 'Seek observed');
    atom.config.set('pulsar-tidal-clock.setLength', '05:00');
    railKey('End');
    expect(writes.length).toBe(1);
    expect(clock.rail.getAttribute('role')).toBe('slider');
  });

  it('requires confirmation for Link seek and reset, separates hush and handles session loss', () => {
    update({ link: true });
    clock.editButtons.cycle.click();
    input('176');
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
    expectLogged('unknown');
    expect(clock.hushButton.disabled).toBe(true);
    update({ status: 'online', session: 'fixture-b', ack: { id: '', status: 'none', message: '' } });
    expect(writes.length).toBe(2);
    expect(clock.hushButton.disabled).toBe(false);
  });

  it('preserves the timer until a matching dashboard Reset is definitively applied', () => {
    clock.startedAt = performance.now() - 90500;
    const original = clock.startedAt;
    update({ bpm: 120 });
    for (const status of ['rejected', 'uncertain']) {
      clock.resetButton.click();
      const request = writes[writes.length - 1];
      expect(request.action).toBe('reset');
      ack(request.id, status, 'Reset ' + status);
      expect(clock.startedAt).toBe(original);
      expect(clock.span).toBe(160);
    }
    clock.resetButton.click();
    const id = writes[writes.length - 1].id;
    ack(id, 'accepted', 'Queued');
    expect(clock.startedAt).toBe(original);
    ack('unrelated', 'applied', 'Unrelated seek');
    expect(clock.startedAt).toBe(original);
    update({ cycle: 0 });
    ack(id, 'applied', 'Reset observed');
    expect(clock.startedAt).toBeGreaterThan(original);
    expect(clock.span).toBe(150);
    expect(clock.toggle.title).toBe('Elapsed: 00:00');
    const restarted = clock.startedAt;
    clock.update();
    expect(clock.startedAt).toBe(restarted);
    clock.hushButton.click();
    ack(writes[writes.length - 1].id, 'applied', 'Hush observed');
    expect(clock.startedAt).toBe(restarted);
  });

  it('restarts the timer on an acknowledged Reset in cycle mode and preserves it when switching back', () => {
    clock.startedAt = performance.now() - 90500;
    const original = clock.startedAt;
    setLength('200');
    expect(clock.startedAt).toBe(original);
    clock.resetButton.click();
    update({ cycle: 0 });
    ack(writes[0].id, 'applied', 'Reset observed');
    expect(clock.startedAt).toBeGreaterThan(original);
    const restarted = clock.startedAt;
    setLength('05:00');
    expect(clock.startedAt).toBe(restarted);
    expect(clock.toggle.title).toBe('Elapsed: 00:00');
  });

  it('does not reset elapsed on command timeout, late acknowledgement or connection loss', () => {
    clock.startedAt = performance.now() - 90500;
    const origin = clock.startedAt;
    clock.resetButton.click();
    const timedOut = writes[0].id;
    clock.pending.since = Date.now() - 15001;
    clock.update();
    expect(clock.pending).toBe(null);
    ack(timedOut, 'applied', 'Late Reset observed');
    expect(clock.startedAt).toBe(origin);
    clock.resetButton.click();
    const lost = writes[1].id;
    update({ status: 'offline', session: undefined });
    expect(clock.pending).toBe(null);
    update({ status: 'online', session: 'fixture-a', cycle: 0, ack: { id: lost, status: 'applied', message: 'Reset observed' } });
    expect(clock.startedAt).toBe(origin);
    expect(writes.length).toBe(2);
  });

  it('toggles settings from the gear beside cycle position without changing the clock', () => {
    const root = clock.panel.getItem();
    const gear = root.querySelector('.tidal-clock-settings-button');
    expect(gear.previousElementSibling).toBe(clock.passLabel);
    const form = root.querySelector('#' + gear.getAttribute('aria-controls'));
    expect(gear.getAttribute('aria-label').toLowerCase()).toContain('set length');
    expect(form.hidden).toBe(true);
    gear.focus();
    expect(document.activeElement).toBe(gear);
    gear.click();
    expect(gear.getAttribute('aria-expanded')).toBe('true');
    expect(form.hidden).toBe(false);
    expect(clock.lengthInput.value).toBe('05:00');
    expect(clock.sectionInput.value).toBe('8');
    expect(clock.behaviorInput.tagName).toBe('SELECT');
    expect(Array.from(clock.behaviorInput.options, option => option.value).sort()).toEqual(['overtime', 'passes']);
    gear.click();
    expect(gear.getAttribute('aria-expanded')).toBe('false');
    expect(form.hidden).toBe(true);
    expect(writes.length).toBe(0);
  });

  it('applies and cancels end behavior without rebasing a timed span at the new tempo', () => {
    const origin = clock.startedAt;
    clock.panel.getItem().querySelector('.tidal-clock-settings-button').click();
    draftBehavior('overtime');
    update({ bpm: 120 });
    expect(clock.behaviorInput.value).toBe('overtime');
    expect(clock.livePosition.pass).toBe(2);
    clock.cancelSettings();
    expect(clock.behaviorInput.value).toBe('passes');
    draftBehavior('overtime');
    clock.applySettings();
    expect(atom.config.get(behaviorKey)).toBe('overtime');
    expect(clock.span).toBe(160);
    expect(clock.values.section.textContent).toBe('22');
    expect(clock.toggle.textContent).toContain('overtime');
    expect(clock.passLabel.textContent).not.toContain('Pass 2');
    draftBehavior('passes');
    clock.applySettings();
    expect(atom.config.get(behaviorKey)).toBe('passes');
    expect(clock.span).toBe(160);
    expect(clock.passLabel.textContent).toBe('Pass 2');
    expect(clock.values.section.textContent).toBe('2');
    expect(clock.startedAt).toBe(origin);
    expect(writes).toEqual([]);
  });

  it('recalculates a repeated Tidal duration once per command at the current tempo', () => {
    atom.config.set('pulsar-tidal-clock.cyclesPerSection', 16);
    update({ session: 'machine', bpm: 138, lengthEdit: { revision: 1, value: '5:00' } });
    const origin = clock.startedAt;
    update({ bpm: 128, cycle: 336 });
    expect(clock.span).toBe(172.5);
    expect(clock.liveGrid.count).toBe(11);
    update({ lengthEdit: { revision: 2, value: '5:00' } });
    expect(clock.span).toBe(160);
    expect(clock.liveGrid.count).toBe(10);
    expect(clock.livePosition.pass).toBe(3);
    expect(clock.livePosition.current).toBe(16);
    update({ bpm: 120 });
    expect(clock.span).toBe(160);
    expect(clock.startedAt).toBe(origin);
    expect(writes).toEqual([]);
  });

  it('applies each Tidal length edit once and protects a concurrent settings draft', () => {
    const origin = clock.startedAt;
    draftLength('24');
    publish({ bpm: 120, lengthEdit: { revision: 1, value: '1:00' } });
    clock.applySettings();
    expectLogged('Saved settings changed');
    expect(clock.lengthInput.value).toBe('24');
    expect(clock.span).toBe(30);
    clock.applySettings();
    update({ bpm: 240 });
    expect(clock.span).toBe(24);
    update({ lengthEdit: { revision: 2, value: '1:00' } });
    expect(clock.lengthInput.value).toBe('01:00');
    expect(clock.span).toBe(60);
    update({ lengthEdit: { revision: 3, value: '20000000:00' } });
    expectLogged('setLength rejected');
    update({ bpm: 120 });
    expect(clock.span).toBe(60);
    expect(clock.startedAt).toBe(origin);
    expect(writes).toEqual([]);
  });

  it('rejects a settings draft after an external end behavior change', () => {
    clock.panel.getItem().querySelector('.tidal-clock-settings-button').click();
    draftLength('24');
    useOvertime();
    clock.applySettings();
    expectLogged('Saved settings changed');
    expect(atom.config.get(behaviorKey)).toBe('overtime');
    expect(atom.config.get('pulsar-tidal-clock.setLength')).toBe('05:00');
    clock.cancelSettings();
    expect(clock.behaviorInput.value).toBe('overtime');
    expect(clock.lengthInput.value).toBe('05:00');
  });

  it('routes cursor movement and deletion to the focused clock input', () => {
    clock.panel.getItem().querySelector('.tidal-clock-settings-button').click();
    clock.editButtons.position.click();
    for (const field of [clock.lengthInput, clock.sectionInput, clock.editorInput]) {
      field.focus();
      expect(document.activeElement).toBe(field);
      for (const keystrokes of ['left', 'right', 'backspace', 'delete']) {
        const [binding] = atom.keymaps.findKeyBindings({ target: field, keystrokes });
        expect(binding?.command).toBe('native!');
      }
    }
    expect(writes).toEqual([]);
  });

  it('does not rebase a focused target draft onto an external saved change', () => {
    clock.panel.getItem().querySelector('.tidal-clock-settings-button').click();
    const length = clock.lengthInput;
    length.focus();
    expect(document.activeElement).toBe(length);
    expect(length.value).toBe('05:00');
    setLength('120');
    expect(length.value).toBe('05:00');
    draftLength('80');
    clock.applySettings();
    expect(atom.config.get('pulsar-tidal-clock.setLength')).toBe('120');
    expectLogged('Saved settings changed');
    clock.applySettings();
    expect(atom.config.get('pulsar-tidal-clock.setLength')).toBe('80');
    expect(clock.suffixes.cycle.textContent).toBe('/ 80');
    expect(writes).toEqual([]);
  });

  it('guards a focused section edit against external changes to either setting', () => {
    clock.panel.getItem().querySelector('.tidal-clock-settings-button').click();
    clock.sectionInput.focus();
    expect(document.activeElement).toBe(clock.sectionInput);
    draftSection('16');
    setLength('120');
    expect(clock.sectionInput.value).toBe('16');
    clock.applySettings();
    expect(atom.config.get('pulsar-tidal-clock.setLength')).toBe('120');
    expect(atom.config.get('pulsar-tidal-clock.cyclesPerSection')).toBe(8);
    expectLogged('Saved settings changed');
    clock.cancelSettings();
    expect(clock.lengthInput.value).toBe('120');
    expect(clock.sectionInput.value).toBe('8');

    draftLength('160');
    atom.config.set('pulsar-tidal-clock.cyclesPerSection', 4);
    clock.update();
    expect(clock.lengthInput.value).toBe('160');
    clock.applySettings();
    expect(atom.config.get('pulsar-tidal-clock.setLength')).toBe('120');
    expect(atom.config.get('pulsar-tidal-clock.cyclesPerSection')).toBe(4);
    expect(writes).toEqual([]);
  });

  it('uses repeating sizes for jumps, pass boundaries, hover, bars and overtime', () => {
    update({ cycle: 20, lengthEdit: { revision: 1, value: '33' },
      sectionEdit: { revision: 1, value: '8 16 8 32' } });
    expect(clock.sectionInput.value).toBe('8 16 8 32');
    expect(clock.values.bar.textContent).toBe('13');
    expect(clock.suffixes.bar.textContent).toBe('/ 16');
    expect(clock.suffixes.section.textContent).toBe('/ 4');
    expect(clock.toggle.textContent).toContain('S2');
    expect(clock.rail.getAttribute('aria-valuetext')).toContain('Section 2');
    expect(clock.sectionTarget(-1)).toBe(0);
    expect(clock.sectionTarget(1)).toBe(24);
    const rect = clock.rail.getBoundingClientRect();
    clock.showHover(rect.left + rect.width * 25 / 33);
    expect(clock.hoverLabel.textContent).toContain('Section 3');
    update({ cycle: 32 });
    expect(sectionArrow('Next').disabled).toBe(true);
    update({ cycle: 33 });
    expect(clock.values.section.textContent).toBe('1');
    expect(clock.sectionTarget(1)).toBe(41);
    useOvertime();
    update({ cycle: 64 });
    expect(clock.values.section.textContent).toBe('5');
    expect(clock.sectionTarget(-1)).toBe(32);
    sectionArrow('Previous').click();
    expect(writes[0].value).toBe(32);
  });

  it('protects drafts and ignores repeated section edits after a local save', () => {
    draftSection('4  12');
    publish({ sectionEdit: { revision: 1, value: '8 16' } });
    clock.applySettings();
    expect(clock.settingsFeedback.textContent).toContain('Saved settings changed');
    expect(clock.sectionInput.value).toBe('4  12');
    clock.applySettings();
    update({ lengthEdit: { revision: 1, value: '55' } });
    expect(clock.sectionInput.value).toBe('4 12');
    expect(clock.span).toBe(55);
    publish({ sectionEdit: { revision: 2, value: '4 16' } });
    sectionArrow('Next').click();
    expect(writes).toEqual([]);
    expect(clock.sectionInput.value).toBe('4 16');
  });

  it('validates section sizes before writing any setting and keeps transport independent', () => {
    update({ status: 'offline' });
    clock.panel.getItem().querySelector('.tidal-clock-settings-button').click();
    draftLength('160');
    draftBehavior('overtime');
    for (const invalid of ['', '0', '-1', '1.5', '1000001', '8 0', '8*2', '8 1.5']) {
      draftSection(invalid);
      clock.applySettings();
      expect(atom.config.get('pulsar-tidal-clock.setLength')).toBe('05:00');
      expect(atom.config.get('pulsar-tidal-clock.cyclesPerSection')).toBe(8);
      expect(atom.config.get(behaviorKey)).not.toBe('overtime');
      expect(clock.sectionInput.getAttribute('aria-invalid')).toBe('true');
      expect(clock.settingsFeedback.textContent.toLowerCase()).toContain('section');
    }
    draftSection('16');
    clock.applySettings();
    expect(atom.config.get('pulsar-tidal-clock.setLength')).toBe('160');
    expect(atom.config.get('pulsar-tidal-clock.cyclesPerSection')).toBe(16);
    expect(atom.config.get(behaviorKey)).toBe('overtime');
    expect(clock.sectionInput.hasAttribute('aria-invalid')).toBe(false);
    update({ status: 'online', cycle: 172.5 });
    expect(clock.values.section.textContent).toBe('11');
    expect(clock.values.cycle.textContent).toBe('172');
    const origin = clock.startedAt;
    draftLength('00:00');
    draftSection('4');
    clock.applySettings();
    expect(atom.config.get('pulsar-tidal-clock.setLength')).toBe('160');
    expect(atom.config.get('pulsar-tidal-clock.cyclesPerSection')).toBe(16);
    clock.sectionInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(clock.sectionInput.value).toBe('16');
    expect(clock.lengthInput.value).toBe('160');
    expect(clock.startedAt).toBe(origin);
    expect(clock.hushButton.disabled).toBe(false);
    expect(writes).toEqual([]);
  });

  it('logs recovery details once per change alongside unknown command outcomes', () => {
    clock.resetButton.click();
    update({ status: 'offline', message: 'Clock worker stopped. Stop Clock and Start Clock.' });
    expectLogged('unknown');
    expectLogged('Clock worker stopped');
    update({ status: 'conflict', message: 'Another session owns the clock.' });
    expectLogged('Another session owns');
    expect(clock.connection.textContent).toBe('Clock conflict');
    const portConflict = 'Tidal Clock conflict: Tidal could not open control listener port 6010. Resolve that port conflict, reboot TidalCycles and Start Clock again.';
    update({ status: 'conflict', message: portConflict });
    expect(clock.connection.textContent).toBe('Clock conflict');
    expect(log).toHaveBeenCalledWith('[Tidal Clock]', portConflict);
    const count = log.callCount;
    clock.update();
    update({ status: 'online', message: undefined });
    expect(log.callCount).toBe(count);
    update({ status: 'conflict', message: portConflict });
    expect(log.callCount).toBe(count + 1);
    expect(log.mostRecentCall.args).toEqual(['[Tidal Clock]', portConflict]);
  });

  it('validates, saves and reloads local settings in the isolated atom environment', () => {
    update({ status: 'offline' });
    clock.panel.getItem().querySelector('.tidal-clock-settings-button').click();
    for (const invalid of ['', '00:00', '01:60', '-2', '1.5', '1000000001']) {
      draftLength(invalid);
      clock.applySettings();
      expect(atom.config.get('pulsar-tidal-clock.setLength')).toBe('05:00');
      expect(clock.lengthInput.getAttribute('aria-invalid')).toBe('true');
      expect(clock.settingsFeedback.textContent).toContain('MM:SS');
    }
    draftLength('240');
    clock.applySettings();
    expect(atom.config.get('pulsar-tidal-clock.setLength')).toBe('240');
    expect(writes.length).toBe(0);
    update({ status: 'online' });
    expect(clock.suffixes.cycle.textContent).toBe('/ 240');
    expect(railFraction(clock.livePosition.current, clock.span)).toBe(172.5 / 240);
    const origin = clock.startedAt;
    draftLength('02:30');
    clock.applySettings();
    expect(atom.config.get('pulsar-tidal-clock.setLength')).toBe('02:30');
    expect(clock.lengthInput.value).toBe('02:30');
    expect(clock.startedAt).toBe(origin);
    expect(clock.lengthInput.hasAttribute('aria-invalid')).toBe(false);
    draftLength('320');
    clock.lengthInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(clock.lengthInput.value).toBe('02:30');
    expect(atom.config.get('pulsar-tidal-clock.setLength')).toBe('02:30');
    expect(writes).toEqual([]);
  });

  it('uses the menu commands to start and stop only the selected session', () => {
    clockPackage.stop();
    const injected = [];
    spyOn(session, 'writeLine').andCallFake(line => injected.push(line));
    const { Bridge } = require('../lib/bridge');
    spyOn(Bridge.prototype, 'read').andCallFake(() => snapshot);
    atom.commands.dispatch(workspace, 'pulsar-tidal-clock:start-clock');
    expect(injected.length).toBe(1);
    expect(injected[0]).toContain('let tidalPulsarToken = ' + JSON.stringify(clockPackage.token));
    expect(injected[0]).toContain('pulsarStart tidalPulsarToken tidal');
    const token = clockPackage.token;
    const started = clockPackage.dashboard;
    expect(started.panel).toBeTruthy();
    atom.commands.dispatch(workspace, 'pulsar-tidal-clock:start-clock');
    expect(injected.length).toBe(1);
    atom.commands.dispatch(workspace, 'pulsar-tidal-clock:stop-clock');
    expect(injected[1]).toBe('tidalPulsarStop ' + JSON.stringify(token));
    expect(started.panel).toBe(null);
    expect(clockPackage.dashboard).toBe(null);
  });

  it('cleans up a partially started dashboard when status-bar attachment fails', () => {
    clockPackage.stop();
    const api = clockPackage.provideClock();
    const notify = spyOn(atom.notifications, 'addError');
    const attach = atom.workspace.addTopPanel.bind(atom.workspace);
    let panel;
    spyOn(atom.workspace, 'addTopPanel').andCallFake(options => {
      panel = attach(options);
      spyOn(panel, 'destroy').andCallThrough();
      return panel;
    });
    const statusBar = clockPackage.consumeStatusBar({ addRightTile() { throw new Error('test tile failure'); } });
    const lines = [];
    spyOn(session, 'writeLine').andCallFake(line => lines.push(line));

    clockPackage.start();

    expect(notify.callCount).toBe(1);
    expect(panel.destroy.callCount).toBe(1);
    expect(clockPackage.dashboard).toBe(null);
    expect(clockPackage.timer).toBe(null);
    expect(lines[1]).toMatch(/^tidalPulsarStop /);
    expect(api.snapshot()).toBe(null);
    statusBar.dispose();
  });

  it('withdraws on stop and rejects retained callbacks after a synchronous restart', () => {
    const api = clockPackage.provideClock();
    const stale = clock;
    const oldFrame = api.snapshot();
    const seen = [];
    const { Bridge } = require('../lib/bridge');
    spyOn(Bridge.prototype, 'read').andCallFake(() => snapshot);
    const send = spyOn(Bridge.prototype, 'send').andReturn('new-request');

    const listener = api.subscribe(frame => {
      seen.push(frame);
      if (frame && frame.session === 'fixture-b' && clockPackage.dashboard === stale) {
        expect(() => api.request(oldFrame, 'hush')).toThrow();
        expect(() => api.request(frame, 'seek', 1)).toThrow();
        clockPackage.stop();
        clockPackage.start();
      }
    });
    clock.editButtons.cycle.click();
    update({ session: 'fixture-b' });
    expect(seen).toContain(null);
    expect(clockPackage.provideClock()).toBe(api);
    expect(clockPackage.dashboard).not.toBe(stale);
    expect(api.snapshot().session).toBe('fixture-b');
    expect(api.snapshot()).not.toBe(oldFrame);
    stale.update();
    stale.hushButton.click();
    expect(send.callCount).toBe(0);
    expect(api.request(api.snapshot(), 'hush')).toBe('new-request');
    listener.dispose();
  });

  it('clears focus restoration for retained editors and confirmations on stop', () => {
    update({ link: true });
    clock.editButtons.cycle.click();
    input('10');
    expect(clock.confirmation).toBeTruthy();
    const restoreConfirmation = spyOn(clock.confirmation.focus, 'focus');
    const restoreEditor = spyOn(clock.editButtons.cycle, 'focus');
    clockPackage.stop();
    clock.confirmCancel.click();
    clock.closeEditor(true);
    expect(restoreConfirmation.callCount).toBe(0);
    expect(restoreEditor.callCount).toBe(0);
    expect(clock.editor).toBe(null);
    expect(clock.confirmation).toBe(null);
  });

  it('destroys the panel, sends Stop and withdraws even if the tile throws', () => {
    clockPackage.stop();
    const { Bridge } = require('../lib/bridge');
    spyOn(Bridge.prototype, 'read').andCallFake(() => snapshot);
    const lines = [];
    spyOn(session, 'writeLine').andCallFake(line => lines.push(line));
    const notify = spyOn(atom.notifications, 'addWarning');
    const statusBar = clockPackage.consumeStatusBar({ addRightTile() {
      return { destroy() { throw new Error('test tile cleanup failure'); } };
    } });
    clockPackage.start();
    const api = clockPackage.provideClock();
    const seen = [];
    const listener = api.subscribe(frame => seen.push(frame));
    const token = clockPackage.token;
    const panel = clockPackage.dashboard.panel;
    spyOn(panel, 'destroy').andCallThrough();

    clockPackage.stop();

    expect(panel.destroy.callCount).toBe(1);
    expect(notify.callCount).toBe(1);
    expect(lines[1]).toBe('tidalPulsarStop ' + JSON.stringify(token));
    expect(seen.length).toBe(2);
    expect(seen[1]).toBe(null);
    expect(clockPackage.timer).toBe(null);
    listener.dispose();
    statusBar.dispose();
  });

  it('keeps the only replacement started by a withdrawal subscriber', () => {
    const { Bridge } = require('../lib/bridge');
    spyOn(Bridge.prototype, 'read').andCallFake(() => snapshot);
    const launches = [];
    selectedSession = { ...session, writeLine: line => launches.push(line) };
    let replacement, timer, startedOnWithdrawal = false;
    const listener = clockPackage.provideClock().subscribe(frame => {
      if (frame || startedOnWithdrawal || clockPackage.dashboard) return;
      startedOnWithdrawal = true;
      clockPackage.start();
      replacement = clockPackage.dashboard;
      timer = clockPackage.timer;
    });

    clockPackage.start();

    expect(launches.length).toBe(1);
    expect(replacement.session).toBe(selectedSession);
    expect(clockPackage.dashboard).toBe(replacement);
    expect(clockPackage.timer).toBe(timer);
    listener.dispose();
  });

  it('rejects a stale selected session immediately before dispatch', () => {
    selectedSession = null;
    clock.hushButton.click();
    expect(writes.length).toBe(0);
    expect(clock.panel).toBe(null);
    expect(clockPackage.timer).toBe(null);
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
    expectLogged('unknown');
    expect(writes.length).toBe(1);
  });

  it('fits a compact and full panel and captures both set length modes in actual rendered styles', async () => {
    const root = clock.panel.getItem();
    const remote = require(path.join(process.resourcesPath, 'app.asar/node_modules/@electron/remote'));
    const win = remote.getCurrentWindow();
    const evidence = process.env.TIDAL_CLOCK_UI_EVIDENCE;
    if (evidence) {
      document.body.appendChild(workspace);
      Object.assign(workspace.style, { position: 'fixed', inset: '0 auto auto 0', display: 'flex', visibility: 'visible', zIndex: '99999', height: '100vh' });
      win.showInactive();
    }
    const capture = async name => {
      if (!evidence) return;
      await new Promise(resolve => require('timers').setTimeout(resolve, 450));
      fs.mkdirSync(evidence, { recursive: true });
      const rect = root.getBoundingClientRect();
      expect(document.elementFromPoint(rect.x + 8, rect.y + 8)).toBe(root);
      const image = await win.webContents.capturePage({ x: Math.floor(rect.left), y: Math.floor(rect.top), width: Math.floor(rect.width), height: Math.floor(rect.height) });
      expect(image.isEmpty()).toBe(false);
      fs.writeFileSync(path.join(evidence, name + '.png'), image.toPNG());
    };
    const checkLayout = width => {
      const cycleTotal = clock.suffixes.cycle.getBoundingClientRect();
      const rail = clock.rail.getBoundingClientRect();
      const gear = root.querySelector('.tidal-clock-settings-button').getBoundingClientRect();
      const pass = clock.passLabel.getBoundingClientRect();
      expect(pass.width).toBeGreaterThan(0);
      expect(pass.left).toBeGreaterThan(cycleTotal.right);
      expect(pass.right).toBeLessThan(root.getBoundingClientRect().right + 1);
      expect(pass.bottom <= gear.top || gear.bottom <= pass.top || pass.right <= gear.left || gear.right <= pass.left).toBe(true);
      expect(gear.width).toBeGreaterThan(0);
      expect(gear.left).toBeGreaterThan(cycleTotal.right);
      expect(rail.width).toBeGreaterThan(root.clientWidth - 24);
      expect(root.scrollWidth).toBeLessThan(root.clientWidth + 2);
      expect(root.scrollHeight).toBeLessThan(width === 1200 ? 85 : 145);
      const row = key => Math.round(clock.values[key].getBoundingClientRect().top);
      for (const key of ['beat', 'bar']) expect(row(key)).toBe(row('bpm'));
      for (const key of ['position', 'cycle']) expect(row(key)).toBe(row('section'));
      if (width === 620) expect(row('section')).toBeGreaterThan(row('bpm'));
      else expect(row('section')).toBe(row('bpm'));
      expect(Number.parseFloat(getComputedStyle(clock.values.position).fontSize)).toBeGreaterThan(18);
    };
    for (const width of [1200, 620]) {
      win.setSize(width, 720);
      workspace.style.width = `${width - 30}px`;
      // A fresh registration attaches at cycle zero before the rehearsal sample.
      update({ session: 'capture-' + width, cycle: 0, bpm: 128 });
      setLength('05:00');
      expect(clock.span).toBe(160);
      clock.startedAt = performance.now() - 165500;
      update({ cycle: 70.5, bpm: 128 });
      expect(clock.values.section.textContent).toBe('9');
      expect(clock.toggle.title).toBe('Elapsed: 02:45');
      expect(clock.values.position.textContent).toBe('02:12');
      expect(clock.suffixes.position.textContent).toBe('/ 05:00');
      expect(clock.suffixes.cycle.textContent).toBe('/ 160');
      expect(clock.toggle.textContent).toContain(' · 02:48 ');
      checkLayout(width);
      await capture(`dashboard-${width}`);
      const rect = clock.rail.getBoundingClientRect();
      pointer('mousemove', rect.right - 1);
      expect(clock.hoverLabel.getBoundingClientRect().right).toBeLessThan(rect.right + 1);
      pointer('mousemove', rect.left + rect.width * 0.405);
      expect(clock.hoverLabel.getBoundingClientRect().bottom).toBeLessThan(clock.values.position.getBoundingClientRect().top);
      await capture(`hover-${width}`);
      pointer('mouseleave');
      setLength('200');
      update({ cycle: 270.5 });
      expect(clock.passLabel.textContent).toBe('Pass 2');
      expect(clock.suffixes.cycle.textContent).toBe('/ 200');
      checkLayout(width);
      if (width === 620) {
        const canvas = clock.sectionCanvas;
        const expectedWidth = Math.min(4096, Math.round(canvas.clientWidth * window.devicePixelRatio));
        expect(canvas.width).toBe(expectedWidth);
        const cycleWidth = canvas.width / 200;
        if (cycleWidth >= 3) {
          const context = canvas.getContext('2d');
          const pixel = x => Array.from(context.getImageData(x, Math.floor(canvas.height / 2), 1, 1).data);
          const divider = Math.ceil(cycleWidth - 0.5);
          expect(pixel(divider)).not.toEqual(pixel(0));
          expect(pixel(divider - 1)).toEqual(pixel(0));
          expect(pixel(divider + 1)).toEqual(pixel(0));
        }
      }
      await capture(`dashboard-cycles-${width}`);
    }
    root.querySelector('.tidal-clock-settings-button').click();
    expect(clock.lengthInput.getBoundingClientRect().width).toBeGreaterThan(0);
    expect(clock.sectionInput.getBoundingClientRect().width).toBeGreaterThan(0);
    expect(clock.behaviorInput.getBoundingClientRect().width).toBeGreaterThan(0);
    expect(clock.behaviorInput.getBoundingClientRect().right).toBeLessThan(root.getBoundingClientRect().right + 1);
    expect(root.scrollWidth).toBeLessThan(root.clientWidth + 2);
    await capture('dashboard-620-settings');
    if (evidence) {
      win.setSize(930, 720);
      workspace.style.width = '900px';
      setLength('64');
      update({ cycle: 20, sectionEdit: { revision: 1, value: '8 16 8 32' } });
      await capture('variable-sections');
    }
  });
});
