'use strict';

// Electricity cost, "Yesterday's statistics", "COP lower than normal", lost connection
// and temporary temperature changes.

const test = require('node:test');
const assert = require('node:assert');
const { createDevice, fakeClock } = require('./helpers');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

const triggered = (device, name) => device.fired.filter((f) => f.trigger === name);

/** Runs fn with a clock starting at `start`. */
async function at(start, fn) {
  const clock = fakeClock(start);
  try {
    await fn(clock);
  } finally {
    clock.restore();
  }
}

/** One day's energy as MelPump reports it. */
function day({
  heating = 10, produced = 30, outdoor = 1.2, total = heating, estimated = false,
} = {}) {
  return [{
    Total: total, ProducedTotal: produced, Heating: heating, ProducedHeating: produced,
    OutdoorTemperature: outdoor, isEstimation: estimated,
  }];
}

const dateOf = (i) => `2026-01-${String(i).padStart(2, '0')}`;

/** A device whose writes are recorded, with a zone 1 target of 21 °C. */
async function writableDevice(store = {}) {
  const sent = [];
  const device = await createDevice({
    store,
    api: { setDeviceSettings: async (id, settings) => { sent.push(settings); } },
  });
  device.capabilities.set('target_temperature', 21);
  return { device, sent };
}

test('cost: nothing is added before a price is set', () => at('2026-03-15T10:00:00Z', async (clock) => {
  const device = await createDevice();
  await device.integratePower(1000, 3000);
  clock.advance(MINUTE);
  await device.integratePower(1000, 3000);
  assert.ok(!device.hasCapability('melpump_cost_today'));
  assert.deepStrictEqual(device.costDays, {});
}));

test('cost: each part of the day is priced, and gaps get the average price', () => at('2026-03-15T10:00:00Z', async (clock) => {
  const device = await createDevice();
  await device.setElectricityPrice(1);
  assert.strictEqual(device.getCapabilityValue('melpump_electricity_price'), 1);
  assert.strictEqual(device.getCapabilityValue('melpump_cost_today'), 0);
  assert.strictEqual(device.getCapabilityValue('melpump_cost_yesterday'), null);

  // 6 kW: 0.1 kWh a minute. 10 minutes at price 1, then 10 minutes at price 3.
  const minutes = async (count) => {
    for (let i = 0; i < count; i += 1) {
      clock.advance(MINUTE);
      await device.integratePower(6000, null);
    }
  };
  await device.integratePower(6000, null);
  await minutes(10);
  await device.setElectricityPrice(3);
  // The minute that started before the change keeps the old price.
  await minutes(11);
  assert.strictEqual(device.getCapabilityValue('melpump_cost_today'), 4.1, '1.1 kWh x 1 + 1.0 kWh x 3');

  // The history found 1 kWh more than the live readings: priced at the average.
  device.energyEstimates['2026-03-15'] += 1;
  await device.updateCost('2026-03-15');
  assert.strictEqual(device.getCapabilityValue('melpump_cost_today'), 6.05, '3.1 kWh x 4.1 / 2.1');
  assert.strictEqual(device.getCapabilityValue('melpump_cost_this_month'), 6.05);

  // Next day, with MelPump's final figure for the 15th.
  clock.set('2026-03-16T10:00:00Z');
  device.finalizeCostDay('2026-03-15', 4.2);
  delete device.energyEstimates['2026-03-15'];
  await device.updateCost('2026-03-16');
  assert.strictEqual(device.getCapabilityValue('melpump_cost_yesterday'), 8.2, '4.2 kWh x average');
  assert.strictEqual(device.getCapabilityValue('melpump_cost_today'), 0);
  assert.strictEqual(device.getCapabilityValue('melpump_cost_this_month'), 8.2);
}));

