'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { App, createDevice, fakeClock } = require('./helpers');

async function widgetDevice() {
  const device = await createDevice();
  device.deviceTimezone = 'UTC';
  device.store.writeAccess = true;
  await device.setAvailable();
  const set = (values) => Object.entries(values).forEach(([id, value]) => device.capabilities.set(id, value));
  set({
    measure_cop: 3.5,
    measure_power: 1200,
    melpump_tank_temperature: 45,
    'target_temperature.tank': 50,
    melpump_saving_mode: true,
    melpump_defrost: false,
  });
  return device;
}

function appWith(devices) {
  const app = Object.create(App.prototype);
  const sent = [];
  app.error = (err) => { throw err; };
  app.homey = {
    api: { realtime: async (event, data) => { sent.push([event, data.deviceId]); } },
    drivers: { getDriver: () => ({ getDevices: () => devices }) },
    __: (key) => key,
  };
  return { app, sent };
}

test('the widget status has today\'s figures, alarms, warnings and what buttons need', async () => {
  const clock = fakeClock('2026-03-15T12:00:00Z');
  try {
    const device = await widgetDevice();
    device.energyEstimates['2026-03-15'] = 10;
    device.heatEstimates = { '2026-03-15': 33.333 };
    device.runStats['2026-03-15'] = { starts: 4 };
    device.unacknowledgedAlarms = 2;
    device.lastAlarmText = '14:32 High pressure';
    device.lastStateAt = Date.now() - 60000;
    device.subscriptionWarning = 'inactive';
    device.deviceSettings = { smartEnergyActive: true };

    const status = device.getWidgetStatus();
    assert.strictEqual(status.deviceId, '42');
    assert.deepStrictEqual(status.today, { energy: 10, heat: 33.3, cop: 3.33, starts: 4 });
    assert.deepStrictEqual(status.alarms, { unacknowledged: 2, last: '14:32 High pressure', recent: [] });
    assert.deepStrictEqual(status.modes, ['saving']);
    assert.strictEqual(status.tankTarget, 50);
    assert.strictEqual(status.warning, 'inactive');
    assert.strictEqual(status.savingOn, true);
    assert.strictEqual(status.canWrite, true);
    assert.strictEqual(status.serverTime - status.updatedAt, 60000);

    // Too little energy for a meaningful COP.
    device.energyEstimates['2026-03-15'] = 0.05;
    device.heatEstimates = { '2026-03-15': 0.2 };
    assert.strictEqual(device.getWidgetStatus().today.cop, null);
  } finally {
    clock.restore();
  }
});

test('widget buttons run only their own actions', async () => {
  const device = await widgetDevice();
  const calls = [];
  device.applyHotWaterPreset = async (preset) => calls.push(`preset ${preset}`);
  device.forceSolarMode = async (minutes) => calls.push(`solar ${minutes}`);
  device.setSavingMode = async (on) => calls.push(`saving ${on}`);
  device.acknowledgeAlarms = async () => calls.push('ack');

  for (const action of ['hot_water_hot', 'hot_water_comfort', 'solar_1h', 'saving_on', 'saving_off', 'acknowledge_alarms']) {
    await device.runWidgetAction(action);
  }
  assert.deepStrictEqual(calls, ['preset hot', 'preset comfort', 'solar 60', 'saving true', 'saving false', 'ack']);
  for (const action of ['setDeviceState', '__proto__', 'constructor', undefined]) {
    await assert.rejects(device.runWidgetAction(action), /Unknown widget action/);
  }
});

test('the app pushes updates only while a widget is open', async () => {
  const device = await widgetDevice();
  const { app, sent } = appWith([device]);
  const flush = () => new Promise((resolve) => setImmediate(resolve));

  app.emitWidgetStatus(device);
  await flush();
  assert.strictEqual(sent.length, 0, 'no widget has asked for data');

  assert.strictEqual(app.getWidgetStatus('').deviceId, '42', 'empty setting shows the first heat pump');
  app.emitWidgetStatus(device);
  await flush();
  assert.deepStrictEqual(sent, [['status', '42']]);

  app.widgetSeenAt = Date.now() - 11 * 60000;
  app.emitWidgetStatus(device);
  await flush();
  assert.strictEqual(sent.length, 1, 'no request for over 10 minutes: closed');
});

