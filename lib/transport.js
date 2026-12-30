'use strict';
const { commandValue } = require('./bridge');

// One facade per package activation. No IPC, polling or Start on subscription.
module.exports = function transport(currentDashboard, currentSession) {
  const listeners = new Set();
  let frame = null, deadline, previous, submitted, closed = false;

  function snapshot() {
    if (!frame) return null;
    const owner = currentDashboard();
    const age = Date.now() - frame.sampledAt;
    if (closed || !owner?.session || owner.session !== currentSession() ||
        age < 0 || age >= 3000 || performance.now() >= deadline) frame = null;
    return frame;
  }

  function notify(listener) {
    try { listener(snapshot()); } catch (error) { console.error('Clock subscriber', error); }
  }
  function publish() {
    if (closed) return;
    const owner = currentDashboard();
    const s = owner?.snapshot;
    if (!owner) frame = previous = submitted = null;
    else if (s?.status !== 'online') frame = null;
    else {
      if (previous !== s) {
        previous = s;
        deadline = performance.now() + 3000 - (Date.now() - s.sampledAt);
        frame = Object.freeze({
          version: 1, session: s.session, publisher: s.publisher ?? null,
          cycle: s.cycle, bpm: s.bpm, beatsPerCycle: s.beatsPerCycle,
          sampledAt: s.sampledAt, sequence: s.sequence, link: s.link, linkRevision: s.linkRevision,
          ack: Object.freeze({ ...s.ack }), span: owner.livePosition ? owner.span : null
        });
      } else if (frame && frame.span !== (owner.livePosition ? owner.span : null)) {
        frame = Object.freeze({ ...frame, span: owner.livePosition ? owner.span : null });
      }
    }
    listeners.forEach(notify);
  }
  const api = Object.freeze({
    version: 1, snapshot,
    subscribe(listener) {
      if (closed || typeof listener !== 'function') throw Error('Unavailable Clock subscription');
      listeners.add(listener);
      notify(listener);
      return { dispose: () => listeners.delete(listener) };
    },
    request(basis, action, value) {
      commandValue(action, value);
      const owner = currentDashboard();
      if (!basis || basis !== snapshot() || previous === submitted ||
          !owner.canControl(action) || owner.editor) throw Error('Review current Clock before requesting a command');
      submitted = previous;
      if (basis.link && ['bpm', 'seek', 'reset'].includes(action)) owner.setPanelVisible(true);
      owner.prepareCommand(action, value, { publisher: basis.publisher });
      if (owner.confirmation) return 'confirmation';
      if (!owner.pending) throw Error('Clock did not submit command');
      return owner.pending.id;
    }
  });
  return { api, publish, dispose() {
    closed = true;
    frame = previous = submitted = null;
    listeners.forEach(notify);
    listeners.clear();
  } };
};
