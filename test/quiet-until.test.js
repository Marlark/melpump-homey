'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { createDevice, fakeClock } = require('./helpers');

async function device() {
  const d = await createDevice();
  d.deviceTimezone = 'Europe/Stockholm';
  d.store.writeAccess = true;
  d.pollSoon = () => {};
  const writes = [];
  d.api.setDeviceState = async (id, body) => { writes.push(body); };
  return { d, writes };
}

test('quiet mode until a time: on now, off at the next such time, also tomorrow', async () => {
  const clock = fakeClock('2026-12-20T21:00:00Z'); // 22:00 in Stockholm
  try {
    const { d, writes } = await device();
    await d.turnOnQuietUntil('07:00');
    assert.deepStrictEqual(writes, [{ QuietMode: true }]);
    assert.strictEqual(d.quietUntil, Date.parse('2026-12-21T06:00:00Z'));
    assert.strictEqual(d.store.quietUntil, d.quietUntil, 'kept over a restart');

    clock.set('2026-12-21T05:59:00Z');
    await d.endTimedFunctions();
    assert.strictEqual(writes.length, 1);

    clock.set('2026-12-21T06:00:00Z');
    await d.endTimedFunctions();
    assert.deepStrictEqual(writes[1], { QuietMode: false });
    assert.strictEqual(d.quietUntil, null);
    await d.endTimedFunctions();
    assert.strictEqual(writes.length, 2, 'switched off once');
  } finally {
    clock.restore();
  }
});

test('quiet mode until: a later time today, switching off by hand, and a bad time', async () => {
  const clock = fakeClock('2026-12-20T10:00:00Z');
  try {
    const { d, writes } = await device();
    await d.turnOnQuietUntil('23:30');
    assert.strictEqual(d.quietUntil, Date.parse('2026-12-20T22:30:00Z'));

    await d.setFunction('quiet', false);
    assert.strictEqual(d.quietUntil, null);
    clock.set('2026-12-21T00:00:00Z');
    await d.endTimedFunctions();
    assert.strictEqual(writes.length, 2);

    await assert.rejects(d.turnOnQuietUntil('25:00'), /device\.invalid_time/);
    assert.strictEqual(writes.length, 2, 'nothing sent for a bad time');
  } finally {
    clock.restore();
  }
});
