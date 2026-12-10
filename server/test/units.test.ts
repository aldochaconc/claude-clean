import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  hookItems,
  hookName,
  missingScripts,
  scriptsIn,
} from '../src/hooks.ts';
import { IMPORT } from '../src/memory.ts';
import { redact, RedactionError, unredact } from '../src/redact.ts';
import { decide, mcpjsonApproval, ownLayers } from '../src/scan.ts';
import {
  displayPath,
  expandHome,
  fromDisplay,
  frontmatter,
} from '../src/util.ts';
import { makeFixture } from './fixture.ts';

const HOME = '/home/someone';

test('redact hides secrets and keeps keys and flags', () => {
  const redacted = redact({
    apiKeyHelper: '/bin/k',
    args: ['--key', 's3cr3t'],
    env: { ENABLE_X: 'true', TOKEN: 'abc' },
    headers: { Authorization: 'Bearer x' },
    model: 'opus',
    nested: { github_token: 'ghp_x', ok: 1 },
  }) as Record<string, unknown>;
  assert.deepEqual(redacted.env, { ENABLE_X: 'true', TOKEN: '<redacted>' });
  assert.deepEqual(redacted.headers, { Authorization: '<redacted>' });
  assert.deepEqual(redacted.args, ['<2 args redacted>']);
  assert.equal(redacted.apiKeyHelper, '<redacted>');
  assert.equal(redacted.model, 'opus');
  assert.deepEqual(redacted.nested, { github_token: '<redacted>', ok: 1 });
  const serialized = JSON.stringify(redacted);
  assert.ok(!serialized.includes('s3cr3t') && !serialized.includes('ghp_x'));
});

test('unredact restores stored values, refuses a marker on a new path', () => {
  const stored = {
    env: { F: 'true', K: 's3cr3t' },
    mcp: { args: ['--key', 'x'] },
    model: 'opus',
  };
  const edited = JSON.parse(JSON.stringify(redact(stored)));
  edited.model = 'sonnet';
  edited.env.NEW = 'v';
  const expected = {
    env: { F: 'true', K: 's3cr3t', NEW: 'v' },
    mcp: { args: ['--key', 'x'] },
    model: 'sonnet',
  };
  assert.deepEqual(unredact(edited, stored), expected);
  assert.throws(
    () => unredact({ env: { MOVED: '<redacted>' } }, stored),
    RedactionError,
  );
  assert.throws(
    () => unredact({ list: ['<2 args redacted>'] }, { list: 'x' }),
    RedactionError,
  );
});

test('decide follows managed > remote > local > project > user', () => {
  assert.deepEqual(decide({ local: false, user: true }), [false, 'local']);
  assert.deepEqual(decide({ managed: true, project: false, user: true }), [
    true,
    'managed',
  ]);
  assert.deepEqual(decide({ remote: 2, user: 1 }), [2, 'remote']);
  assert.deepEqual(decide({}), [null, null]);
});

test('memory imports skip emails and inline code', () => {
  const imports = [
    ...'x @AGENTS.md\n@~/a/RTK.md mail me@host.md `@code.md`'.matchAll(IMPORT),
  ].map((match) => match[1]);
  assert.deepEqual(imports, ['AGENTS.md', '~/a/RTK.md']);
});