test('cost: negative prices, a new month and days before the first price', () => at('2026-03-31T10:00:00Z', async (clock) => {
  const device = await createDevice();
  await device.setElectricityPrice(-0.5);
  device.energyEstimates['2026-03-31'] = 2;
  await device.updateCost('2026-03-31');
  assert.strictEqual(device.getCapabilityValue('melpump_cost_today'), -1);

  device.finalizeCostDay('2026-03-30', 100);
  assert.strictEqual(device.costDays['2026-03-30'], undefined, 'before the first price');

  clock.set('2026-04-01T10:00:00Z');
  await device.updateCost('2026-04-01');
  assert.strictEqual(device.getCapabilityValue('melpump_cost_yesterday'), -1);
  assert.strictEqual(device.getCapabilityValue('melpump_cost_this_month'), 0, 'March is not April');

  clock.set('2026-05-03T10:00:00Z');
  await device.updateCost('2026-05-03');
  assert.deepStrictEqual(Object.keys(device.costDays).sort(), ['2026-05-03'], 'old days are dropped');
  assert.strictEqual(device.getCapabilityValue('melpump_cost_yesterday'), null);

  await assert.rejects(device.setElectricityPrice('abc'), /invalid_price/);
  await assert.rejects(device.setElectricityPrice(null), /invalid_price/);
}));

test('cost: survives a restart', () => at('2026-03-15T10:00:00Z', async () => {
  const first = await createDevice();
  await first.setElectricityPrice(2);
  const device = await createDevice({ store: first.store });
  assert.strictEqual(device.electricityPrice, 2);
  assert.strictEqual(device.priceSince, '2026-03-15');
  assert.ok(device.costDays['2026-03-15']);
}));

test('cost: a day the app was not running gets MelPump\'s energy at the latest price', () => at('2026-03-15T10:00:00Z', async (clock) => {
  const device = await createDevice({
    store: { energyCountedThrough: '2026-03-14', priceSince: '2026-03-10', electricityPrice: 2 },
    api: { getDailyEnergy: async () => day({ total: 10 }), getDayStates: async () => [] },
  });
  clock.set('2026-03-17T10:00:00Z');
  device.historyNeeded = false;
  await device.addCapability('melpump_cost_yesterday');
  await device.addCapability('melpump_cost_this_month');
  await device.pollEnergy();
  assert.strictEqual(device.getCapabilityValue('melpump_cost_yesterday'), 20);
  assert.strictEqual(device.getCapabilityValue('melpump_cost_this_month'), 40, '15th and 16th');
}));

test('yesterday\'s statistics fire once, when the figures are final', () => at('2026-03-15T01:00:00Z', async () => {
  let estimated = true;
  const device = await createDevice({
    // An earlier day was fetched before, so the heat pump isn't newly added.
    store: { energyStatsDay: '2026-03-13:v4' },
    api: { getDailyEnergy: async () => day({ total: 12.345, produced: 40, estimated }) },
  });
  device.runStats['2026-03-14'] = { starts: 9, hours: 7.25 };

  await device.updateYesterdayStats('2026-03-14', null);
  assert.strictEqual(triggered(device, 'yesterdayStatisticsTrigger').length, 0, 'still an estimate');

  estimated = false;
  await device.updateYesterdayStats('2026-03-14', null);
  device.forceYesterdayStats = true;
  await device.updateYesterdayStats('2026-03-14', null);

  const fired = triggered(device, 'yesterdayStatisticsTrigger');
  assert.strictEqual(fired.length, 1);
  assert.deepStrictEqual(fired[0].tokens, {
    date: '2026-03-14', energy: 12.35, heat: 40, cop: 3.24, compressor_starts: 9, compressor_hours: 7.3,
    outdoor: 1.2, cost: -999,
  });
}));

