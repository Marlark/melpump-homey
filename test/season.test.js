'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { MelPumpApi, createDevice } = require('./helpers');

const DAY = 864e5;

// One item per day. Days from September 2026 use 8 kWh and give 32 (COP 4), earlier ones
// 10 kWh and 30 (COP 3).
function dailyApi(calls, { known = '2000-01-01', outdoor = 7 } = {}) {
  return {
    getDailyEnergy: async (id, start, end) => {
      calls.push(`${start}..${end}`);
      if (end < known) throw new MelPumpApi.MelPumpApiError('unknown', { status: 404 });
      const items = [];
      for (let time = Date.parse(start); time <= Date.parse(end); time += DAY) {
        const day = new Date(time).toISOString().slice(0, 10);
        if (day < known) continue;
        const now = day >= '2026-09-01';
        items.push({
          Total: now ? 8 : 10, ProducedTotal: now ? 32 : 30, Heating: 6, OutdoorTemperature: outdoor,
        });
      }
      return items;
    },
  };
}

// The months are fetched a few per check, as at the hourly energy checks.
async function fill(device, today) {
  for (let i = 0; i < 10; i += 1) await device.updatePeriodStats(today);
}

const value = (device, id) => device.getCapabilityValue(`melpump_${id}`);

test('this and last heating season, and the change for the same months', async () => {
  const calls = [];
  const device = await createDevice({ api: dailyApi(calls) });
  await device.updatePeriodStats('2026-12-11');
  assert.strictEqual(value(device, 'energy_this_season'), null, 'not all months yet');
  assert.strictEqual(value(device, 'energy_last_month'), 240, 'the month figures do not wait');

  await fill(device, '2026-12-11');
  // September to November (91 days) and December 1-10, 8 kWh a day.
  assert.strictEqual(value(device, 'energy_this_season'), 808);
  assert.strictEqual(value(device, 'cop_this_season'), 4);
  // September 2025 to May 2026, 273 days of 10 kWh.
  assert.strictEqual(value(device, 'energy_last_season'), 2730);
  assert.strictEqual(value(device, 'cop_last_season'), 3);
  assert.strictEqual(value(device, 'energy_vs_last_season'), -20);
  assert.strictEqual(value(device, 'cop_vs_last_season'), 33);

  calls.length = 0;
  await device.updatePeriodStats('2026-12-11');
  assert.deepStrictEqual(calls, [], 'done for today');
});

test('after the new year the season goes on', async () => {
  const device = await createDevice({ api: dailyApi([]) });
  await fill(device, '2027-01-11');
  assert.strictEqual(value(device, 'energy_this_season'), (122 + 10) * 8);
  assert.strictEqual(value(device, 'energy_last_season'), 2730);
});

test('in September there is nothing to compare yet', async () => {
  const device = await createDevice({ api: dailyApi([]) });
  await fill(device, '2026-09-11');
  assert.strictEqual(value(device, 'energy_this_season'), 80);
  assert.strictEqual(value(device, 'energy_last_season'), 2730);
  assert.strictEqual(value(device, 'energy_vs_last_season'), null);
  assert.strictEqual(value(device, 'cop_vs_last_season'), null);
});

test('in summer the season that just ended is shown, without the summer months', async () => {
  const device = await createDevice({ api: dailyApi([]) });
  await fill(device, '2027-07-11');
  assert.strictEqual(value(device, 'energy_this_season'), 273 * 8);
  assert.strictEqual(value(device, 'energy_last_season'), 2730);
  assert.strictEqual(value(device, 'energy_vs_last_season'), -20);
});

test('a heat pump added during last season has no total for it', async () => {
  const device = await createDevice({ api: dailyApi([], { known: '2026-01-01' }) });
  await fill(device, '2026-12-11');
  assert.strictEqual(value(device, 'energy_this_season'), 808);
  assert.strictEqual(value(device, 'energy_last_season'), null);
  assert.strictEqual(value(device, 'cop_last_season'), null);
  assert.strictEqual(value(device, 'energy_vs_last_season'), null, 'September to November are missing');
});

test('without the season values no earlier season is fetched', async () => {
  const calls = [];
  const device = await createDevice({ api: dailyApi(calls), settings: { month_report: true } });
  await device.removeCapability('melpump_energy_this_season');
  await fill(device, '2026-12-11');
  assert.ok(!calls.some((c) => c.startsWith('2024') || c.startsWith('2025-09')));
});

test('energy signature: heating per degree day over 7 days, once a day', async () => {
  const calls = [];
  const device = await createDevice({ api: dailyApi(calls) });
  await device.updateEnergySignature('2026-12-10');
  assert.deepStrictEqual(calls, ['2026-12-04..2026-12-10']);
  // 6 kWh a day at 10 degrees below 17.
  assert.strictEqual(value(device, 'energy_signature'), 0.6);
  await device.updateEnergySignature('2026-12-10');
  assert.strictEqual(calls.length, 1);
});

test('energy signature: no figure when it is too warm, and no new request for that day', async () => {
  const calls = [];
  const device = await createDevice({ api: dailyApi(calls, { outdoor: 16 }) });
  await device.updateEnergySignature('2026-12-10');
  await device.updateEnergySignature('2026-12-10');
  assert.strictEqual(value(device, 'energy_signature'), null);
  assert.strictEqual(calls.length, 1);
});

test('energy signature: fetched again while yesterday is not final', async () => {
  const calls = [];
  const device = await createDevice({ api: dailyApi(calls) });
  await device.updateEnergySignature('2026-12-10', false);
  await device.updateEnergySignature('2026-12-10', true);
  assert.strictEqual(calls.length, 2);
});
