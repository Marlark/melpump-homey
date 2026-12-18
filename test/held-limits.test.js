'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { createDevice, fakeClock } = require('./helpers');

const MINUTE = 60000;
const fired = (device, trigger) => device.fired.filter((f) => f.trigger === trigger);

async function flowDevice(values, settings = {}) {
  const device = await createDevice({ settings });
  device.hasCapability = () => true;
  device.getCapabilityValue = (id) => values[id] ?? null;
  return device;
}

test('flow rate low fires once, after the flow has been below the limit for the whole time', async () => {
  const clock = fakeClock('2026-10-31T10:00:00Z');
  try {
    const values = { melpump_flow_rate: 5, melpump_delta_t: 5 };
    const device = await flowDevice(values);
    device.flowArgValues.flowRateLowTrigger = [{ flow: 8, minutes: 10 }];
    for (let i = 0; i <= 12; i += 1) {
      await device.trackFlowAndDeltaT(true, false);
      clock.advance(MINUTE);
    }
    const runs = fired(device, 'flowRateLowTrigger');
    // Readings at minute 0..12: the 10 minutes are complete at minute 10 and only then.
    // Only the reading where the 10 minutes are complete is worth a trigger: no more requests to Homey.
    assert.strictEqual(runs.length, 1);
    assert.strictEqual(await device.driver.flowRateLowTrigger.runListener({ device, flow: 8, minutes: 10 }, runs[0].state), true);
    assert.deepStrictEqual(runs[0].tokens, { flow_rate: 5 });
  } finally {
    clock.restore();
  }
});

test('flow rate low: a reading above the limit, a stop or a defrost starts the time over', async () => {
  const clock = fakeClock('2026-10-31T10:00:00Z');
  try {
    const values = { melpump_flow_rate: 5, melpump_delta_t: 5 };
    const device = await flowDevice(values);
    const args = { flow: 8, minutes: 5 };
    const wins = [];
    const step = async (running, defrost, flow) => {
      values.melpump_flow_rate = flow;
      await device.trackFlowAndDeltaT(running, defrost);
      clock.advance(MINUTE);
    };
    const check = async () => {
      const last = fired(device, 'flowRateLowTrigger').pop();
      wins.push(last ? await device.driver.flowRateLowTrigger.runListener({ device, ...args }, last.state) : false);
    };
    device.fired.length = 0;
    for (let i = 0; i < 4; i += 1) await step(true, false, 5);
    await step(true, false, 12); // flow is fine: starts over
    for (let i = 0; i < 5; i += 1) await step(true, false, 5);
    await check(); // minutes 5..9: only 4 minutes below the limit since the reset
    assert.strictEqual(wins[0], false);
    await step(true, false, 5); // the 5th minute
    await check();
    assert.strictEqual(wins[1], true);

    // A stopped compressor (flow 0) never counts.
    device.fired.length = 0;
    for (let i = 0; i < 10; i += 1) await step(false, false, 0);
    assert.strictEqual(fired(device, 'flowRateLowTrigger').length, 0);
    // Neither does a defrost.
    for (let i = 0; i < 10; i += 1) await step(true, true, 0);
    assert.strictEqual(fired(device, 'flowRateLowTrigger').length, 0);
    assert.deepStrictEqual(device.flowHistory, []);
  } finally {
    clock.restore();
  }
});

test('flow rate low: a gap in the readings starts over, and no Flow using it means no trigger', async () => {
  const clock = fakeClock('2026-10-31T10:00:00Z');
  try {
    const values = { melpump_flow_rate: 5, melpump_delta_t: 5 };
    const device = await flowDevice(values);
    for (let i = 0; i < 4; i += 1) {
      await device.trackFlowAndDeltaT(true, false);
      clock.advance(MINUTE);
    }
    clock.advance(30 * MINUTE);
    await device.trackFlowAndDeltaT(true, false);
    assert.strictEqual(device.flowHistory.length, 1, 'only the newest reading after the gap');

    device.fired.length = 0;
    device.flowArgValues.flowRateLowTrigger = [{ flow: 3, minutes: 5 }];
    device.argsCache = {};
    for (let i = 0; i < 20; i += 1) {
      clock.advance(MINUTE);
      await device.trackFlowAndDeltaT(true, false);
    }
    assert.strictEqual(fired(device, 'flowRateLowTrigger').length, 0, 'no Flow wants flow below 3 l/min');
  } finally {
    clock.restore();
  }
});