test('hook items, scripts and names', () => {
  assert.deepEqual(
    hookItems({ Stop: [{ hooks: [{ command: 'a.py', type: 'command' }] }] }),
    [['Stop', '*', 'a.py']],
  );
  const malformed = {
    Pre: [{ hooks: [{ prompt: 'p', type: 'prompt' }], matcher: 'Bash' }],
    Stop: 'bad',
  };
  assert.deepEqual(hookItems(malformed), [['Pre', 'Bash', 'p']]);
  assert.deepEqual(missingScripts('python3 ~/definitely/not/here.py', HOME), [
    '~/definitely/not/here.py',
  ]);
  assert.deepEqual(missingScripts('bash hooks/relative/run.sh', HOME), []);
  const projectCommand = '"$CLAUDE_PROJECT_DIR"/.claude/hooks/guard.sh';
  assert.deepEqual(missingScripts(projectCommand, HOME), []);
  assert.deepEqual(scriptsIn(projectCommand, HOME, null, '/p'), [
    ['$CLAUDE_PROJECT_DIR/.claude/hooks/guard.sh', '/p/.claude/hooks/guard.sh'],
  ]);
  assert.deepEqual(
    scriptsIn('ls | xargs -r ./.claude/hooks/a.sh', HOME, null, '/p'),
    [['./.claude/hooks/a.sh', '/p/.claude/hooks/a.sh']],
  );
  assert.deepEqual(scriptsIn('${CLAUDE_PLUGIN_ROOT}/x.sh', HOME), [
    ['${CLAUDE_PLUGIN_ROOT}/x.sh', null],
  ]);
  assert.deepEqual(scriptsIn('${CLAUDE_PLUGIN_ROOT}/x.sh', HOME, '/r'), [
    ['${CLAUDE_PLUGIN_ROOT}/x.sh', '/r/x.sh'],
  ]);
  assert.equal(
    hookName(
      'f=$(jq -r .x); [ -n "$f" ] && ./.claude/hooks/guard-private.sh "$f"',
    ),
    'guard-private.sh',
  );
  assert.equal(hookName('rtk hook claude'), 'rtk hook claude');
  assert.equal(hookName('echo ' + 'x'.repeat(60)), 'echo …');
  assert.equal(
    hookName('"${CLAUDE_PLUGIN_ROOT}/hooks/run-hook.cmd" session-start'),
    'run-hook.cmd',
  );
  assert.equal(hookName('.claude/hooks/pre-pr-gate.sh'), 'pre-pr-gate.sh');
  const wrapped =
    `sh -c 'payload=$(/bin/cat); x="{\\"hookEventName\\":1}"; ` +
    `printf %s "$payload" | acme claude hook push-guard'`;
  assert.equal(hookName(wrapped), 'push-guard');
});

test('paths are shown from $HOME', () => {
  assert.equal(displayPath(HOME, HOME), '$HOME');
  assert.equal(
    displayPath(HOME, `${HOME}/.claude/settings.json`),
    '$HOME/.claude/settings.json',
  );
  assert.equal(displayPath(HOME, `${HOME}2/x`), `${HOME}2/x`);
  assert.equal(displayPath(HOME, '/etc/claude-code'), '/etc/claude-code');
  assert.equal(fromDisplay(HOME, '$HOME/a'), `${HOME}/a`);
  assert.equal(expandHome(HOME, '~/a'), `${HOME}/a`);
  assert.equal(expandHome(HOME, '~user/a'), '~user/a');
});

test('frontmatter reads flat keys and folded blocks', () => {
  const folder = mkdtempSync(join(tmpdir(), 'claude-clean-frontmatter-'));
  try {
    const skillFile = join(folder, 'SKILL.md');
    writeFileSync(
      skillFile,
      "---\nname: 'x'\ndescription: >\n  one\n  two\n  nested: no\n" +
        'other: "y"\n---\nbody: z\n',
    );
    assert.deepEqual(frontmatter(skillFile), {
      description: 'one two nested: no',
      name: 'x',
      other: 'y',
    });
    assert.deepEqual(frontmatter(join(folder, 'none.md')), {});
  } finally {
    rmSync(folder, { recursive: true });
  }
});

test('own layers and .mcp.json approval', () => {
  const fixture = makeFixture();
  try {
    assert.deepEqual(ownLayers(fixture.env, fixture.home), [
      ['local', join(fixture.home, '.claude', 'settings.local.json')],
    ]);
    const project = mkdtempSync(join(tmpdir(), 'claude-clean-approval-'));
    mkdirSync(join(project, '.claude'));
    writeFileSync(
      join(project, '.claude', 'settings.json'),
      '{"enabledMcpjsonServers": ["a", "b"]}',
    );
    writeFileSync(
      join(project, '.claude', 'settings.local.json'),
      '{"disabledMcpjsonServers": ["b"]}',
    );
    const [approved, rejected] = mcpjsonApproval(
      fixture.env,
      { enabledMcpjsonServers: ['c'] },
      project,
    );
    assert.deepEqual([...approved.keys()].sort(), ['a', 'b', 'c']);
    assert.deepEqual([...rejected.keys()], ['b']);
    assert.equal(approved.get('c'), '$HOME/.claude.json');
    rmSync(project, { recursive: true });
  } finally {
    fixture.cleanup();
  }
});
