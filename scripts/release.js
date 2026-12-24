'use strict';

/*
 * npm run release 1.5.0
 *
 * Raises the version in .homeycompose/app.json, package.json and package-lock.json and gives
 * CHANGELOG.md's "Unreleased" part that version. .homeychangelog.json must already have the
 * App Store text for it in all languages. Everything is checked before anything is written.
 * The root app.json is generated: run "homey app validate" afterwards. No git, install or publish.
 */

const fs = require('node:fs');
const path = require('node:path');

const LANGUAGES = ['en', 'nl', 'sv', 'de', 'da', 'no'];

/** Whether version a is higher than version b (both "x.y.z"). */
function isHigher(a, b) {
  const [x, y] = [a, b].map((version) => version.split('.').map(Number));
  const i = x.findIndex((part, at) => part !== y[at]);
  return i !== -1 && x[i] > y[i];
}

/**
 * @param {string} root the app's folder
 * @param {string} version
 * @param {string} date YYYY-MM-DD, for the changelog
 */
function release(root, version, date) {
  if (!/^\d+\.\d+\.\d+$/.test(version || '')) throw new Error('Give a version such as 1.5.0');
  const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
  const current = JSON.parse(read('package.json')).version;
  if (!isHigher(version, current)) throw new Error(`${version} is not higher than ${current}`);

  const texts = JSON.parse(read('.homeychangelog.json'))[version] || {};
  const missing = LANGUAGES.filter((language) => !texts[language]);
  if (missing.length) throw new Error(`.homeychangelog.json needs a text for ${version} in: ${missing.join(', ')}`);

  const changelog = read('CHANGELOG.md');
  const heading = /^## \[Unreleased\][^\r\n]*/m.exec(changelog);
  const unreleased = heading && changelog.slice(heading.index + heading[0].length).split(/^## /m)[0];
  if (!unreleased || !/^- /m.test(unreleased)) throw new Error('CHANGELOG.md has nothing under [Unreleased]');

  // Edited as text, so formatting and line endings stay as they are.
  const bump = (file, count) => {
    let left = count;
    const text = read(file).replace(/("version":\s*")([^"]*)(")/g, (match, start, old, end) => {
      if (old !== current || !left) return match;
      left -= 1;
      return `${start}${version}${end}`;
    });
    if (left) throw new Error(`${file}: expected ${count} times version ${current}`);
    return [file, text];
  };
  const files = [
    bump('.homeycompose/app.json', 1),
    bump('package.json', 1),
    bump('package-lock.json', 2),
    ['CHANGELOG.md', changelog.replace(heading[0], () => `## [${version}] - ${date}`)],
  ];
  for (const [file, text] of files) fs.writeFileSync(path.join(root, file), text);
  return files.map(([file]) => file);
}

if (require.main === module) {
  try {
    const files = release(path.join(__dirname, '..'), process.argv[2], new Date().toISOString().slice(0, 10));
    process.stdout.write(`Updated ${files.join(', ')}.\nNext: npx homey app validate --level publish && npm test\n`);
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = { release };
