'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { App, createDevice, fakeClock } = require('./helpers');

const store = () => ({
  dayHistory: { '2026-03-14': { kWh: 20, heat: 60 } },
  alarmHistory: [
    { id: 1, label: 'Offline', at: Date.parse('2026-03-14T02:00:00Z') },
    { id: 2, label: 'Offline', at: Date.parse('2026-03-14T03:00:00Z') },
    { id: 3, label: 'COP', at: Date.parse('2026-03-12T03:00:00Z') },
  ],
});

const sent = (device) => device.fired.filter((f) => f.notification).map((f) => f.notification);

test('morning summary: from 07:00, once, with yesterday and its alarms', async () => {
  const clock = fakeClock('2026-03-15T06:59:00Z');
  try {
    const device = await createDevice({ store: store(), settings: { morning_summary: true } });
    device.deviceTimezone = 'UTC';
    await device.checkMorningSummary();
    assert.deepStrictEqual(sent(device), [], 'too early');

    clock.advance(60 * 1000);
    await device.checkMorningSummary();
    await device.checkMorningSummary();
    assert.strictEqual(sent(device).length, 1);
    assert.match(sent(device)[0], /device\.morning_summary .*"kwh":20,"heat":60,"cop":3/);
    assert.match(sent(device)[0], /device\.morning_summary_alarms .*"count":2,"names":"Offline"/);
  } finally {
    clock.restore();
  }
});

test('morning summary: nothing when off or before the figures are in', async () => {
  const clock = fakeClock('2026-03-15T09:00:00Z');
  try {
    const off = await createDevice({ store: store() });
    off.deviceTimezone = 'UTC';
    await off.checkMorningSummary();
    const waiting = await createDevice({ settings: { morning_summary: true } });
    waiting.deviceTimezone = 'UTC';
    await waiting.checkMorningSummary();
    assert.deepStrictEqual([...sent(off), ...sent(waiting)], []);
    assert.strictEqual(waiting.store.morningSummarySent, undefined);
  } finally {
    clock.restore();
  }
});

test('a new token goes to the heat pumps it covers, never taking away write access', async () => {
  const changed = [];
  const pump = (id, writeAccess) => ({
    getData: () => ({ id }),
    getName: () => id,
    getStoreValue: () => writeAccess,
    updateApiKey: async (key, access) => {
      if (id === 'broken') throw new Error('no');
      changed.push([id, key, access]);
    },
  });
  const app = Object.create(App.prototype);
  Object.assign(app, {
    error: () => {},
    heatPumps: () => [pump('ok', true), pump('loses', true), pump('readonly', false), pump('missing', true), pump('broken', true)],
    homey: {
      drivers: {
        getDriver: () => ({
          fetchDevicesWithKey: async () => [
            { id: 'ok', writeAccess: true }, { id: 'loses', writeAccess: false },
            { id: 'readonly', writeAccess: false }, { id: 'broken', writeAccess: true },
          ],
        }),
      },
    },
  });

  assert.deepStrictEqual(await app.changeToken(' api_new '), {
    changed: ['ok', 'readonly'], readOnly: ['loses'], noAccess: ['missing'], failed: ['broken'],
  });
  assert.deepStrictEqual(changed, [['ok', 'api_new', true], ['readonly', 'api_new', false]]);
});
