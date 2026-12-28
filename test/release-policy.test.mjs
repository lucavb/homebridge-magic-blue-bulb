import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import process from 'node:process';
import { URL } from 'node:url';
import { analyzeCommits } from '@semantic-release/commit-analyzer';
import { generateNotes } from '@semantic-release/release-notes-generator';
import ts from 'typescript';

const renovateText = await readFile(new URL('../renovate.json5', import.meta.url), 'utf8');
const source = ts.createSourceFile('renovate.ts', `const config = (${renovateText});`, ts.ScriptTarget.Latest, true);
const root = source.statements[0].declarationList.declarations[0].initializer.expression;
const property = (object, name) => object.properties.find((entry) => entry.name?.getText(source) === name)?.initializer;
const rules = property(root, 'packageRules').elements;
const values = (node) => node?.elements.map((entry) => entry.text) ?? [];

const config = JSON.parse(await readFile(new URL('../.releaserc.json', import.meta.url), 'utf8'));
const analyzer = config.plugins.find(
    (plugin) => Array.isArray(plugin) && plugin[0] === '@semantic-release/commit-analyzer',
)[1];

async function releaseFor(message) {
    return analyzeCommits(analyzer, {
        cwd: process.cwd(),
        logger: { log: () => undefined },
        commits: [{ message, hash: 'test' }],
    });
}

const project = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

test('release notes are generated using the configured preset', async () => {
    const notesConfig = config.plugins.find(
        (plugin) => Array.isArray(plugin) && plugin[0] === '@semantic-release/release-notes-generator',
    )[1];
    const notes = await generateNotes(notesConfig, {
        cwd: process.cwd(),
        logger: { log: () => undefined },
        commits: [{ message: 'fix(deps): update zod', hash: 'abc1234' }],
        lastRelease: { gitTag: 'v2.1.0' },
        nextRelease: { gitTag: 'v2.1.1', version: '2.1.1', gitHead: 'abc1234' },
        options: { repositoryUrl: 'https://github.com/lucavb/homebridge-magic-blue-bulb.git' },
    });
    assert.match(notes, /update zod/);
});

test('Renovate keeps the changelog preset below version 10', () => {
    const preset = rules.find((rule) =>
        values(property(rule, 'matchPackageNames')).includes('conventional-changelog-conventionalcommits'),
    );
    assert.ok(preset);
    assert.equal(property(preset, 'allowedVersions')?.text, '<10');
});

test('quality checks run the release policy tests', () => {
    assert.match(project.scripts.cq, /npm run test:release-policy/);
    assert.equal(project.scripts['test:release-policy'], 'node --test test/release-policy.test.mjs');
});

test('Renovate marks runtime updates as fixes', () => {
    const runtime = rules.find(
        (rule) =>
            values(property(rule, 'matchDepTypes')).includes('dependencies') &&
            property(rule, 'semanticCommitType')?.text === 'fix',
    );
    assert.ok(runtime);
    assert.ok(values(property(runtime, 'matchDepTypes')).includes('optionalDependencies'));
});

test('Renovate marks development updates as chores', () => {
    const development = rules.find(
        (rule) =>
            values(property(rule, 'matchDepTypes')).includes('devDependencies') &&
            property(rule, 'semanticCommitType')?.text === 'chore',
    );
    assert.ok(development);
});

test('routine runtime updates are grouped separately from security alerts', () => {
    const group = rules.find((rule) => property(rule, 'groupName')?.text === 'runtime dependencies');
    assert.ok(group);
    assert.deepEqual(values(property(group, 'matchDepTypes')), ['dependencies', 'optionalDependencies']);
    assert.deepEqual(values(property(group, 'matchUpdateTypes')), ['minor', 'patch']);
    assert.deepEqual(values(property(group, 'matchJsonata')), ['isVulnerabilityAlert = true ? false : true']);
});

test('release-age and security rules target the intended updates', () => {
    const patch = rules.find(
        (rule) => property(rule, 'addLabels') && values(property(rule, 'addLabels')).includes('automerge:patch'),
    );
    const minor = rules.find(
        (rule) => property(rule, 'addLabels') && values(property(rule, 'addLabels')).includes('automerge:minor'),
    );
    const devPatch = rules.find(
        (rule) => property(rule, 'addLabels') && values(property(rule, 'addLabels')).includes('automerge:dev-patch'),
    );
    const security = rules.find(
        (rule) => property(rule, 'addLabels') && values(property(rule, 'addLabels')).includes('security-update'),
    );
    assert.equal(property(property(root, 'vulnerabilityAlerts'), 'enabled')?.getText(source), 'true');
    assert.equal(property(patch, 'minimumReleaseAge')?.text, '2 days');
    assert.equal(property(minor, 'minimumReleaseAge')?.text, '5 days');
    assert.equal(property(devPatch, 'minimumReleaseAge')?.text, '1 day');
    assert.deepEqual(values(property(security, 'matchJsonata')), ['isVulnerabilityAlert = true']);
    assert.equal(property(security, 'minimumReleaseAge')?.text, '0 days');
    assert.deepEqual(values(property(security, 'matchUpdateTypes')), ['patch', 'minor']);
    assert.ok(rules.every((rule) => !property(rule, 'matchCurrentAge')));
});

test('runtime dependency fixes trigger a patch release', async () => {
    assert.equal(await releaseFor('fix(deps): update zod'), 'patch');
});

for (const [message, expected] of [
    ['chore(deps): update eslint', null],
    ['build(deps): update build tool', null],
    ['fix(deps): update a dev-only lockfile', 'patch'],
    ['fix: correct a bug', 'patch'],
    ['perf: reduce work', 'patch'],
    ['feat: add a feature', 'minor'],
    ['fix(deps)!: change API', 'major'],
    ['fix(deps): change API\n\nBREAKING CHANGE: remove old API', 'major'],
    ['chore(deps): change API\n\nBREAKING CHANGE: remove old API', 'major'],
]) {
    test(`analyze ${message} as ${expected}`, async () => {
        assert.equal(await releaseFor(message), expected);
    });
}
