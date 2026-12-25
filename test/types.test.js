'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const { deviceTypes, TARGET } = require('../scripts/device-types');

test('drivers/heatpump/types.d.ts matches the code (run "npm run types" if this fails)', () => {
  assert.strictEqual(fs.readFileSync(TARGET, 'utf8').replace(/\r\n/g, '\n'), deviceTypes());
});
