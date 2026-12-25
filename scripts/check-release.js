'use strict';

/*
 * Run before publishing from GitHub: the pushed tag must be "v" plus the version in every file
 * that has one, and the version must have an App Store text. Usage: node scripts/check-release.js v1.6.0
 */

const fs = require('node:fs');
const path = require('node:path');

/**
 * @param {string} tag
 * @param {string} root the app's folder
 * @returns {string[]} what is wrong; empty when the tag can be published
 */
function releaseProblems(tag, root) {
  const read = (file) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
  const version = read('package.json').version;
  const problems = [];
  if (tag !== `v${version}`) problems.push(`The tag is ${tag}, but package.json has version ${version} (expected tag v${version}).`);
  for (const file of ['.homeycompose/app.json', 'app.json']) {
    const other = read(file).version;
    if (other !== version) problems.push(`${file} has version ${other}, package.json has ${version}.`);
  }
  const changelog = read('.homeychangelog.json')[version];
  if (!changelog || !changelog.en) problems.push(`.homeychangelog.json has no English text for ${version}.`);
  return problems;
}

if (require.main === module) {
  const problems = releaseProblems(process.argv[2], path.join(__dirname, '..'));
  for (const problem of problems) process.stderr.write(`${problem}\n`);
  process.exitCode = problems.length ? 1 : 0;
}

module.exports = { releaseProblems };
