'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { createDevice } = require('./helpers');

const active = (device) => device.timers.filter((timer) => !timer.cleared);

test('only one poll runs at a time; calls meanwhile queue one more', async () => {
  const device = await createDevice();
  let runs = 0;
  let release;
  device.pollOnce = () => {
    runs += 1;
    return new Promise((resolve) => { release = resolve; });
  };

  const first = device.poll();
  device.poll();
  device.poll();
  assert.strictEqual(runs, 1);
  release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.strictEqual(runs, 2, 'the queued poll runs once afterwards');
  release();
  await first;
  assert.strictEqual(runs, 2);
  assert.strictEqual(device.polling, false);
  assert.strictEqual(active(device).length, 1, 'one next poll scheduled');
});

test('no poll is scheduled after the device is removed during a poll', async () => {
  const device = await createDevice();
  let release;
  let runs = 0;
  device.pollOnce = () => {
    runs += 1;
    return new Promise((resolve) => { release = resolve; });
  };

  device.startPolling();
  const start = active(device).pop().fn();
  device.poll();
  await device.onDeleted();
  release();
  await start;
  assert.strictEqual(runs, 1, 'the queued poll is dropped');
  assert.strictEqual(active(device).length, 0);
  await device.startPolling();
  await device.poll();
  assert.strictEqual(runs, 1, 'stays stopped');
});

test('the next poll waits longer after failures, and for a rate limit pause', async () => {
  const device = await createDevice();
  device.pollStartedAt = Date.now();
  const minutes = [0, 1, 2, 3, 4, 9].map((failed) => {
    device.failedPolls = failed;
    return Math.round(device.pollDelay() / 60000);
  });
  assert.deepStrictEqual(minutes, [1, 1, 2, 5, 10, 10]);

  device.pausedUntil = Date.now() + 7 * 60000;
  assert.strictEqual(Math.round(device.pollDelay() / 60000), 7);
});

test('a change from Homey brings the next poll forward to 20 seconds', async () => {
  const device = await createDevice();
  device.failedPolls = 0;
  device.pollOnce = async () => {};
  await device.poll();
  assert.ok(active(device)[0].delay > 50000);

  device.pollSoon();
  assert.strictEqual(active(device).length, 1);
  assert.strictEqual(active(device)[0].delay, 20000);

  // Asked for during a poll: the poll after it comes in 20 seconds, then back to normal.
  device.pollOnce = async () => device.pollSoon();
  await device.poll();
  assert.strictEqual(active(device)[0].delay, 20000);
  device.pollOnce = async () => {};
  await device.poll();
  assert.ok(active(device)[0].delay > 50000);
});

test('a successful write moves the next poll forward', async () => {
  const device = await createDevice();
  device.store.writeAccess = true;
  device.pollSoon = () => { device.soon = true; };
  await device.write(async () => ({ success: true }));
  assert.strictEqual(device.soon, true);
});

test('a write without write access is refused', async () => {
  const device = await createDevice();
  device.store.writeAccess = false;
  await assert.rejects(device.write(async () => {}), /device\.no_write_access/);
});

test('the same error is logged once, then every 10th time', async () => {
  const device = await createDevice();
  device.logs.length = 0;
  device.failedPolls = 1;
  for (let i = 0; i < 25; i += 1) device.logPollError('down');
  device.logPollError('other');
  const errors = device.logs.filter((line) => line.startsWith('ERROR'));
  assert.strictEqual(errors.length, 4);
  assert.match(errors[1], /same error 10 times/);
});

test('3 failed polls make the device unavailable; an auth error does at once', async () => {
  const device = await createDevice();
  await device.setAvailable();
  device.unavailableMessage = null;
  const fail = (message, extra = {}) => device.handlePollError(Object.assign(new Error(message), extra));

  await fail('timeout');
  await fail('timeout');
  assert.strictEqual(device.getAvailable(), true);
  await fail('timeout');
  assert.strictEqual(device.getAvailable(), false);

  const other = await createDevice();
  await other.setAvailable();
  other.unavailableMessage = null;
  await other.handlePollError(Object.assign(new Error('401'), { isAuthError: true, status: 401 }));
  assert.strictEqual(other.getAvailable(), false);
  assert.strictEqual(other.unavailableMessage, 'device.auth_failed');
});

test('a rate limit pauses polling for 10 minutes without counting as a failure', async () => {
  const device = await createDevice();
  await device.handlePollError(Object.assign(new Error('429'), { isRateLimited: true }));
  assert.strictEqual(device.failedPolls, 0);
  assert.ok(Math.abs(device.pausedUntil - Date.now() - 10 * 60000) < 1000);
});

test('the request budget stops reads above 90 requests an hour', async () => {
  const device = await createDevice();
  const now = Date.now();
  device.requestTimes = Array(89).fill(now);
  assert.strictEqual(device.hasBudget(), true);
  assert.strictEqual(device.hasBudget(2), false);
  device.requestTimes = Array(95).fill(now - 61 * 60000);
  assert.strictEqual(device.hasBudget(), true, 'requests older than an hour are forgotten');
  assert.strictEqual(device.requestTimes.length, 0);
});

