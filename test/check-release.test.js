'use strict';

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { releaseProblems } = require('../scripts/check-release');
const { version } = require('../package.json');

const root = path.join(__dirname, '..');

test('the current version can be published with its own tag', () => {
  assert.deepStrictEqual(releaseProblems(`v${version}`, root), []);
});

test('another tag is refused', () => {
  assert.match(releaseProblems('v0.0.1', root)[0], /expected tag v/);
});
