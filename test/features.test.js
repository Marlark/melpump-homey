'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  App, MelPumpApi, Driver, fakeClock, createDevice, manifest,
} = require('./helpers');
const { release } = require('../scripts/release');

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

/** Daily energy items: `days` of them in the month of `start`, 10 kWh and 30 kWh heat each. */
function monthApi(calls, daysBySpan = {}) {
  return {
    getDailyEnergy: async (id, start, end) => {
      calls.push(`${start}..${end}`);
      const all = (Date.parse(end) - Date.parse(start)) / 864e5 + 1;
      const days = daysBySpan[start] ?? all;
      const used = start.startsWith('2025') ? 8 : 10;
      return Array.from({ length: days }, () => ({ Total: used, ProducedTotal: used * 3 }));
    },
  };
}

test('last month is compared with the same month a year before', async () => {
  const device = await createDevice({ api: monthApi([]) });
  await device.updatePeriodStats('2026-03-15');
  assert.strictEqual(device.getCapabilityValue('melpump_energy_vs_last_year'), 25, '280 against 224 kWh');
  assert.strictEqual(device.getCapabilityValue('melpump_cop_vs_last_year'), 0);
});

test('a year-ago month with few days is not compared', async () => {
  const device = await createDevice({ api: monthApi([], { '2025-02-01': 10 }) });
  await device.updatePeriodStats('2026-03-15');
  assert.strictEqual(device.getCapabilityValue('melpump_energy_vs_last_year'), null);
  assert.strictEqual(device.getCapabilityValue('melpump_cop_vs_last_year'), null);
});

test('the comparison is fetched right after an update, although the figures are done for today', async () => {
  const calls = [];
  const device = await createDevice({
    api: monthApi(calls),
    store: {
      monthStatsVersion: 3,
      periodStatsDay: '2026-03-14',
      monthStats: { '2026-02': { kWh: 280, heat: 840 }, '2026-01': { kWh: 310, heat: 930 } },
    },
  });
  await device.removeCapability('melpump_energy_this_season');
  await device.updatePeriodStats('2026-03-15');
  assert.deepStrictEqual(calls, ['2025-02-01..2025-02-28', '2026-03-01..2026-03-14']);
  assert.strictEqual(device.getCapabilityValue('melpump_energy_vs_last_year'), 25);
});

test('a year-ago month MelPump refuses counts as empty, other errors fail', async () => {
  const api = monthApi([]);
  const failing = (status) => ({
    getDailyEnergy: async (id, start, end) => {
      if (start.startsWith('2025')) throw new MelPumpApi.MelPumpApiError('no', { status });
      return api.getDailyEnergy(id, start, end);
    },
  });
  const device = await createDevice({ api: failing(404) });
  await device.updatePeriodStats('2026-03-15');
  assert.strictEqual(device.getCapabilityValue('melpump_energy_last_month'), 280);
  assert.strictEqual(device.getCapabilityValue('melpump_energy_vs_last_year'), null);
  await assert.rejects((await createDevice({ api: failing(500) })).updatePeriodStats('2026-03-15'), /no/);
});

test('reading yesterday gives the stored figures, or an error before they exist', async () => {
  const clock = fakeClock('2026-03-15T10:00:00Z');
  try {
    const device = await createDevice({ store: { dayHistory: { '2026-03-14': { kWh: 20, heat: 60 } } } });
    device.deviceTimezone = 'UTC';
    const tokens = await device.readYesterdayStatistics();
    assert.deepStrictEqual(tokens, {
      date: '2026-03-14', energy: 20, heat: 60, cop: 3, compressor_starts: -1, compressor_hours: -1, outdoor: -999, cost: -999,
    });
    device.dayHistory = {};
    await assert.rejects(device.readYesterdayStatistics(), /statistics_not_ready/);
  } finally {
    clock.restore();
  }
});

test('reading the status gives a value of the right type for every token', async () => {
  const device = await createDevice();
  const tokens = await device.readStatus();
  const card = manifest.flow.actions.find((c) => c.id === 'read_status');
  assert.deepStrictEqual(Object.keys(tokens).sort(), card.tokens.map((t) => t.name).sort());
  for (const { name, type } of card.tokens) assert.strictEqual(typeof tokens[name], type, name);
});

test('fetch now waits for a poll that is already running, and runs one more', async () => {
  const device = await createDevice({ store: { apiKey: 'api_x' } });
  let release;
  let polls = 0;
  device.pollOnce = async () => {
    polls += 1;
    if (polls === 1) await new Promise((resolve) => { release = resolve; });
  };
  const first = device.poll();
  let refreshed = false;
  const refresh = device.refreshNow().then(() => { refreshed = true; });
  await Promise.resolve();
  assert.strictEqual(refreshed, false);
  release();
  await Promise.all([first, refresh]);
  assert.strictEqual(polls, 2);
  assert.strictEqual(device.accessWaiting, true);
});

test('fetch now does nothing without a token or while rate limited', async () => {
  const unpaired = await createDevice();
  const paused = await createDevice({ store: { apiKey: 'api_x' } });
  paused.pausedUntil = Date.now() + 60000;
  for (const device of [unpaired, paused]) {
    device.pollOnce = async () => assert.fail('polled');
    await device.refreshNow();
  }
});

test('fetch now from the settings page: at most twice a minute', async () => {
  let refreshes = 0;
  const app = Object.create(App.prototype);
  app.homey = { setTimeout: () => null, clearTimeout: () => {} };
  app.heatPumps = () => [{ refreshNow: async () => { refreshes += 1; } }];
  app.getOverview = () => 'overview';
  assert.strictEqual(await app.refreshNow(), 'overview');
  assert.strictEqual(await app.refreshNow(), 'overview');
  assert.strictEqual(refreshes, 1);
});

test('release: raises the version everywhere, or changes nothing', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'melpump-release-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, '.homeycompose'));
  const put = (file, text) => fs.writeFileSync(path.join(root, file), text);
  const get = (file) => fs.readFileSync(path.join(root, file), 'utf8');
  put('package.json', '{\r\n  "version": "1.4.1"\r\n}\r\n');
  put('package-lock.json', '{ "version": "1.4.1", "packages": { "": { "version": "1.4.1" }, "a": { "version": "1.4.1" } } }');
  put('.homeycompose/app.json', '{ "version": "1.4.1" }');
  put('CHANGELOG.md', '# Changelog\r\n\r\n## [Unreleased]\r\n\r\n- New\r\n\r\n## [1.4.1]\r\n');
  put('.homeychangelog.json', JSON.stringify({ '1.5.0': { en: 'x' } }));

  assert.throws(() => release(root, '1.4.0', '2026-04-01'), /not higher/);
  assert.throws(() => release(root, '1.5.0', '2026-04-01'), /in: nl, sv, de, da, no/);
  assert.match(get('package.json'), /1\.4\.1/);

  put('.homeychangelog.json', JSON.stringify({ '1.5.0': { en: 'x', nl: 'x', sv: 'x', de: 'x', da: 'x', no: 'x' } }));
  release(root, '1.5.0', '2026-04-01');
  assert.strictEqual(get('package.json'), '{\r\n  "version": "1.5.0"\r\n}\r\n');
  assert.strictEqual(get('package-lock.json'), '{ "version": "1.5.0", "packages": { "": { "version": "1.5.0" }, "a": { "version": "1.4.1" } } }');
  assert.match(get('CHANGELOG.md'), /## \[1\.5\.0\] - 2026-04-01\r\n\r\n- New/);
});