test('an energy check without request budget is tried again at the next poll', async () => {
  const device = await createDevice();
  device.store.apiKey = 'api_x';
  device.api = { getDevice: async () => null, getDeviceAccess: async () => null, getDeviceStatus: async () => null };
  let budget = false;
  let energyChecks = 0;
  device.hasBudget = (count = 1) => budget || count === 1;
  device.pollAlarms = async () => {};
  device.pollEnergy = async () => { energyChecks += 1; };
  device.updateDiagnostics = async () => {};
  device.pollCount = 0;

  await device.pollOnce();
  assert.strictEqual(energyChecks, 0, 'no budget for the energy check at poll 0');
  assert.strictEqual(device.energyWaiting, true);
  await device.pollOnce();
  assert.strictEqual(energyChecks, 0, 'still no budget');

  budget = true;
  await device.pollOnce();
  assert.strictEqual(energyChecks, 1, 'runs at the first poll with budget, not an hour later');
  assert.strictEqual(device.energyWaiting, false);
  await device.pollOnce();
  assert.strictEqual(energyChecks, 1, 'and then waits for its regular time again');
});

test('the poll interval setting scales the schedule and never polls faster than chosen', async () => {
  const normal = await createDevice();
  assert.strictEqual(normal.pollIntervalMs(), 60000);
  assert.strictEqual(normal.isDue(5, 5), true);
  assert.strictEqual(normal.isDue(4, 5), false);
  assert.strictEqual(normal.maxGapMs(), 5 * 60000);

  const slow = await createDevice({ settings: { poll_interval: '5' } });
  assert.strictEqual(slow.pollIntervalMs(), 5 * 60000);
  assert.strictEqual(slow.isDue(1, 5), true, 'every poll is 5 minutes apart');
  assert.strictEqual(slow.isDue(3, 15), true);
  assert.strictEqual(slow.isDue(4, 15), false);
  assert.strictEqual(slow.isDue(12, 60), true);
  assert.strictEqual(slow.isDue(11, 60), false);
  assert.strictEqual(slow.maxGapMs(), 12.5 * 60000, 'a gap between two readings is not a break');

  slow.pollStartedAt = Date.now();
  slow.failedPolls = 0;
  assert.ok(Math.abs(slow.pollDelay() - 5 * 60000) < 1000);
  slow.failedPolls = 1;
  assert.ok(slow.pollDelay() >= 4 * 60000, 'a quick retry is not quicker than the interval');

  const bad = await createDevice({ settings: { poll_interval: 'abc' } });
  assert.strictEqual(bad.pollIntervalMs(), 60000, 'an unknown value means every minute');
});

test('changing the poll interval moves the next poll', async () => {
  const device = await createDevice();
  device.pollStartedAt = Date.now() - 30000;
  device.startPolling();
  const before = active(device).length;
  await device.onSettings({ newSettings: { poll_interval: '2' }, changedKeys: ['poll_interval'] });
  assert.strictEqual(active(device).length, before, 'one next poll scheduled, not two');
});

test('changing the poll interval uses the new value, and leaves a device without a token alone', async () => {
  const device = await createDevice();
  device.pollStartedAt = Date.now();
  device.startPolling();
  await device.onSettings({ newSettings: { poll_interval: '5' }, changedKeys: ['poll_interval'] });
  const [timer] = active(device);
  assert.ok(Math.abs(timer.delay - 5 * 60000) < 2000, `next poll in 5 minutes, got ${timer.delay}`);

  const noToken = await createDevice();
  const before = noToken.timers.length;
  await noToken.onSettings({ newSettings: { poll_interval: '2' }, changedKeys: ['poll_interval'] });
  assert.strictEqual(noToken.timers.length, before, 'no poll is started for a device that does not poll');
});

test('the late alarm window is longer than the poll interval, and a check that waits does not flood the log', async () => {
  const slow = await createDevice({ settings: { poll_interval: '5' } });
  slow.deviceTimezone = 'UTC';
  const RealDate = Date;
  const clock = (...parts) => {
    const at = RealDate.UTC(...parts);
    global.Date = class extends RealDate { constructor(...args) { super(...(args.length ? args : [at])); } static now() { return at; } };
  };
  try {
    clock(2026, 11, 9, 23, 55, 0);
    assert.strictEqual(slow.isLastMinutesOfDay(), true, 'a 5-minute poll always has one poll in the window');
    clock(2026, 11, 9, 23, 50, 0);
    assert.strictEqual(slow.isLastMinutesOfDay(), false);
    const normal = await createDevice();
    normal.deviceTimezone = 'UTC';
    clock(2026, 11, 9, 23, 56, 0);
    assert.strictEqual(normal.isLastMinutesOfDay(), false, 'every minute: still the last 3 minutes');
    clock(2026, 11, 9, 23, 57, 0);
    assert.strictEqual(normal.isLastMinutesOfDay(), true);
  } finally {
    global.Date = RealDate;
  }

  const device = await createDevice();
  device.requestTimes = Array(80).fill(Date.now());
  const logsBefore = device.logs ? device.logs.length : 0;
  for (let i = 0; i < 5; i += 1) {
    device.hasBudget();
    device.hasBudget(12);
  }
  assert.strictEqual(device.hasBudget(12), false);
  assert.strictEqual(device.overBudget, false, 'a failing larger check does not change the read state');
  assert.strictEqual(device.logs ? device.logs.length : 0, logsBefore);
});
