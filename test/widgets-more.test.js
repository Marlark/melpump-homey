'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { createDevice, fakeClock } = require('./helpers');

async function device(settings = {}) {
  const d = await createDevice({ settings });
  d.deviceTimezone = 'UTC';
  d.store.writeAccess = true;
  await d.setAvailable();
  return d;
}
const set = (d, values) => Object.entries(values).forEach(([id, value]) => d.capabilities.set(id, value));

test('cost widget: not set without a price, with the figures when there is one', async () => {
  const clock = fakeClock('2026-03-15T12:00:00Z');
  try {
    const d = await device();
    assert.deepStrictEqual(
      [d.getWidgetStatus().cost.set, d.getWidgetStatus().cost.today],
      [false, null],
    );
    set(d, {
      melpump_electricity_price: 1.2, melpump_cost_today: 8.4, melpump_cost_yesterday: 20, melpump_cost_this_month: 200,
    });
    d.dayHistory['2026-03-14'] = { kWh: 15.5, heat: 50 };
    d.energyEstimates['2026-03-15'] = 7.04;
    assert.deepStrictEqual(d.getWidgetStatus().cost, {
      set: true, price: 1.2, today: 8.4, yesterday: 20, month: 200, energyToday: 7, energyYesterday: 15.5, energyMonth: null,
    });
  } finally {
    clock.restore();
  }
});

test('zone widget: zone 2 only when the heat pump has it; temporary changes are shown', async () => {
  const d = await device();
  set(d, { measure_temperature: 20.5, target_temperature: 21, melpump_zone_active: true });
  let { zones } = d.getWidgetStatus().zones ? d.getWidgetStatus() : {};
  assert.deepStrictEqual(zones.zones.map((z) => [z.zone, z.room, z.target]), [['1', 20.5, 21]]);
  assert.deepStrictEqual([zones.min, zones.max, zones.step], [10, 30, 0.5]);

  set(d, { 'measure_temperature.zone2': 19, 'target_temperature.zone2': 20 });
  d.temperatureAdjustments['2'] = { original: 19, applied: 20, until: 1234 };
  ({ zones } = d.getWidgetStatus());
  assert.deepStrictEqual(zones.zones.map((z) => [z.zone, z.room, z.target, z.adjustedUntil]), [['1', 20.5, 21, null], ['2', 19, 20, 1234]]);
});

test('zone buttons: the value is checked, rounded and kept inside the limits, and ends a temporary change', async () => {
  const d = await device();
  set(d, { target_temperature: 21 });
  const written = [];
  d.api.setDeviceSettings = async (id, body) => { written.push(body); };
  d.pollSoon = () => {};
  d.temperatureAdjustments['1'] = { original: 20, applied: 21, until: Date.now() + 3600000 };

  await d.runWidgetAction('zone1_target', 22.3);
  assert.deepStrictEqual(written.pop(), { temperatureZone1: 22.5 });
  assert.strictEqual(d.getCapabilityValue('target_temperature'), 22.5);
  assert.strictEqual(d.temperatureAdjustments['1'], undefined, 'a later restore must not overwrite the new target');

  await d.runWidgetAction('zone1_target', 99);
  assert.deepStrictEqual(written.pop(), { temperatureZone1: 30 });
  await d.runWidgetAction('zone1_target', -5);
  assert.deepStrictEqual(written.pop(), { temperatureZone1: 10 });

  for (const bad of ['abc', NaN, undefined, null, {}]) {
    await assert.rejects(d.runWidgetAction('zone1_target', bad));
  }
  await assert.rejects(d.runWidgetAction('zone2_target', 21), 'no zone 2 on this heat pump');
  assert.strictEqual(written.length, 0);
});

test('control widget: presets, and quiet mode and holiday as last set from Homey', async () => {
  const d = await device();
  d.deviceSettings = { quickIndoorHomeTemperature: 21, quickIndoorAwayTemperature: 17 };
  set(d, { target_temperature: 20, melpump_saving_mode: false, melpump_quiet_switch: true });
  d.holidayUntil = 5000;
  const control = d.getWidgetStatus().control;
  assert.deepStrictEqual(control.presets, { home: 21, away: 17 });
  assert.strictEqual(control.quiet, true);
  assert.strictEqual(control.holidayUntil, 5000);
  assert.strictEqual(control.target, 20);

  d.deviceSettings = null;
  assert.deepStrictEqual(d.getWidgetStatus().control.presets, { home: null, away: null });
});

