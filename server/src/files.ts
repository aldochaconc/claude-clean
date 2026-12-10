import { randomBytes } from 'node:crypto';
import {
  accessSync,
  chmodSync,
  constants,
  copyFileSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';

import type {
  ApiError,
  FileInfo,
  ReadonlyReason,
  SaveResult,
} from './model.ts';

import { type Env, pluginsDir } from './env.ts';
import { redact } from './redact.ts';
import { displayPath, errorText } from './util.ts';

export const MAX_EDIT = 512 * 1024;

export type WriteOutcome = [200, SaveResult] | [409 | 422, ApiError];

/**
 * What the editor shows for a file, and whether it may be saved. null when it
 * cannot be shown.
 */
export async function fileInfo(
  env: Env,
  path: string,
  chezmoiManaged: Set<string>,
): Promise<FileInfo | null> {
  let realPath: string;
  let size: number;
  let mtime: bigint;
  try {
    realPath = realpathSync(path);
    const stats = statSync(realPath, { bigint: true });
    size = Number(stats.size);
    mtime = stats.mtimeNs;
  } catch {
    return null;
  }
  const show = (target: string) => displayPath(env.home, target);
  const common = {
    chezmoiSource: '',
    display: show(path),
    mtime: String(mtime),
    path,
    realPath,
    realPathDisplay: show(realPath),
    redacted: false,
  };
  if (size > MAX_EDIT) {
    return {
      ...common,
      content: '',
      editable: false,
      reason: 'too-large',
      reasonDetail: String(size),
    };
  }
  let text = '';
  let blocked: [ReadonlyReason, string] | null;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(
      readFileSync(realPath),
    );
    blocked = readonlyReason(env, path, realPath);
  } catch (error) {
    blocked = ['not-utf8', errorText(error)];
  }
  let content = text;
  let redacted = false;
  if (realPath.endsWith('.json') && text) {
    try {
      const parsed: unknown = JSON.parse(text);
      const shown = redact(parsed);
      if (JSON.stringify(shown) !== JSON.stringify(parsed)) {
        content = JSON.stringify(shown, null, 2) + '\n';
        redacted = true;
      }
    } catch {
      // invalid JSON stays editable, so it can be fixed here
    }
  }
  const managed = chezmoiManaged.has(path) || chezmoiManaged.has(realPath);
  return {
    ...common,
    chezmoiSource: managed ? show(await env.chezmoiSource(realPath)) : '',
    content,
    editable: !blocked,
    reason: blocked?.[0] ?? null,
    reasonDetail: blocked?.[1] ?? '',
    redacted,
  };
}

/**
 * Saves content over realPath if it did not change since mtime: backup first,
 * then an atomic replace.
 */
export function writeChecked(
  realPath: string,
  content: string,
  mtime: string,
  backupsFolder: string,
  home: string,
): WriteOutcome {
  const before = statSync(realPath, { bigint: true });
  let expected: bigint;
  try {
    expected = BigInt(mtime);
  } catch {
    return [409, { error: 'stale' }];
  }
  if (before.mtimeNs !== expected) return [409, { error: 'stale' }];
  if (realPath.endsWith('.json')) {
    try {
      JSON.parse(content);
    } catch (error) {
      return [422, { detail: (error as Error).message, error: 'invalid-json' }];
    }
  }
  mkdirSync(backupsFolder, { recursive: true });
  const relativeName = (
    realPath.startsWith(home + '/')
      ? relative(home, realPath)
      : realPath.replace(/^\/+/, '')
  )
    .split('/')
    .join('__');
  const backup = join(
    backupsFolder,
    `${formatSecond(new Date())}-${relativeName}`,
  );
  copyFileSync(realPath, backup);
  utimesSync(backup, before.atime, before.mtime);
  const temporary = join(
    dirname(realPath),
    `.${basename(realPath)}.${randomBytes(6).toString('hex')}`,
  );
  try {
    writeFileSync(temporary, content, { flag: 'wx' });
    chmodSync(temporary, Number(before.mode) & 0o7777);
    renameSync(temporary, realPath);
  } catch (error) {
    try {
      unlinkSync(temporary);
    } catch {
      // nothing to clean
    }
    throw error;
  }
  return [
    200,
    {
      backup: displayPath(home, backup),
      mtime: String(statSync(realPath, { bigint: true }).mtimeNs),
      ok: true,
    },
  ];
}

function formatSecond(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  const day = [date.getFullYear(), date.getMonth() + 1, date.getDate()];
  const time = [date.getHours(), date.getMinutes(), date.getSeconds()];
  return `${day.map(pad).join('')}-${time.map(pad).join('')}`;
}

function readonlyPaths(env: Env): { files: Set<string>; folders: string[] } {
  const plugins = pluginsDir(env);
  return {
    files: new Set([
      join(env.claudeDir, '.credentials.json'),
      join(env.claudeDir, 'policy-limits.json'),
      join(env.claudeDir, 'remote-settings.json'),
      join(env.home, '.claude.json'),
      join(plugins, 'installed_plugins.json'),
      join(plugins, 'known_marketplaces.json'),
    ]),
    folders: [
      join(plugins, 'cache'),
      join(plugins, 'marketplaces'),
      join(plugins, 'synced'),
      join(env.claudeDir, 'skills', 'synced'),
    ],
  };
}

/** Why a readable file may not be saved, or null when it may. */
function readonlyReason(
  env: Env,
  path: string,
  realPath: string,
): [ReadonlyReason, string] | null {
  const readonly = readonlyPaths(env);
  if (!realPath.startsWith(env.home + '/')) return ['outside-home', realPath];
  if (readonly.files.has(realPath) || readonly.files.has(path))
    return ['claude-state', ''];
  if (
    readonly.folders.some(
      (folder) => realPath === folder || realPath.startsWith(folder + '/'),
    )
  )
    return ['managed-by-claude', ''];
  try {
    accessSync(realPath, constants.W_OK);
  } catch {
    return ['no-write-permission', ''];
  }
  return null;
}