test('yesterday\'s statistics: unknown values and the cost', () => at('2026-03-15T01:00:00Z', async () => {
  const device = await createDevice({
    store: {
      energyStatsDay: '2026-03-13:v4', electricityPrice: 2, priceSince: '2026-03-14',
      costDays: { '2026-03-14': { kWh: 5, cost: 5, price: 2 } },
    },
    api: { getDailyEnergy: async () => day({ total: 0, produced: 0, outdoor: null }) },
  });
  await device.updateYesterdayStats('2026-03-14', null);
  const [{ tokens }] = triggered(device, 'yesterdayStatisticsTrigger');
  assert.deepStrictEqual(tokens, {
    date: '2026-03-14', energy: 0, heat: 0, cop: 0, compressor_starts: -1, compressor_hours: -1,
    outdoor: -999, cost: 0,
  });
}));

test('yesterday\'s statistics don\'t fire for the day before the heat pump was added', () => at('2026-03-15T01:00:00Z', async () => {
  let estimated = true;
  const device = await createDevice({ api: { getDailyEnergy: async () => day({ estimated }) } });
  await device.updateYesterdayStats('2026-03-14', null);
  estimated = false;
  await device.updateYesterdayStats('2026-03-14', null);
  assert.strictEqual(triggered(device, 'yesterdayStatisticsTrigger').length, 0);

  await device.updateYesterdayStats('2026-03-15', null);
  assert.strictEqual(triggered(device, 'yesterdayStatisticsTrigger').length, 1);
}));

test('COP: compared once there are enough days at the same outdoor temperature', async () => {
  const device = await createDevice();
  for (let i = 1; i <= 7; i += 1) {
    await device.checkCopAgainstNormal(dateOf(i), day({ produced: 30 }), 1);
  }
  assert.ok(!device.hasCapability('melpump_cop_vs_normal'));
  assert.strictEqual(triggered(device, 'copBelowNormalTrigger').length, 0);

  // Another temperature step has its own history.
  await device.checkCopAgainstNormal(dateOf(8), day({ produced: 10 }), 2);
  assert.strictEqual(triggered(device, 'copBelowNormalTrigger').length, 0);

  await device.checkCopAgainstNormal(dateOf(9), day({ produced: 24 }), 0);
  const [fired] = triggered(device, 'copBelowNormalTrigger');
  assert.deepStrictEqual(fired.tokens, {
    cop: 2.4, normal_cop: 3, percent: 20, outdoor: 0,
  });
  assert.deepStrictEqual(fired.state, { percent: 20 });
  assert.strictEqual(device.getCapabilityValue('melpump_cop_vs_normal'), -20);
  assert.deepStrictEqual(device.store.copNormal, { day: dateOf(9), cop: 3 });
  assert.strictEqual(device.store.copHistory['0'].length, 8, '20 % below is still learned');

  // The same day again counts only once.
  await device.checkCopAgainstNormal(dateOf(9), day({ produced: 24 }), 0);
  assert.strictEqual(triggered(device, 'copBelowNormalTrigger').length, 1);

  await device.checkCopAgainstNormal(dateOf(10), day({ produced: 15 }), 1);
  assert.strictEqual(device.store.copHistory['0'].length, 8, 'a clearly bad day is not learned');

  await device.checkCopAgainstNormal(dateOf(11), day({ produced: 33 }), 1);
  assert.strictEqual(device.getCapabilityValue('melpump_cop_vs_normal'), 10);

  // Too little heating, or no temperature: nothing to compare.
  await device.checkCopAgainstNormal(dateOf(12), day({ heating: 1, produced: 1 }), 1);
  assert.strictEqual(device.getCapabilityValue('melpump_cop_vs_normal'), null);
  await device.checkCopAgainstNormal(dateOf(13), day(), null);
  assert.strictEqual(device.getCapabilityValue('melpump_cop_vs_normal'), null);
});

test('COP: only the newest 30 days of a temperature step are kept; below zero has its own step', async () => {
  const device = await createDevice();
  for (let i = 0; i < 35; i += 1) {
    await device.checkCopAgainstNormal(`2026-02-${String(i).padStart(2, '0')}`, day(), -1.5);
  }
  assert.strictEqual(device.store.copHistory['-2'].length, 30);
});

