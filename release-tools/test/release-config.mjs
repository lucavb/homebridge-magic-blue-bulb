import assert from 'node:assert/strict';
import console from 'node:console';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const cwd = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const config = JSON.parse(await readFile(path.join(cwd, '.releaserc.json'), 'utf8'));
const [analyzer, notes] = config.plugins;
const resolve = createRequire(path.join(cwd, 'package.json')).resolve;
const load = (plugin) => import(pathToFileURL(resolve(plugin[0])).href);
const { analyzeCommits } = await load(analyzer);
const { generateNotes } = await load(notes);
const logger = { log: (...args) => console.log(...args) };
const context = {
    cwd,
    logger,
    env: process.env,
    options: { repositoryUrl: 'https://github.com/lucavb/homebridge-magic-blue-bulb.git' },
};
const commit = (message, hash) => ({ message, hash, committerDate: '2026-01-01T00:00:00.000Z' });
const dependencyCommit = commit('chore(deps): update a dependency', '1111111111111111111111111111111111111111');
const featureCommit = commit('feat: support an extra light', '2222222222222222222222222222222222222222');
const docsCommit = commit('docs: describe the light', '3333333333333333333333333333333333333333');

assert.equal(await analyzeCommits(analyzer[1], { ...context, commits: [dependencyCommit] }), null);
assert.equal(await analyzeCommits(analyzer[1], { ...context, commits: [featureCommit] }), 'minor');
const generated = await generateNotes(notes[1], {
    ...context,
    commits: [featureCommit, docsCommit],
    lastRelease: { version: '2.0.1', gitTag: 'v2.0.1', gitHead: dependencyCommit.hash },
    nextRelease: { version: '2.1.0', gitTag: 'v2.1.0', gitHead: featureCommit.hash },
});
assert.match(generated, /support an extra light/);
assert.doesNotMatch(generated, /describe the light/);
console.log('Release rules and changelog generation verified');
