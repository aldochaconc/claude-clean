import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import type { TreeNode } from '../src/model.ts';

import { walk } from '../src/nodes.ts';
import { build, type BuildResult } from '../src/tree.ts';
import { type Fixture, makeFixture } from './fixture.ts';

let fixture: Fixture;
let built: BuildResult;
let nodes: TreeNode[];

before(async () => {
  fixture = makeFixture();
  built = await build(fixture.env, { fresh: true });
  nodes = [...walk(built.root)];
});
after(() => fixture.cleanup());

type Predicate = (treeNode: TreeNode) => boolean;

const findAll = (predicate: Predicate) => nodes.filter(predicate);
const findOne = (predicate: Predicate) => {
  const matches = findAll(predicate);
  const names = matches.map((match) => match.name).join(', ');
  assert.equal(matches.length, 1, `expected one match, got ${names || 'none'}`);
  return matches[0];
};
const childNamed = (parent: TreeNode, name: string) => {
  const children = parent.children ?? [];
  const found = children.find((child) => child.name === name);
  const names = children.map((child) => child.name).join(', ');
  assert.ok(found, `${parent.name} has no child ${name}: ${names}`);
  return found;
};

test('top level is System, $HOME, Leftovers', () => {
  assert.equal(built.root.name, 'Claude Code 9.9.9');
  assert.deepEqual(
    built.root.children!.map((child) => child.name),
    ['System', '$HOME', 'Leftovers'],
  );
  assert.equal(built.root.children![1].kind, 'directory');
});

test('no node writes the home directory as ~ or as its absolute path', () => {
  for (const treeNode of nodes) {
    assert.ok(!treeNode.name.startsWith('~'), treeNode.name);
    assert.ok(!treeNode.name.includes(fixture.home), treeNode.name);
    const row = treeNode.row;
    if (row)
      assert.ok(
        !row.dir.includes(fixture.home) &&
          !row.component.includes(fixture.home),
        JSON.stringify(row),
      );
  }
});

test('folders collapse and directories nest under $HOME', () => {
  const home = built.root.children![1];
  const work = childNamed(home, 'work/');
  assert.equal(work.kind, 'folder');
  const app = childNamed(work, 'app/');
  assert.equal(app.kind, 'directory');
  assert.deepEqual(app.facts!.parentMemory, ['$HOME/work/CLAUDE.md']);
  assert.deepEqual(app.facts!.ownConfig, [
    '.claude/settings.json',
    '.claude/settings.local.json',
    '.mcp.json',
    'CLAUDE.md',
    'AGENTS.md',
    '.claude/hooks',
  ]);
});

test('plugin state, overrides and components', () => {
  const demo = findOne(
    (treeNode) =>
      treeNode.kind === 'plugin' &&
      treeNode.name === 'demo' &&
      treeNode.row?.dir === '$HOME',
  );
  assert.equal(demo.status, 'active');
  assert.deepEqual(demo.facts!.components, {
    commands: 1,
    hooks: 1,
    mcp: 1,
    skills: 1,
  });
  assert.equal(demo.facts!.decidedBy, 'user');
  assert.equal(demo.file!.path, join(fixture.home, '.claude', 'settings.json'));
  assert.equal(demo.secondaryFile!.role, 'manifest');
  const hello = findOne((treeNode) => treeNode.name === 'demo:hello');
  assert.equal(
    hello.status,
    'partial',
    'a name-only override narrows the skill',
  );
  assert.deepEqual(hello.facts!.override, {
    layer: 'user',
    value: 'name-only',
  });
  findOne(
    (treeNode) => treeNode.kind === 'command' && treeNode.name === '/sub:run',
  );
  const ghost = findOne(
    (treeNode) => treeNode.kind === 'plugin' && treeNode.name === 'ghost',
  );
  assert.equal(ghost.status, 'broken');
  assert.deepEqual(ghost.issues, [{ code: 'not-installed' }]);
  const local = findOne(
    (treeNode) => treeNode.kind === 'plugin' && treeNode.name === 'local',
  );
  assert.equal(local.status, 'active');
  assert.equal(local.row!.dir, '$HOME/work/app');
});

test('hooks resolve scripts and report missing ones', () => {
  const guard = findOne(
    (treeNode) =>
      treeNode.kind === 'hook' &&
      treeNode.name === 'PreToolUse · Bash · guard.py',
  );
  assert.equal(guard.status, 'active');
  assert.equal(
    guard.secondaryFile!.path,
    join(fixture.home, '.claude', 'hooks', 'guard.py'),
  );
  const missing = findOne(
    (treeNode) => treeNode.kind === 'hook' && treeNode.name.startsWith('Stop'),
  );
  assert.equal(missing.status, 'broken');
  assert.deepEqual(missing.issues, [
    { code: 'missing-script', detail: '~/.claude/hooks/missing.sh' },
  ]);
  const format = findOne(
    (treeNode) =>
      treeNode.kind === 'hook' && treeNode.name.startsWith('PostToolUse'),
  );
  assert.equal(
    format.status,
    'active',
    '$CLAUDE_PROJECT_DIR resolves against the declaring project',
  );
  const sessionStart = findOne(
    (treeNode) =>
      treeNode.kind === 'hook' && treeNode.name.startsWith('SessionStart'),
  );
  const startScript = join(
    fixture.home,
    '.claude',
    'plugins',
    'cache',
    'acme',
    'demo',
    '1.0.0',
    'hooks',
    'start.sh',
  );
  assert.equal(sessionStart.secondaryFile!.path, startScript);
});

