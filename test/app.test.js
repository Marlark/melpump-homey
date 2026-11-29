'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { App, Device, Driver, createDevice } = require('./helpers');

test('API clients are shared per token and dropped when no device uses them', () => {
  const app = Object.create(App.prototype);
  app.clients = new Map();
  app.debugMode = false;
  app.log = () => {};
  const devices = [{ getStoreValue: () => 'api_a' }, { getStoreValue: () => 'api_a' }];
  app.homey = { drivers: { getDriver: () => ({ getDevices: () => devices }) } };

  const client = app.getClient('api_a');
  assert.strictEqual(app.getClient('api_a'), client);
  assert.notStrictEqual(app.getClient('api_b'), client);

  app.removeClient('api_a', devices[0]);
  assert.ok(app.clients.has('api_a'), 'still used by the other device');
  app.removeClient('api_a');
  devices.length = 0;
  app.removeClient('api_a');
  assert.ok(!app.clients.has('api_a'));
});

test('every request through device.api is counted, with one proxy per client', () => {
  const device = Object.create(Device.prototype);
  let client = { getDevice: async () => 'old', _request: () => {} };
  device.homey = { app: { getClient: () => client } };
  device.getStoreValue = () => 'api_x';
  device.requestTimes = [];

  const proxy = device.api;
  assert.strictEqual(device.api, proxy);
  assert.strictEqual(device.api.getDevice, proxy.getDevice, 'method wrappers are reused');
  return proxy.getDevice().then(async (result) => {
    assert.strictEqual(result, 'old');
    assert.strictEqual(device.requestTimes.length, 1);
    assert.strictEqual(typeof device.api._request, 'function', 'internal methods are not counted');

    // After a repair the token (and client) changes.
    client = { getDevice: async () => 'new' };
    assert.notStrictEqual(device.api, proxy);
    assert.strictEqual(await device.api.getDevice(), 'new');
    assert.strictEqual(device.requestTimes.length, 2);
  });
});

test('debug mode logs changed values; normal mode logs nothing extra', async () => {
  for (const debugMode of [false, true]) {
    const device = await createDevice();
    device.homey.app.debugMode = debugMode;
    device.capabilities.set('measure_power', 100);
    device.logs.length = 0;
    await device.updateCapabilities({ measure_power: 250, measure_temperature: null });
    assert.strictEqual(device.getCapabilityValue('measure_power'), 250);
    assert.deepStrictEqual(device.logs, debugMode ? ['[debug] Changed: measure_power 100 -> 250'] : []);
  }
});

test('debug mode logs every trigger with its tokens', async () => {
  const driver = Object.create(Driver.prototype);
  const lines = [];
  driver.log = (...args) => lines.push(args.join(' '));
  let fired = null;
  driver.copChangedTrigger = { id: 'cop_changed', trigger: async (device, tokens) => { fired = tokens; } };
  driver.logTriggers();

  await driver.copChangedTrigger.trigger({ getName: () => 'Pump' }, { cop: 3.2 });
  assert.deepStrictEqual(fired, { cop: 3.2 }, 'the trigger still fires');
  assert.match(lines[0], /Pump: trigger cop_changed \{"cop":3\.2\}/);
});

test('repair gives the new token to the other heat pumps using the old one', async () => {
  const driver = Object.create(Driver.prototype);
  const make = (id, apiKey) => ({
    id,
    apiKey,
    getData: () => ({ id }),
    getStoreValue: function get() { return this.apiKey; },
    updateApiKey: async function update(key, writeAccess) { this.apiKey = key; this.writeAccess = writeAccess; },
  });
  const repaired = make('1', 'api_old');
  const sameToken = make('2', 'api_old');
  const noAccess = make('3', 'api_old');
  const otherToken = make('4', 'api_other');
  driver.getDevices = () => [repaired, sameToken, noAccess, otherToken];
  driver.error = (err) => { throw err; };
  driver.fetchDevicesWithKey = async () => [
    { id: '1', writeAccess: true }, { id: '2', writeAccess: false }, { id: '4', writeAccess: true },
  ];

  let login;
  await driver.onRepair({ setHandler: (name, fn) => { login = fn; } }, repaired);
  assert.strictEqual(await login({ apiKey: 'api_new' }), true);

  assert.strictEqual(repaired.apiKey, 'api_new');
  assert.strictEqual(sameToken.apiKey, 'api_new');
  assert.strictEqual(sameToken.writeAccess, false, 'its own access');
  assert.strictEqual(noAccess.apiKey, 'api_old', 'the new token can\'t reach it');
  assert.strictEqual(otherToken.apiKey, 'api_other');
});

test('changes sent to MelPump are recorded with their content and outcome; reads are not', async () => {
  const device = await createDevice();
  const client = {
    getDevice: async () => ({}),
    setDeviceSettings: async () => ({ success: true }),
    clearSolarMode: async () => { throw new Error('melpump.com did not accept the change'); },
  };
  device.homey.app.getClient = () => client;
  // The test device has a plain mock as `api`; this is the real getter, with its proxy.
  const { get } = Object.getOwnPropertyDescriptor(Device.prototype, 'api');
  const api = () => get.call(device);

  await api().getDevice('42');
  assert.deepStrictEqual(await api().setDeviceSettings('42', { operationModeZone1: 10 }), { success: true });
  await assert.rejects(api().clearSolarMode('42'), /did not accept/);

  assert.deepStrictEqual(device.changeHistory.map((entry) => entry.message), [
    'Sent setDeviceSettings {"operationModeZone1":10}: accepted',
    'Sent clearSolarMode: failed (melpump.com did not accept the change)',
  ]);
  assert.strictEqual(device.requestTimes.length, 3);
  assert.deepStrictEqual(device.store.changeHistory, device.changeHistory);
  assert.strictEqual(device.getDiagnostics().changes[0].message, device.changeHistory[1].message, 'newest first');
});

test('a new zone mode from MelPump is recorded, and only the latest 100 changes are kept', async () => {
  const device = await createDevice();
  await device.applyState({ OperationModeZone1: 10 });
  assert.deepStrictEqual(device.changeHistory, [], 'the first value is not a change');
  await device.applyState({ OperationModeZone1: 1 });
  await device.applyState({ OperationModeZone1: 1 });
  assert.deepStrictEqual(device.changeHistory.map((entry) => entry.message), [
    'MelPump reports zone 1 mode: online_curve -> constant_flow',
  ]);

  for (let i = 0; i < 120; i += 1) await device.recordChange(`change ${i}`);
  assert.strictEqual(device.changeHistory.length, 100);
  assert.strictEqual(device.changeHistory[99].message, 'change 119');
});

test('the change history is in the order things happened, also when an answer is slow', async () => {
  const device = await createDevice();
  await device.recordChange('zone mode seen while waiting', 2000);
  await device.recordChange('sent before that', 1000);
  assert.deepStrictEqual(device.changeHistory.map((entry) => entry.message), [
    'sent before that', 'zone mode seen while waiting',
  ]);
});