test('a widget action returns the new status; an unknown heat pump is refused', async () => {
  const device = await widgetDevice();
  device.forceSolarMode = async () => {};
  const { app } = appWith([device]);
  assert.strictEqual((await app.runWidgetAction('42', 'solar_1h')).deviceId, '42');

  // A heat pump chosen in the widget that has been removed: no other heat pump instead.
  assert.deepStrictEqual(app.getWidgetStatus('removed'), { deviceRemoved: true });
  await assert.rejects(app.runWidgetAction('removed', 'solar_1h'), /widget.device_removed/);

  const empty = appWith([]).app;
  await assert.rejects(empty.runWidgetAction('42', 'solar_1h'), /widget\.no_device/);
  assert.strictEqual(empty.getWidgetStatus('42'), null);
});

test('the widget status has a 30-day history: final days, estimates and gaps', async () => {
  const device = await createDevice({ store: { timezone: 'UTC' } });
  device.deviceTimezone = 'UTC';
  const today = new Date().toISOString().slice(0, 10);
  const day = (back) => new Date(Date.parse(`${today}T00:00:00Z`) - back * 864e5).toISOString().slice(0, 10);

  device.recordDayHistory(day(3), [{ Total: 10.004, ProducedTotal: 33.333 }, { Total: 1, ProducedTotal: 2 }]);
  device.energyEstimates[day(1)] = 7.5;
  device.heatEstimates[day(1)] = 24;
  device.energyEstimates[today] = 0;

  const history = device.getWidgetStatus().history;
  assert.strictEqual(history.length, 30);
  assert.strictEqual(history[29].day, today);
  assert.strictEqual(history[0].day, day(29));
  const byDay = Object.fromEntries(history.map((entry) => [entry.day, entry]));
  assert.deepStrictEqual(byDay[day(3)], { day: day(3), kWh: 11, heat: 35.33, estimated: false }, 'sums the items of a day');
  assert.deepStrictEqual(byDay[day(1)], { day: day(1), kWh: 7.5, heat: 24, estimated: true }, 'an estimate until MelPump has the day');
  assert.deepStrictEqual(byDay[day(2)], { day: day(2), kWh: null, heat: null, estimated: false }, 'a day without data stays empty');
  assert.strictEqual(byDay[today].kWh, null, 'no energy yet today');
});

test('the history keeps only the last 30 days, and is saved with the statistics', async () => {
  const device = await createDevice();
  device.recordDayHistory('2026-01-01', [{ Total: 1, ProducedTotal: 3 }]);
  device.recordDayHistory('2026-03-15', [{ Total: 2, ProducedTotal: 6 }]);
  assert.deepStrictEqual(Object.keys(device.dayHistory), ['2026-03-15'], 'January is older than 30 days');
  await device.persistStats();
  assert.deepStrictEqual(device.store.dayHistory, device.dayHistory);
});

test('the widget status lists the latest alarms with their time, and has the boost state', async () => {
  const device = await createDevice();
  device.deviceTimezone = 'UTC';
  device.alarmHistory = [1, 2, 3, 4, 5, 6, 7].map((id) => ({
    id, type: 'high_pressure', label: 'High pressure', message: id === 7 ? 'Check the valve <b>now</b>' : '', at: Date.UTC(2026, 11, 18, 9, id), acknowledged: id < 6,
  }));
  const { recent } = device.getWidgetStatus().alarms;
  assert.strictEqual(recent.length, 5);
  assert.deepStrictEqual(recent[0], { time: '12-18 09:07', text: 'High pressure: Check the valve <b>now</b>', acknowledged: false });
  assert.strictEqual(recent[4].time, '12-18 09:03', 'newest first, five of them');

  assert.deepStrictEqual(device.getWidgetStatus().boost, { on: false, until: null });
  device.boostUntil = Date.now() + 60000;
  assert.strictEqual(device.getWidgetStatus().boost.on, true);
});

test('the hot water boost buttons start a 60-minute boost and end it', async () => {
  const sent = [];
  const device = await createDevice({
    store: { apiKey: 'api_x' },
    api: { setDeviceState: async (id, toggles) => { sent.push(toggles); return { success: true }; } },
  });
  await device.runWidgetAction('hot_water_boost_on');
  assert.deepStrictEqual(sent, [{ forceHotWater: true }]);
  assert.ok(Math.abs(device.boostUntil - Date.now() - 60 * 60000) < 2000);
  await device.runWidgetAction('hot_water_boost_off');
  assert.deepStrictEqual(sent[1], { forceHotWater: false });
  assert.strictEqual(device.boostUntil, null);
});
