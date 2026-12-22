'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { MelPumpApi, fakeClock, createDevice } = require('./helpers');

const MINUTE = 60000;

test('a new day does not show the old day\'s average compressor run', async () => {
  const clock = fakeClock('2026-03-15T23:00:00Z');
  try {
    const device = await createDevice();
    device.deviceTimezone = 'UTC';
    await device.trackRuns(0, false);
    for (let i = 0; i < 5; i += 1) {
      clock.advance(MINUTE);
      await device.trackRuns(40, false);
    }
    assert.ok(device.getCapabilityValue('melpump_avg_run_minutes_today') !== null);

    clock.set('2026-03-16T00:01:00Z');
    await device.trackRuns(0, false);
    assert.strictEqual(device.getCapabilityValue('melpump_avg_run_minutes_today'), null);
  } finally {
    clock.restore();
  }
});

test('heater time and compressor run time start over after a gap in the readings', async () => {
  const clock = fakeClock('2026-03-15T10:00:00Z');
  try {
    const device = await createDevice();
    device.deviceTimezone = 'UTC';
    await device.trackRuns(0, false);
    clock.advance(MINUTE);
    await device.trackRuns(40, false);
    await device.trackHeaters({ immersion: true });

    clock.advance(6 * 60 * MINUTE);
    await device.trackRuns(40, false);
    await device.trackHeaters({ immersion: true });
    assert.strictEqual(device.heaterOnSince.immersion.time, clock.now);

    clock.advance(MINUTE);
    await device.trackRuns(0, false);
    const stopped = device.fired.filter((f) => f.trigger === 'compressorStoppedTrigger').pop();
    assert.deepStrictEqual(stopped.tokens, { run_minutes: 0 });
  } finally {
    clock.restore();
  }
});

test('quiet and holiday switches get their last value back when shown again', async () => {
  const device = await createDevice({ store: { quietSet: true, holidaySet: false } });
  await device.onSettings({ newSettings: { show_switches: false }, changedKeys: ['show_switches'] });
  await device.onSettings({ newSettings: { show_switches: true }, changedKeys: ['show_switches'] });
  assert.strictEqual(device.getCapabilityValue('melpump_quiet_switch'), true);
  assert.strictEqual(device.getCapabilityValue('melpump_holiday_switch'), false);
});

test('a web page with HTTP 200 is an error, not an empty list', async () => {
  const api = new MelPumpApi({ apiKey: 'api_secret' });
  api._request = async () => '<html>Maintenance</html>';
  await assert.rejects(api.getDailyEnergy('42', '2026-03-14', '2026-03-14'), /unexpected response/);
  await assert.rejects(api.getAlarmHistory('42'), /unexpected response/);
});

test('alarms are checked while the heat pump is offline, live state and energy are not', async () => {
  const calls = [];
  const device = await createDevice({
    api: {
      getDevice: async () => ({ integrationActive: true, online: false }),
      getDeviceAccess: async () => ({ subscriptionActive: true, writeAccess: true }),
      getDeviceStatus: async () => { calls.push('status'); return null; },
      getAlarmHistory: async () => { calls.push('alarms'); return []; },
      getDailyEnergy: async () => { calls.push('energy'); return []; },
      getDayStates: async () => { calls.push('energy'); return []; },
    },
  });
  await device.pollOnce();
  assert.ok(device.offlineReason);
  assert.deepStrictEqual(calls, ['alarms']);
});