test('lost connection: fires at the Flow\'s minutes, and "online again" for the same outages', () => at('2026-03-15T10:00:00Z', async (clock) => {
  const device = await createDevice();
  const limit = { minutes: 15 };
  const lost = () => triggered(device, 'connectionLostTrigger');
  const apply = (online) => device.applyDevice({ online, lastSeenAt: '2026-03-15T09:58:00Z' });

  await apply(false);
  assert.deepStrictEqual(lost().map((f) => f.state), [{ minutes: 2, previous: -1 }], 'unknown Flows: all fire');
  assert.strictEqual(device.offlineLimitReached(limit, lost()[0].state), false);

  device.flowArgValues.connectionLostTrigger = [limit];
  device.argsCache = {};
  for (let i = 0; i < 4; i += 1) {
    clock.advance(5 * MINUTE);
    await apply(false);
  }
  assert.deepStrictEqual(lost().slice(1).map((f) => f.state), [{ minutes: 17, previous: 12 }]);
  assert.strictEqual(device.offlineLimitReached(limit, lost()[1].state), true);

  clock.advance(5 * MINUTE);
  await device.applyDevice({ online: true });
  const [restored] = triggered(device, 'connectionRestoredTrigger');
  assert.deepStrictEqual(restored.tokens, { minutes: 27 });
  assert.deepStrictEqual(restored.state, { minutes: 22 });
  assert.strictEqual(device.store.outage, null);

  await device.applyDevice({ online: true });
  assert.strictEqual(triggered(device, 'connectionRestoredTrigger').length, 1);
}));

test('lost connection: a restart neither fires it again nor starts the time over', () => at('2026-03-15T10:00:00Z', async () => {
  const device = await createDevice({
    store: { outage: { since: Date.parse('2026-03-15T09:00:00Z'), minutes: 60 } },
  });
  await device.applyDevice({ online: false });
  assert.strictEqual(triggered(device, 'connectionLostTrigger').length, 0);
}));

test('temporary temperature: set back when the time is up, also after a restart', () => at('2026-03-15T10:00:00Z', async (clock) => {
  const { device: first, sent } = await writableDevice();
  await first.adjustTemperature('1', 2, 3);
  assert.deepStrictEqual(sent, [{ temperatureZone1: 23 }]);
  assert.strictEqual(first.getCapabilityValue('target_temperature'), 23);

  const restarted = await writableDevice(first.store);
  const { device } = restarted;
  device.capabilities.set('target_temperature', 23);
  clock.advance(2 * HOUR);
  await device.endTimedFunctions();
  assert.deepStrictEqual(restarted.sent, []);

  clock.advance(HOUR);
  await device.endTimedFunctions();
  assert.deepStrictEqual(restarted.sent, [{ temperatureZone1: 21 }]);
  assert.deepStrictEqual(device.store.temperatureAdjustments, {});
}));

test('temporary temperature: running it again counts from the original', () => at('2026-03-15T10:00:00Z', async () => {
  const { device, sent } = await writableDevice();
  await device.adjustTemperature('1', 2, 1);
  await device.adjustTemperature('1', -1, 4);
  assert.deepStrictEqual(sent, [{ temperatureZone1: 23 }, { temperatureZone1: 20 }]);
  assert.deepStrictEqual(device.temperatureAdjustments['1'], { original: 21, applied: 20, until: Date.now() + 4 * HOUR });

  const diagnostics = device.getDiagnostics();
  assert.deepStrictEqual(diagnostics.temperatures, [{
    zone: '1', temperature: 20, original: 21, until: '2026-03-15 14:00',
  }]);
}));

