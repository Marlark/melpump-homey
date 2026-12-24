'use strict';

const test = require('node:test');
const assert = require('node:assert');
const {
  MelPumpApi, Driver, fakeClock, createDevice,
} = require('./helpers');

const MINUTE = 60000;

test('a start attempt of one reading is neither a start nor a stop', async () => {
  const clock = fakeClock('2026-03-15T10:00:00Z');
  try {
    const device = await createDevice();
    device.deviceTimezone = 'UTC';
    for (const frequency of [0, 12, 0, 0]) {
      await device.trackRuns(frequency, false);
      clock.advance(MINUTE);
    }
    assert.strictEqual(device.getCapabilityValue('melpump_compressor_starts_today'), 0);
    assert.deepStrictEqual(device.fired.filter((f) => String(f.trigger).startsWith('compressor')), []);
  } finally {
    clock.restore();
  }
});

test('with longer between the readings a start counts at once', async () => {
  const clock = fakeClock('2026-03-15T10:00:00Z');
  try {
    const device = await createDevice({ settings: { poll_interval: '5' } });
    device.deviceTimezone = 'UTC';
    await device.trackRuns(0, false);
    clock.advance(5 * MINUTE);
    await device.trackRuns(40, false);
    assert.strictEqual(device.getCapabilityValue('melpump_compressor_starts_today'), 1);
  } finally {
    clock.restore();
  }
});

test('reset of the normal COP forgets the earlier days and clears the comparison', async () => {
  const device = await createDevice({ store: { copHistory: { 0: [3, 3] }, copNormal: { day: '2026-03-14', cop: 3 } } });
  await device.addCapability('melpump_cop_vs_normal');
  await device.setCapabilityValue('melpump_cop_vs_normal', -20);
  await device.resetCopHistory();
  assert.deepStrictEqual(device.store.copHistory, {});
  assert.strictEqual(device.store.copNormal, null);
  assert.strictEqual(device.getCapabilityValue('melpump_cop_vs_normal'), null);
});

test('monthly report: once, early in the month, with the month before and the mode shares', async () => {
  const device = await createDevice({ settings: { month_report: true } });
  const months = { '2026-02': { kWh: 300, heat: 900 }, '2026-01': { kWh: 400, heat: 1000 } };
  const sent = () => device.fired.filter((f) => f.notification).map((f) => f.notification);

  await device.reportMonth('2026-03-06', months);
  assert.deepStrictEqual(sent(), [], 'too late in the month');

  device.addMonthModes('2026-02', 270, ['saving']);
  await device.reportMonth('2026-03-01', months);
  await device.reportMonth('2026-03-02', months);
  assert.strictEqual(sent().length, 1);
  assert.match(sent()[0], /device\.month_report .*"month":"February","kwh":300,"heat":900,"cop":3/);
  assert.match(sent()[0], /device\.month_report_compare .*"kwh":400,"cop":2\.5/);
  assert.match(sent()[0], /device\.month_report_modes .*"saving":100,"solar":0/);
});

test('monthly report: fetched and sent from the month totals, only when switched on', async () => {
  const clock = fakeClock('2026-03-01T12:00:00Z');
  try {
    for (const on of [false, true]) {
      const asked = [];
      const device = await createDevice({
        settings: { month_report: on },
        api: {
          getDailyEnergy: async (id, start) => {
            asked.push(start);
            return [{ Total: 100, ProducedTotal: 300 }];
          },
        },
      });
      device.deviceTimezone = 'UTC';
      await device.updatePeriodStats('2026-03-01', true);
      assert.strictEqual(device.fired.filter((f) => f.notification).length, on ? 1 : 0);
      assert.strictEqual(asked.includes('2026-01-01'), true);
    }
  } finally {
    clock.restore();
  }
});

test('pairing warns about a read-only token and an inactive subscription', async (t) => {
  t.mock.method(MelPumpApi.prototype, 'getDeviceAccess', async (id) => ({ subscriptionActive: id !== '43' }));
  const driver = Object.create(Driver.prototype);
  driver.log = () => {};
  driver.homey = { __: (key, tokens) => `${key} ${tokens.name}` };
  assert.deepStrictEqual(await driver.pairWarnings('api_token', [
    { id: '42', name: 'Home', writeAccess: true },
    { id: '43', name: 'Cabin', writeAccess: false },
  ]), ['pair.warning_read_only Cabin', 'pair.warning_subscription Cabin']);
});