test('Delta T outside range: below and above, for the Flow\'s number of minutes', async () => {
  const clock = fakeClock('2026-10-31T10:00:00Z');
  try {
    const values = { melpump_flow_rate: 12, melpump_delta_t: 1 };
    const device = await flowDevice(values);
    const run = device.driver.deltaTOutOfRangeTrigger.runListener;
    const results = { below: [], above: [] };
    for (let i = 0; i <= 6; i += 1) {
      await device.trackFlowAndDeltaT(true, false);
      const last = fired(device, 'deltaTOutOfRangeTrigger').pop();
      results.below.push(await run({ device, direction: 'below', degrees: 3, minutes: 5 }, last.state));
      results.above.push(await run({ device, direction: 'above', degrees: 3, minutes: 5 }, last.state));
      clock.advance(MINUTE);
    }
    assert.deepStrictEqual(results.below, [false, false, false, false, false, true, false]);
    assert.ok(results.above.every((x) => x === false));

    // Delta T 9 for five minutes: "above 8"
    values.melpump_delta_t = 9;
    device.deltaTHistory = [];
    const above = [];
    for (let i = 0; i <= 5; i += 1) {
      await device.trackFlowAndDeltaT(true, false);
      const last = fired(device, 'deltaTOutOfRangeTrigger').pop();
      above.push(await run({ device, direction: 'above', degrees: 8, minutes: 5 }, last.state));
      clock.advance(MINUTE);
    }
    assert.deepStrictEqual(above, [false, false, false, false, false, true]);
  } finally {
    clock.restore();
  }
});

test('"Flow rate is below" compares the current flow', async () => {
  const device = await flowDevice({ melpump_flow_rate: 6 });
  assert.strictEqual(device.isFlowRateBelow(8), true);
  assert.strictEqual(device.isFlowRateBelow(6), false);
  device.getCapabilityValue = () => null;
  assert.strictEqual(device.isFlowRateBelow(8), false, 'unknown flow is not "below"');
});

test('defrost count and defrost minutes triggers fire when a Flow\'s number is crossed', async () => {
  const clock = fakeClock('2026-10-31T10:00:00Z');
  try {
    const device = await createDevice();
    device.deviceTimezone = 'Europe/Stockholm';
    device.flowArgValues.defrostMinutesTodayTrigger = [{ minutes: 3 }];
    // 2 defrosts of 3 minutes each, with a running minute between.
    const readings = [[40, false], [40, true], [40, true], [40, true], [40, false], [40, true], [40, true], [40, true], [40, false]];
    for (const [frequency, defrost] of readings) {
      await device.trackRuns(frequency, defrost);
      clock.advance(MINUTE);
    }
    const counts = fired(device, 'defrostsTodayTrigger');
    assert.deepStrictEqual(counts.map((f) => f.tokens.count), [1, 2]);
    const countListener = device.driver.defrostsTodayTrigger.runListener;
    assert.strictEqual(await countListener({ count: 2 }, counts[1].state), true);
    assert.strictEqual(await countListener({ count: 2 }, counts[0].state), false);
    assert.strictEqual(await countListener({ count: 1 }, counts[1].state), false, 'already past 1');

    const minutes = fired(device, 'defrostMinutesTodayTrigger');
    const minuteListener = device.driver.defrostMinutesTodayTrigger.runListener;
    const crossed = [];
    for (const f of minutes) crossed.push(await minuteListener({ minutes: 3 }, f.state));
    assert.strictEqual(crossed.filter(Boolean).length, 1, 'crossing 3 minutes happens once');
  } finally {
    clock.restore();
  }
});

