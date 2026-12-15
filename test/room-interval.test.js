'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { createDevice } = require('./helpers');

test('room temperature deviation keeps enough history for a 5-minute poll interval', async () => {
  const device = await createDevice({ settings: { poll_interval: '5' } });
  device.setCapabilityValue = async () => {};
  const values = { measure_temperature: 19, target_temperature: 21 };
  device.hasCapability = () => true;
  device.getCapabilityValue = (id) => values[id] ?? null;
  device.anyFlowMatches = async () => false;
  const realNow = Date.now;
  const start = realNow();
  try {
    // 200 minutes of readings 5 minutes apart (+ a little jitter): the oldest one needed to
    // see that the deviation already lasted 180 minutes before the previous reading is ~185 min old, so the history must reach past the old 190-minute limit.
    for (let i = 0; i <= 48; i += 1) {
      Date.now = () => start + i * 5 * 60000 + (i % 3) * 400;
      await device.trackRoomTemperatures();
    }
    const history = device.roomHistory[1];
    const span = history[history.length - 1][0] - history[0][0];
    assert.ok(span >= 200 * 60000, `history spans ${Math.round(span / 60000)} min`);
  } finally {
    Date.now = realNow;
  }
});
