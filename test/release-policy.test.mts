import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import process from 'node:process';
import { URL } from 'node:url';
// @ts-expect-error -- The upstream plugin does not publish TypeScript declarations.
import { analyzeCommits } from '@semantic-release/commit-analyzer';
// @ts-expect-error -- The upstream plugin does not publish TypeScript declarations.
import { generateNotes } from '@semantic-release/release-notes-generator';
import ts from 'typescript';

const renovateText = await readFile(new URL('../renovate.json5', import.meta.url), 'utf8');
const source = ts.createSourceFile('renovate.ts', `const config = (${renovateText});`, ts.ScriptTarget.Latest, true);
const statement = source.statements[0];
assert.ok(ts.isVariableStatement(statement));
const initializer = statement.declarationList.declarations[0].initializer;
assert.ok(initializer && ts.isParenthesizedExpression(initializer));
const root = initializer.expression;
assert.ok(ts.isObjectLiteralExpression(root));

function property(object: ts.ObjectLiteralExpression | undefined, name: string): ts.Expression | undefined {
    const entry = object?.properties.find(
        (item): item is ts.PropertyAssignment => ts.isPropertyAssignment(item) && item.name.getText(source) === name,
    );
    return entry?.initializer;
}

function values(node: ts.Expression | undefined): string[] {
    if (!node) return [];
    assert.ok(ts.isArrayLiteralExpression(node), 'Expected an array');
    return node.elements.map((item) => {
        assert.ok(ts.isStringLiteral(item), 'Expected a string');
        return item.text;
    });
}

function text(node: ts.Expression | undefined): string | undefined {
    return node && ts.isStringLiteral(node) ? node.text : undefined;
}

const rulesNode = property(root, 'packageRules');
assert.ok(rulesNode && ts.isArrayLiteralExpression(rulesNode));
const rules = rulesNode.elements.map((rule) => {
    assert.ok(ts.isObjectLiteralExpression(rule));
    return rule;
});

interface ReleaseConfig {
    plugins: (string | [string, Record<string, unknown>])[];
}
interface PackageConfig {
    scripts: Record<string, string>;
}

const config: ReleaseConfig = JSON.parse(await readFile(new URL('../.releaserc.json', import.meta.url), 'utf8'));
const analyzerPlugin = config.plugins.find(
    (plugin) => Array.isArray(plugin) && plugin[0] === '@semantic-release/commit-analyzer',
);
assert.ok(Array.isArray(analyzerPlugin));
const analyzer = analyzerPlugin[1];

async function releaseFor(message: string): Promise<string | null> {
    return analyzeCommits(analyzer, {
        cwd: process.cwd(),
        logger: { log: () => undefined },
        commits: [{ message, hash: 'test' }],
    });
}

const project: PackageConfig = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

test('release notes are generated using the configured preset', async () => {
    const notesPlugin = config.plugins.find(
        (plugin) => Array.isArray(plugin) && plugin[0] === '@semantic-release/release-notes-generator',
    );
    assert.ok(Array.isArray(notesPlugin));
    const notesConfig = notesPlugin[1];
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
    assert.equal(text(property(preset, 'allowedVersions')), '<10');
});

test('quality checks run the release policy tests', () => {
    assert.match(project.scripts.cq, /npm run test:release-policy/);
    assert.equal(project.scripts['test:release-policy'], 'node --test test/release-policy.test.mts');
    assert.match(project.scripts['cq:typecheck'], /tsc --project tsconfig.test.json/);
});

test('Renovate marks runtime updates as fixes', () => {
    const runtime = rules.find(
        (rule) =>
            values(property(rule, 'matchDepTypes')).includes('dependencies') &&
            text(property(rule, 'semanticCommitType')) === 'fix',
    );
    assert.ok(runtime);
    assert.ok(values(property(runtime, 'matchDepTypes')).includes('optionalDependencies'));
});

test('Renovate marks development updates as chores', () => {
    const development = rules.find(
        (rule) =>
            values(property(rule, 'matchDepTypes')).includes('devDependencies') &&
            text(property(rule, 'semanticCommitType')) === 'chore',
    );
    assert.ok(development);
});

test('routine runtime updates are grouped separately from security alerts', () => {
    const group = rules.find((rule) => text(property(rule, 'groupName')) === 'runtime dependencies');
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
    const vulnerabilityAlerts = property(root, 'vulnerabilityAlerts');
    assert.ok(vulnerabilityAlerts && ts.isObjectLiteralExpression(vulnerabilityAlerts));
    assert.equal(property(vulnerabilityAlerts, 'enabled')?.getText(source), 'true');
    assert.equal(text(property(patch, 'minimumReleaseAge')), '2 days');
    assert.equal(text(property(minor, 'minimumReleaseAge')), '5 days');
    assert.equal(text(property(devPatch, 'minimumReleaseAge')), '1 day');
    assert.deepEqual(values(property(security, 'matchJsonata')), ['isVulnerabilityAlert = true']);
    assert.equal(text(property(security, 'minimumReleaseAge')), '0 days');
    assert.deepEqual(values(property(security, 'matchUpdateTypes')), ['patch', 'minor']);
    assert.ok(rules.every((rule) => !property(rule, 'matchCurrentAge')));
});

test('rejects non-string entries in Renovate rule arrays', () => {
    const malformed = ts.createSourceFile('malformed.ts', "['patch', true]", ts.ScriptTarget.Latest, true);
    const statement = malformed.statements[0];
    assert.ok(ts.isExpressionStatement(statement));
    assert.throws(() => values(statement.expression), /Expected a string/);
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
] as const) {
    test(`analyze ${message} as ${expected}`, async () => {
        assert.equal(await releaseFor(message), expected);
    });
}
