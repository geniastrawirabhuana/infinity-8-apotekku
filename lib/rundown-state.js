'use strict';

(function attachRundownStateResolver(root, factory) {
  const resolveRundownStates = factory();
  if (typeof module === 'object' && module.exports) module.exports = { resolveRundownStates };
  else root.resolveRundownStates = resolveRundownStates;
}(globalThis, () => {
  function resolveRundownStates(items, override, eventDate, now) {
    const visible = (Array.isArray(items) ? items : []).filter((item) => item?.visible !== false)
      .slice().sort((a, b) => String(a.start || '').localeCompare(String(b.start || '')));
    const states = new Map();
    if (override?.mode === 'completed') {
      for (const item of visible) states.set(item.id, 'completed');
      return states;
    }
    if (override?.mode === 'agenda') {
      const selectedIndex = visible.findIndex((item) => item.id === override.agendaId);
      if (selectedIndex >= 0 && ['live', 'completed'].includes(override.status)) {
        visible.forEach((item, index) => {
          states.set(item.id, index < selectedIndex || (index === selectedIndex && override.status === 'completed')
            ? 'completed' : index === selectedIndex ? 'live' : 'upcoming');
        });
        return states;
      }
    }
    const eventDay = /^\d{4}-\d{2}-\d{2}$/u.test(String(eventDate || '')) ? eventDate : '';
    for (const item of visible) {
      const start = eventDay ? Date.parse(`${eventDay}T${item.start}:00+08:00`) : NaN;
      const end = eventDay ? Date.parse(`${eventDay}T${item.end}:00+08:00`) : NaN;
      states.set(item.id, Number.isFinite(end) && now >= end ? 'completed'
        : Number.isFinite(start) && now >= start ? 'live' : 'upcoming');
    }
    return states;
  }
  return resolveRundownStates;
}));