test('temporary temperature: changed elsewhere is left, but a running mode is waited for', () => at('2026-03-15T10:00:00Z', async (clock) => {
  const { device, sent } = await writableDevice();
  await device.adjustTemperature('1', 2, 1);
  clock.advance(HOUR);

  // Night mode lowered it: wait, then set back once MelPump has restored it.
  device.capabilities.set('melpump_night_mode', true);
  device.capabilities.set('target_temperature', 19);
  await device.endTimedFunctions();
  assert.strictEqual(sent.length, 1);
  assert.ok(device.temperatureAdjustments['1']);

  device.capabilities.set('melpump_night_mode', false);
  device.capabilities.set('target_temperature', 23);
  await device.endTimedFunctions();
  assert.deepStrictEqual(sent[1], { temperatureZone1: 21 });

  await device.adjustTemperature('1', 2, 1);
  clock.advance(HOUR);
  device.capabilities.set('target_temperature', 22);
  await device.endTimedFunctions();
  await device.endTimedFunctions();
  assert.ok(device.temperatureAdjustments['1'], 'waits for the modes to be read again');
  assert.strictEqual(device.refreshDevice, true);

  await device.applyDevice({ online: true });
  await device.endTimedFunctions();
  assert.strictEqual(sent.length, 3, 'chosen elsewhere');
  assert.deepStrictEqual(device.temperatureAdjustments, {});
}));

test('temporary temperature: a mode that has just started is noticed before giving up', () => at('2026-03-15T22:00:00Z', async (clock) => {
  const { device, sent } = await writableDevice();
  await device.adjustTemperature('1', 2, 1);
  clock.advance(HOUR);
  // The new temperature is read before the device details say night mode started.
  device.capabilities.set('target_temperature', 18);
  await device.endTimedFunctions();
  await device.applyDevice({ online: true, deviceSettings: { nightModeEnabled: true } });
  await device.endTimedFunctions();
  assert.ok(device.temperatureAdjustments['1'], 'still waiting');

  device.capabilities.set('melpump_night_mode', false);
  device.capabilities.set('target_temperature', 23);
  await device.endTimedFunctions();
  assert.deepStrictEqual(sent[1], { temperatureZone1: 21 });
}));

test('temporary temperature: waits while the heat pump is offline', () => at('2026-03-15T10:00:00Z', async (clock) => {
  const { device, sent } = await writableDevice();
  await device.adjustTemperature('1', 2, 1);
  clock.advance(HOUR);
  device.offlineReason = 'offline';
  await device.endTimedFunctions();
  assert.strictEqual(sent.length, 1);
  device.offlineReason = null;
  await device.endTimedFunctions();
  assert.deepStrictEqual(sent[1], { temperatureZone1: 21 });
}));

test('temporary temperature: a change made while the restore is being sent is kept', () => at('2026-03-15T10:00:00Z', async (clock) => {
  const { device, sent } = await writableDevice();
  await device.adjustTemperature('1', 2, 1);
  clock.advance(HOUR);

  let release;
  const slow = new Promise((resolve) => { release = resolve; });
  device.api.setDeviceSettings = async (id, settings) => {
    sent.push(settings);
    if (sent.length === 2) await slow;
  };
  const restore = device.endTimedFunctions();
  const again = device.adjustTemperature('1', 2, 1);
  await new Promise((resolve) => { setImmediate(resolve); });
  assert.strictEqual(sent.length, 2, 'the new change waits its turn');
  release();
  await Promise.all([restore, again]);

  assert.deepStrictEqual(sent.map((s) => s.temperatureZone1), [23, 21, 23]);
  assert.strictEqual(device.getCapabilityValue('target_temperature'), 23);
  assert.deepStrictEqual(device.temperatureAdjustments['1'], { original: 21, applied: 23, until: Date.now() + HOUR });
}));

test('yesterday\'s statistics: a day that was final only after another midnight is still reported', () => at('2026-03-16T01:00:00Z', async () => {
  const device = await createDevice({
    store: { energyStatsDay: '2026-03-13:v4', energyCountedThrough: '2026-03-13' },
    api: { getDailyEnergy: async (id, start) => day({ estimated: start === '2026-03-15' }), getDayStates: async () => [] },
  });
  device.historyNeeded = false;
  await device.pollEnergy();
  assert.deepStrictEqual(triggered(device, 'yesterdayStatisticsTrigger').map((f) => f.tokens.date), ['2026-03-14']);
}));

