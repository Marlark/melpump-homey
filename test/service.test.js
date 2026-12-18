'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { createDevice, fakeClock } = require('./helpers');
const { addMonths, isValidDate } = require('../drivers/heatpump/lib/helpers');

const fired = (device, trigger) => device.fired.filter((f) => f.trigger === trigger);

test('date helpers: valid dates and month arithmetic that clamps to the end of the month', () => {
  assert.strictEqual(isValidDate('2026-12-18'), true);
  assert.strictEqual(isValidDate('2026-02-30'), false);
  assert.strictEqual(isValidDate('18/12/2026'), false);
  assert.strictEqual(isValidDate(''), false);
  assert.strictEqual(addMonths('2026-01-31', 1), '2026-02-28');
  assert.strictEqual(addMonths('2026-11-15', 3), '2027-02-15');
  assert.strictEqual(addMonths('2024-02-29', 12), '2025-02-28');
});

test('service reminder: once per due date, with a notification, and again after "Service done"', async () => {
  const clock = fakeClock('2026-12-18T09:00:00Z');
  try {
    const device = await createDevice({
      settings: { last_service: '2026-06-18', service_interval_months: 6, last_filter_cleaning: '', filter_interval_months: 0 },
    });
    device.deviceTimezone = 'Europe/Stockholm';
    assert.strictEqual(device.serviceDueDate('service'), '2026-12-18');
    assert.strictEqual(device.serviceDueDate('filter'), null);

    await device.checkService();
    await device.checkService(); // same day: nothing more
    assert.deepStrictEqual(fired(device, 'serviceDueTrigger').map((f) => f.tokens), [{ kind: 'service', due_date: '2026-12-18' }]);
    assert.strictEqual(device.fired.filter((f) => f.notification).length, 1);

    // The next day, and after a restart: not again.
    clock.advance(86400000);
    device.serviceCheckedDay = null;
    await device.checkService();
    assert.strictEqual(fired(device, 'serviceDueTrigger').length, 1);

    // The Flow action sets today as the new date; the next service is due in 6 months.
    await device.markServiceDone('service');
    assert.strictEqual(device.getSetting('last_service'), '2026-12-19');
    assert.strictEqual(device.serviceDueDate('service'), '2027-06-19');
    await device.checkService();
    assert.strictEqual(fired(device, 'serviceDueTrigger').length, 1);
    clock.set('2027-06-19T09:00:00Z');
    device.serviceCheckedDay = null;
    await device.checkService();
    assert.strictEqual(fired(device, 'serviceDueTrigger').length, 2);
  } finally {
    clock.restore();
  }
});

test('service reminder: not due yet, switched off notification, and the trigger\'s kind filter', async () => {
  const clock = fakeClock('2026-12-18T09:00:00Z');
  try {
    const device = await createDevice({
      settings: {
        last_service: '2026-12-01', service_interval_months: 12,
        last_filter_cleaning: '2026-01-01', filter_interval_months: 6, service_notifications: false,
      },
    });
    device.deviceTimezone = 'Europe/Stockholm';
    await device.checkService();
    const events = fired(device, 'serviceDueTrigger');
    assert.deepStrictEqual(events.map((f) => f.tokens.kind), ['filter']);
    assert.strictEqual(device.fired.filter((f) => f.notification).length, 0);

    const listener = device.driver.serviceDueTrigger.runListener;
    assert.strictEqual(await listener({ kind: 'any' }, events[0].state), true);
    assert.strictEqual(await listener({ kind: 'filter' }, events[0].state), true);
    assert.strictEqual(await listener({ kind: 'service' }, events[0].state), false);
  } finally {
    clock.restore();
  }
});

test('service settings: a text that is not a date is refused', async () => {
  const device = await createDevice();
  assert.throws(() => device.validateServiceSettings({ last_service: 'tomorrow' }, ['last_service']), /invalid_service_date/);
  assert.doesNotThrow(() => device.validateServiceSettings({ last_service: '2026-12-18' }, ['last_service']));
  assert.doesNotThrow(() => device.validateServiceSettings({ last_service: '' }, ['last_service']));
  assert.doesNotThrow(() => device.validateServiceSettings({ last_service: 'bad' }, ['service_interval_months']), 'only changed keys');
  await assert.rejects(device.markServiceDone('nonsense'));
});

test('heater minutes yesterday are shown from the day before', async () => {
  const clock = fakeClock('2026-10-31T10:00:00Z');
  try {
    const device = await createDevice();
    device.deviceTimezone = 'Europe/Stockholm';
    device.runStats = { '2026-10-30': { hours: 2, starts: 1, defrosts: 0, defrostMinutes: 0, immersionMinutes: 41.6, boosterMinutes: 7 } };
    await device.updateRunCapabilities('2026-10-31');
    assert.strictEqual(device.getCapabilityValue('melpump_immersion_minutes_yesterday'), 42);
    assert.strictEqual(device.getCapabilityValue('melpump_booster_minutes_yesterday'), 7);
  } finally {
    clock.restore();
  }
});
