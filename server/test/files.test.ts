import assert from 'node:assert/strict';
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { fileInfo, writeChecked } from '../src/files.ts';
import { restoreRedacted } from '../src/redact.ts';
import { makeFixture } from './fixture.ts';

test('save refuses stale files and invalid JSON, backs up, replaces', () => {
  const folder = mkdtempSync(join(tmpdir(), 'claude-clean-save-'));
  try {
    const file = join(folder, 'x.json');
    const backups = join(folder, 'backups');
    writeFileSync(file, '{"a": 1}');
    const mtime = statSync(file, { bigint: true }).mtimeNs;
    assert.deepEqual(
      writeChecked(file, '{"a": 2}', String(mtime - 1n), backups, folder),
      [409, { error: 'stale' }],
    );
    assert.equal(
      writeChecked(file, '{"a": ', String(mtime), backups, folder)[0],
      422,
    );
    const [status, result] = writeChecked(
      file,
      '{"a": 2}',
      String(mtime),
      backups,
      folder,
    );
    assert.equal(status, 200);
    assert.equal(readFileSync(file, 'utf8'), '{"a": 2}');
    assert.equal(readdirSync(backups).length, 1);
    assert.match(readdirSync(backups)[0], /^\d{8}-\d{6}-x\.json$/);
    assert.equal(
      typeof (result as { mtime: unknown }).mtime,
      'string',
      'nanosecond mtimes exceed 2**53',
    );
    assert.deepEqual(
      readdirSync(folder).sort(),
      ['backups', 'x.json'],
      'no temporary file is left behind',
    );
  } finally {
    rmSync(folder, { recursive: true });
  }
});

test('redacts JSON, restores it on save, marks readonly paths', async () => {
  const fixture = makeFixture();
  try {
    const settings = join(fixture.home, '.claude', 'settings.json');
    const info = (await fileInfo(fixture.env, settings, new Set([settings])))!;
    assert.equal(info.display, '$HOME/.claude/settings.json');
    assert.ok(info.editable && info.redacted);
    assert.ok(!info.content.includes('s3cr3t'));
    assert.equal(
      info.chezmoiSource,
      '$HOME/.local/share/chezmoi/dot_claude/settings.json',
    );
    const edited = info.content.replace(
      '"bash ~/.claude/hooks/missing.sh"',
      '"bash ~/.claude/hooks/other.sh"',
    );
    const restored = JSON.parse(restoreRedacted(edited, info.realPath));
    assert.equal(restored.env.API_TOKEN, 's3cr3t');
    assert.equal(
      restored.hooks.Stop[0].hooks[0].command,
      'bash ~/.claude/hooks/other.sh',
    );

    const claudeState = (await fileInfo(
      fixture.env,
      join(fixture.home, '.claude.json'),
      new Set(),
    ))!;
    assert.equal(claudeState.editable, false);
    assert.equal(claudeState.reason, 'claude-state');
    const cachedScript = join(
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
    assert.equal(
      (await fileInfo(fixture.env, cachedScript, new Set()))!.reason,
      'managed-by-claude',
    );
    assert.equal(
      await fileInfo(fixture.env, join(fixture.home, 'nope'), new Set()),
      null,
    );
  } finally {
    fixture.cleanup();
  }
});