test('control and solar buttons call their own methods only', async () => {
  const d = await device();
  const calls = [];
  d.applyPreset = async (preset) => calls.push(`preset ${preset}`);
  d.setFunction = async (fn, on) => calls.push(`${fn} ${on}`);
  d.clearSolarMode = async () => calls.push('clear solar');
  for (const action of ['preset_home', 'preset_away', 'quiet_on', 'quiet_off', 'holiday_off', 'solar_clear']) {
    await d.runWidgetAction(action);
  }
  assert.deepStrictEqual(calls, ['preset home', 'preset away', 'quiet true', 'quiet false', 'holiday false', 'clear solar']);
  await assert.rejects(d.runWidgetAction('zone1_target_', 21), /Unknown widget action/);
});

test('efficiency widget: COP now, yesterday, against normal, and the month', async () => {
  const d = await device();
  set(d, {
    measure_cop: 3.2, melpump_cop_yesterday: 3.4, melpump_cop_vs_normal: -5.5, melpump_scop_30d: 3.1,
  });
  const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
  d.deviceTimezone = 'UTC';
  d.store.copNormal = { day: daysAgo(3), cop: 3.6 };
  assert.strictEqual(d.getWidgetStatus().efficiency.normal, null, 'an old normal is not drawn');
  d.store.copNormal = { day: daysAgo(1), cop: 3.6 };
  assert.deepStrictEqual(d.getWidgetStatus().efficiency, {
    cop: 3.2, yesterday: 3.4, normal: 3.6, vsNormal: -5.5, month: null, scop30: 3.1, starts: null,
  });
});

test('health widget reads the app\'s own records, also when the run statistics capabilities are hidden', async () => {
  const clock = fakeClock('2026-03-15T12:00:00Z');
  try {
    const d = await device({
      last_service: '2025-12-01', service_interval_months: 12, last_filter_cleaning: '2025-09-15', filter_interval_months: 6,
    });
    d.runStats['2026-03-15'] = {
      starts: 3, hours: 2, defrosts: 2, defrostMinutes: 7.6, immersionMinutes: 10.4, boosterMinutes: 0,
    };
    d.store.legionellaDays = 4;
    set(d, { melpump_flow_rate: 14.2, melpump_delta_t: 5.1 });
    assert.deepStrictEqual(d.getWidgetStatus().health, {
      flowRate: 14.2, deltaT: 5.1, defrosts: 2, defrostMinutes: 8, immersionMinutes: 10, boosterMinutes: 0,
      legionellaDays: 4, service: '2026-12-01', filter: '2026-03-15', today: '2026-03-15',
    });
    const none = (await device()).getWidgetStatus().health;
    assert.deepStrictEqual(
      [none.defrosts, none.legionellaDays, none.service, none.filter],
      [null, null, null, null],
    );
  } finally {
    clock.restore();
  }
});

test('solar widget: present only when the heat pump has solar mode', async () => {
  const d = await device();
  assert.strictEqual(d.getWidgetStatus().solar.present, false);
  set(d, { melpump_solar_mode: true, melpump_solar_energy_today: 2.5, melpump_solar_share_yesterday: 40 });
  d.forcedSolarUntil = 9000;
  assert.deepStrictEqual(d.getWidgetStatus().solar, {
    present: true, active: true, forcedUntil: 9000, shareYesterday: 40, energyToday: 2.5, energyYesterday: null, timeToday: null,
  });
});

test('quiet mode and holiday are remembered when the switches are hidden', async () => {
  const d = await device();
  d.api.setDeviceState = async () => {};
  d.pollSoon = () => {};
  d.capabilities.delete('melpump_quiet_switch');
  d.capabilities.delete('melpump_holiday_switch');
  assert.strictEqual(d.getWidgetStatus().control.quiet, null);
  await d.runWidgetAction('quiet_on');
  assert.strictEqual(d.getWidgetStatus().control.quiet, true);
  await d.runWidgetAction('quiet_off');
  assert.strictEqual(d.getWidgetStatus().control.quiet, false);
  d.holidayUntil = Date.now() + 1000;
  assert.strictEqual(d.getWidgetStatus().control.holiday, true);
});