test('MCP approval, local scope, disabled and misplaced servers', () => {
  const statusOf = (prefix: string) =>
    findOne(
      (treeNode) => treeNode.kind === 'mcp' && treeNode.name.startsWith(prefix),
    ).status;
  assert.equal(statusOf('db ·'), 'active');
  assert.equal(statusOf('other ·'), 'inactive');
  assert.equal(statusOf('fresh ·'), 'partial');
  assert.equal(statusOf('localdb ·'), 'active');
  assert.equal(statusOf('noisy'), 'inactive');
  const misplaced = findOne(
    (treeNode) =>
      treeNode.kind === 'mcp' && treeNode.name.startsWith('misplaced'),
  );
  assert.equal(misplaced.status, 'broken');
  assert.deepEqual(misplaced.issues, [{ code: 'mcp-in-settings' }]);
  const userServer = findOne(
    (treeNode) =>
      treeNode.kind === 'mcp' && treeNode.name.startsWith('user-srv'),
  );
  assert.deepEqual((userServer.facts!.config as Record<string, unknown>).args, [
    '<2 args redacted>',
  ]);
});

test('memory imports nest, missing imports break, fences are ignored', () => {
  const memory = findOne(
    (treeNode) =>
      treeNode.kind === 'memory' && treeNode.name === '$HOME/.claude/CLAUDE.md',
  );
  assert.deepEqual(
    memory.children!.map((child) => [child.name, child.status]),
    [
      ['$HOME/.claude/AGENTS.md', 'active'],
      ['$HOME/.claude/missing.md', 'broken'],
    ],
  );
});

test('AGENTS.md is a file unless memory loads it', () => {
  const app = findOne(
    (treeNode) => treeNode.kind === 'directory' && treeNode.name === 'app/',
  );
  const files = childNamed(app, 'files');
  assert.ok(
    files.children!.some(
      (child) => child.name === 'AGENTS.md' && child.kind === 'file',
    ),
  );
  const linked = findOne(
    (treeNode) => treeNode.kind === 'directory' && treeNode.name === 'linked/',
  );
  const linkedAgents = join(fixture.home, 'work', 'linked', 'AGENTS.md');
  const drawnAsFile = findAll(
    (treeNode) =>
      treeNode.name === 'AGENTS.md' && treeNode.file?.path === linkedAgents,
  );
  assert.ok(
    !drawnAsFile.length,
    'a CLAUDE.md symlinked to AGENTS.md already loads it',
  );
  assert.ok(childNamed(linked, 'memory'));
});

test('a directory lists its own skill overrides', () => {
  const app = findOne(
    (treeNode) => treeNode.kind === 'directory' && treeNode.name === 'app/',
  );
  assert.deepEqual(app.facts!.skillOverrides, ['my-skill: off · local']);
});

test('leftovers name each reason once', () => {
  const reasons = built.root
    .children![2].children!.map(
      (leftover) => `${leftover.facts!.reason} ${leftover.name}`,
    )
    .sort();
  assert.deepEqual(reasons, [
    'cache-without-marketplace gone-market',
    'enabled-not-installed ghost@acme',
    'install-without-directory gone@acme · $HOME/deleted',
    'marketplace-without-plugins unused',
    'orphan-plugin-data stale-acme',
    'project-without-directory $HOME/deleted',
    'skill-trash old-skill',
    'temporary-file history.tmp.123',
    'unreferenced-version acme/demo/0.9.0',
    'unused-hook-script unused.py',
  ]);
});

test('system section has builtin plugins and managed files', () => {
  const system = built.root.children![0];
  const builtin = childNamed(system, 'Builtin plugins');
  assert.equal(builtin.providedBy, 'binary');
  assert.deepEqual(
    builtin.children!.map((child) => [child.name, child.status]),
    [['core', 'active']],
  );
  const managed = childNamed(system, 'Managed');
  assert.ok(
    managed.children!.every(
      (child) => child.status === 'inactive' && child.record,
    ),
  );
});

test('every linked file is served, every declaring text is in its file', () => {
  for (const treeNode of nodes) {
    if (treeNode.file) assert.ok(built.files.has(treeNode.file.path));
    if (treeNode.secondaryFile)
      assert.ok(built.files.has(treeNode.secondaryFile.path));
    const declaringText = treeNode.file?.declaringText;
    if (declaringText && !treeNode.file!.path.endsWith('.json')) {
      assert.ok(
        readFileSync(treeNode.file!.path, 'utf8').includes(declaringText),
        treeNode.name,
      );
    }
  }
  assert.ok(built.files.has(join(fixture.home, '.claude', 'settings.json')));
});

test('settings files list keys and carry the statusLine script', () => {
  const userSettings = findOne(
    (treeNode) =>
      treeNode.kind === 'settings' &&
      treeNode.name === 'user · $HOME/.claude/settings.json',
  );
  assert.ok((userSettings.facts!.keys as string[]).includes('statusLine'));
  assert.equal(userSettings.secondaryFile!.role, 'statusline');
});