test('temporary temperature: a change from Homey cancels it', async () => {
  const { device, sent } = await writableDevice();
  await device.adjustTemperature('1', 2, 1);
  await device.listeners.target_temperature.fn({ target_temperature: 18 });
  assert.deepStrictEqual(sent[1], { temperatureZone1: 18 });
  assert.deepStrictEqual(device.temperatureAdjustments, {});

  await device.adjustTemperature('1', 1, 1);
  device.deviceSettings = { quickIndoorAwayTemperature: 16 };
  await device.applyPreset('away');
  assert.deepStrictEqual(device.temperatureAdjustments, {});
});

test('temporary temperature: zone 2', () => at('2026-03-15T10:00:00Z', async (clock) => {
  const { device, sent } = await writableDevice();
  await assert.rejects(device.adjustTemperature('2', 1, 1), /no_target_temperature/);
  await device.updateZone2(true);
  device.capabilities.set('target_temperature.zone2', 20);
  await device.adjustTemperature('2', -2, 1);
  await device.listeners['target_temperature.zone2'].fn({ 'target_temperature.zone2': 19 });
  assert.deepStrictEqual(device.temperatureAdjustments, {});
  assert.deepStrictEqual(sent, [{ temperatureZone2: 18 }, { temperatureZone2: 19 }]);

  device.capabilities.set('target_temperature.zone2', 19);
  await device.adjustTemperature('2', 1, 1);
  clock.advance(HOUR);
  await device.endTimedFunctions();
  assert.deepStrictEqual(sent[3], { temperatureZone2: 19 });
}));

test('temporary temperature: limits and invalid values', async () => {
  const { device, sent } = await writableDevice();
  for (const [degrees, hours] of [[0, 1], [6, 1], [1, 0], [1, 49], ['x', 1]]) {
    await assert.rejects(device.adjustTemperature('1', degrees, hours), /invalid_temperature_change/);
  }
  device.capabilities.set('target_temperature', 29);
  await device.adjustTemperature('1', 3, 1);
  assert.deepStrictEqual(sent, [{ temperatureZone1: 30 }]);
  await assert.rejects(device.adjustTemperature('1', 3, 1).then(() => {
    device.temperatureAdjustments = {};
    return device.adjustTemperature('1', 3, 1);
  }), /temperature_limit/);
});

test('temporary temperature: a failed restore is retried, then the user is told', () => at('2026-03-15T10:00:00Z', async (clock) => {
  const { device } = await writableDevice();
  await device.adjustTemperature('1', 2, 1);
  device.api.setDeviceSettings = async () => { throw new Error('down'); };
  clock.advance(HOUR);
  for (let i = 0; i < 4; i += 1) await device.endTimedFunctions();
  assert.ok(device.temperatureAdjustments['1'], 'keeps trying');
  await device.endTimedFunctions();
  assert.deepStrictEqual(device.temperatureAdjustments, {});
  assert.ok(device.fired.some((f) => String(f.notification).includes('device.temperature_end_failed')));
}));

test('the new triggers filter on the Flow\'s own limit', async () => {
  const device = await createDevice();
  const { driver } = device;
  const cop = driver.copBelowNormalTrigger.runListener;
  assert.strictEqual(await cop({ percent: 15 }, { percent: 15 }), true);
  assert.strictEqual(await cop({ percent: 16 }, { percent: 15 }), false);
  const restored = driver.connectionRestoredTrigger.runListener;
  assert.strictEqual(await restored({ minutes: 30 }, { minutes: 30 }), true);
  assert.strictEqual(await restored({ minutes: 31 }, { minutes: 30 }), false);
  const lost = driver.connectionLostTrigger.runListener;
  assert.strictEqual(await lost({ device, minutes: 10 }, { minutes: 12, previous: 7 }), true);
});
