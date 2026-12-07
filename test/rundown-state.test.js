'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveRundownStates } = require('../lib/rundown-state');
const { createAppServer } = require('../server');

const eventDate = '2026-12-30';
const agenda = [
  { id: 'registration', start: '08:00', end: '09:00', visible: true },
  { id: 'opening', start: '09:00', end: '09:30', visible: true },
  { id: 'program', start: '09:30', end: '10:00', visible: true },
  { id: 'hidden', start: '10:00', end: '11:00', visible: false }
];
const at = (time) => Date.parse(`${eventDate}T${time}:00+08:00`);
const automatic = { mode: 'automatic', agendaId: '', status: '' };

test('WO-067 automatic rundown transitions from upcoming through registration and each next agenda to completed', () => {
  const before = resolveRundownStates(agenda, automatic, eventDate, at('07:59'));
  assert.deepEqual([...before.values()], ['upcoming', 'upcoming', 'upcoming']);

  const registration = resolveRundownStates(agenda, automatic, eventDate, at('08:30'));
  assert.deepEqual([...registration.values()], ['live', 'upcoming', 'upcoming']);

  const handoff = resolveRundownStates(agenda, automatic, eventDate, at('09:30'));
  assert.deepEqual([...handoff.values()], ['completed', 'completed', 'live']);
  assert.equal([...handoff.values()].filter((state) => state === 'live').length, 1);

  const finished = resolveRundownStates(agenda, automatic, eventDate, at('10:00'));
  assert.deepEqual([...finished.values()], ['completed', 'completed', 'completed']);
});

test('WO-067 manual override handles a delayed event and can return to automatic scheduling', () => {
  const delayed = resolveRundownStates(agenda, { mode: 'agenda', agendaId: 'opening', status: 'live' }, eventDate, at('10:15'));
  assert.deepEqual([...delayed.values()], ['completed', 'live', 'upcoming']);

  const manuallyFinished = resolveRundownStates(agenda, { mode: 'agenda', agendaId: 'opening', status: 'completed' }, eventDate, at('10:15'));
  assert.deepEqual([...manuallyFinished.values()], ['completed', 'completed', 'upcoming']);

  const completedEvent = resolveRundownStates(agenda, { mode: 'completed' }, eventDate, at('08:00'));
  assert.deepEqual([...completedEvent.values()], ['completed', 'completed', 'completed']);

  const returnedToAutomatic = resolveRundownStates(agenda, automatic, eventDate, at('09:45'));
  assert.deepEqual([...returnedToAutomatic.values()], ['completed', 'completed', 'live']);
});

test('WO-067 missing or invalid schedule data never creates multiple live agenda states', () => {
  const states = resolveRundownStates(agenda, automatic, '', Date.now());
  assert.equal([...states.values()].filter((state) => state === 'live').length, 0);
  assert.deepEqual([...states.values()], ['upcoming', 'upcoming', 'upcoming']);
});

test('WO-067 development simulation flag is injected only by a development server', async () => {
  const previous = process.env.NODE_ENV;
  const fetchRoot = async (environment) => {
    process.env.NODE_ENV = environment;
    const server = createAppServer({ pool: null });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/`);
      return await response.text();
    } finally { await new Promise((resolve) => server.close(resolve)); }
  };
  try {
    assert.match(await fetchRoot('development'), /data-development-preview="true"/u);
    assert.doesNotMatch(await fetchRoot('production'), /data-development-preview="true"/u);
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});
