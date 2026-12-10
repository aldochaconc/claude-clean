import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { errorText } from './util.ts';

/**
 * Everything the scan reads from outside the disk tree, so a test can run it
 * over a synthetic $HOME.
 */
export interface Env {
  /** Absolute paths chezmoi manages; empty without chezmoi. */
  chezmoiManaged(): Promise<Set<string>>;
  /** chezmoi source of a managed file; empty without chezmoi. */
  chezmoiSource(path: string): Promise<string>;
  claudeDir: string;
  claudeVersion(): Promise<string>;
  home: string;
  managedDir: string;
  /** `claude plugin list --json` run in a directory. */
  pluginList(directory: string): Promise<PluginList>;
}

export interface PluginEntry {
  [key: string]: unknown;
  enabled?: boolean;
  id: string;
  scope?: string;
}

export interface PluginList {
  entries: PluginEntry[];
  error: null | string;
}

export interface RunResult {
  code: null | number;
  stderr: string;
  stdout: string;
}

export function backupsDir(env: Env): string {
  return join(env.claudeDir, 'backups', 'claude-clean');
}

export function pluginsDir(env: Env): string {
  return join(env.claudeDir, 'plugins');
}

export function realEnv(): Env {
  const home = homedir();
  let version: null | Promise<string> = null;
  return {
    async chezmoiManaged() {
      try {
        const result = await run(
          'chezmoi',
          ['managed', '--path-style', 'absolute', '--include', 'files'],
          {
            timeout: 20_000,
          },
        );
        return new Set(
          result.stdout
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean),
        );
      } catch {
        return new Set();
      }
    },
    async chezmoiSource(path) {
      try {
        return (
          await run('chezmoi', ['source-path', path], { timeout: 10_000 })
        ).stdout.trim();
      } catch {
        return '';
      }
    },
    claudeDir: join(home, '.claude'),
    claudeVersion() {
      version ??= run('claude', ['--version'], { timeout: 30_000 })
        .then((result) => result.stdout.trim().split(/\s+/)[0] || '?')
        .catch(() => '?');
      return version;
    },
    home,
    managedDir: '/etc/claude-code',
    async pluginList(directory) {
      try {
        const result = await run('claude', ['plugin', 'list', '--json'], {
          cwd: directory,
          timeout: 90_000,
        });
        const entries: unknown = JSON.parse(result.stdout);
        if (!Array.isArray(entries))
          return { entries: [], error: 'unexpected output' };
        return {
          entries: entries.filter(
            (entry): entry is PluginEntry => typeof entry?.id === 'string',
          ),
          error: null,
        };
      } catch (error) {
        return { entries: [], error: errorText(error) };
      }
    },
  };
}

/**
 * Runs a command with stdin closed; rejects when it cannot start or exceeds the
 * timeout.
 */
export function run(
  command: string,
  args: string[],
  options: { cwd?: string; timeout: number },
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`${command} timed out after ${options.timeout} ms`));
    }, options.timeout);
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk));
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stderr, stdout });
    });
  });
}