test('legionella: fires when the days reach the Flow\'s number, only once, never at the first check', async () => {
  const clock = fakeClock('2026-10-31T12:00:00Z');
  try {
    const device = await createDevice({ settings: { legionella_notify_days: 14 } });
    device.deviceTimezone = 'Europe/Stockholm';
    const last = new Date('2026-10-20T03:00:00Z'); // 11 days
    await device.checkLegionellaAge(last);
    assert.strictEqual(fired(device, 'legionellaOverdueTrigger').length, 0, 'first check');

    await device.checkLegionellaAge(last);
    clock.advance(2 * 86400000); // 13 days
    await device.checkLegionellaAge(last);
    clock.advance(86400000); // 14 days
    await device.checkLegionellaAge(last);
    clock.advance(2 * 3600000);
    await device.checkLegionellaAge(last); // still 14 days
    clock.advance(86400000); // 15 days
    await device.checkLegionellaAge(last);

    const events = fired(device, 'legionellaOverdueTrigger');
    const listener = device.driver.legionellaOverdueTrigger.runListener;
    const hits = [];
    for (const e of events) hits.push(await listener({ days: 14 }, e.state));
    assert.deepStrictEqual(events.map((e) => e.tokens.days), [12, 13, 14, 15].slice(1));
    assert.deepStrictEqual(hits, [false, true, false]);
    assert.strictEqual(device.fired.filter((f) => f.notification).length, 1, 'one notification at 14 days');

    // A new run starts the count again and doesn't fire.
    device.fired.length = 0;
    await device.checkLegionellaAge(new Date(clock.now - 3600000));
    assert.strictEqual(device.fired.length, 0);
  } finally {
    clock.restore();
  }
});

test('legionella: no notification when the setting is 0, and a jump over the number still counts', async () => {
  const clock = fakeClock('2026-10-31T12:00:00Z');
  try {
    const device = await createDevice({ settings: { legionella_notify_days: 0 } });
    const last = new Date('2026-10-25T03:00:00Z'); // 6 days
    await device.checkLegionellaAge(last);
    clock.advance(4 * 86400000); // 10 days: the app was offline in between
    await device.checkLegionellaAge(last);
    const event = fired(device, 'legionellaOverdueTrigger')[0];
    assert.strictEqual(await device.driver.legionellaOverdueTrigger.runListener({ days: 8 }, event.state), true);
    assert.strictEqual(device.fired.filter((f) => f.notification).length, 0);
  } finally {
    clock.restore();
  }
});

test('held limits count the reading that was current when the time began, also with request delays', async () => {
  const clock = fakeClock('2026-10-31T10:00:00Z');
  try {
    for (const intervalMs of [MINUTE, 5 * MINUTE]) {
      const values = { melpump_flow_rate: 12, melpump_delta_t: 5 };
      const device = await flowDevice(values, { poll_interval: String(intervalMs / MINUTE) });
      device.flowArgValues.flowRateLowTrigger = null;
      // One good reading, then low readings a little more than one interval apart.
      await device.trackFlowAndDeltaT(true, false);
      values.melpump_flow_rate = 5;
      clock.advance(intervalMs + 300);
      await device.trackFlowAndDeltaT(true, false);
      const first = fired(device, 'flowRateLowTrigger').pop();
      assert.strictEqual(
        await device.driver.flowRateLowTrigger.runListener({ device, flow: 8, minutes: intervalMs / MINUTE }, first.state),
        false,
        `a single low reading is not ${intervalMs / MINUTE} minutes (interval ${intervalMs / MINUTE} min)`,
      );
      clock.advance(intervalMs + 300);
      await device.trackFlowAndDeltaT(true, false);
      const second = fired(device, 'flowRateLowTrigger').pop();
      assert.strictEqual(
        await device.driver.flowRateLowTrigger.runListener({ device, flow: 8, minutes: intervalMs / MINUTE }, second.state),
        true,
      );
      clock.advance(10 * MINUTE);
    }
  } finally {
    clock.restore();
  }
});
