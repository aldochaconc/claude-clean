import { lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export type Json = Record<string, unknown>;

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function asRecord(value: unknown): Json {
  return isRecord(value) ? value : {};
}

export function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string'
    ? value
    : value == null
      ? fallback
      : String(value);
}

export function byName(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function dirSize(directory: string): number {
  let total = 0;
  const visit = (current: string) => {
    for (const name of listDir(current)) {
      const path = join(current, name);
      const link = lstatSync(path, { throwIfNoEntry: false });
      if (!link) continue;
      if (link.isDirectory()) visit(path);
      else total += link.size;
    }
  };
  visit(directory);
  return total;
}

/**
 * A path as a person reads it: from $HOME when it is under the home directory.
 */
export function displayPath(home: string, path: string): string {
  if (path === home) return '$HOME';
  return path.startsWith(home + '/') ? '$HOME' + path.slice(home.length) : path;
}

export function errorText(error: unknown): string {
  return error instanceof Error
    ? `${error.name}: ${error.message}`
    : String(error);
}

export function exists(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false }) !== undefined;
}

/** Expands a leading ~ the way a shell does for the current user. */
export function expandHome(home: string, path: string): string {
  if (path === '~') return home;
  return path.startsWith('~/') ? home + path.slice(1) : path;
}

/** The inverse of displayPath. */
export function fromDisplay(home: string, shown: string): string {
  return shown === '$HOME' || shown.startsWith('$HOME/')
    ? home + shown.slice('$HOME'.length)
    : shown;
}

/**
 * YAML frontmatter keys of a markdown file, flat: folded and literal blocks are
 * joined on one line.
 */
export function frontmatter(path: string): Record<string, string> {
  const text = readText(path);
  if (text === null) return {};
  const block = /^---\s*\n([\s\S]*?)\n---/.exec(text);
  const lines = block ? block[1].split('\n') : [];
  const fields: Record<string, string> = {};
  let index = 0;
  const indented = (line: string) => line[0] === ' ' || line[0] === '\t';
  while (index < lines.length) {
    const line = lines[index];
    index++;
    const colon = line.indexOf(':');
    if (colon < 0 || indented(line)) continue;
    const key = line.slice(0, colon).trim();
    let value = line.slice(colon + 1).trim();
    if (['>', '>-', '|', '|-'].includes(value)) {
      const continuation: string[] = [];
      while (index < lines.length && indented(lines[index])) {
        continuation.push(lines[index].trim());
        index++;
      }
      value = continuation.join(' ');
    }
    fields[key] = value.replace(/^["']+|["']+$/g, '');
  }
  return fields;
}

export function isDir(path: null | string | undefined): path is string {
  if (!path) return false;
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

export function isFile(path: null | string | undefined): path is string {
  if (!path) return false;
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}

export function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isSymlink(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
}

/**
 * Entry names of a directory in code point order; empty when it is not a
 * directory.
 */
export function listDir(path: string): string[] {
  try {
    return readdirSync(path).sort();
  } catch {
    return [];
  }
}

/**
 * Maps items through an async function with at most `limit` calls running at
 * once, keeping the order.
 */
export async function mapWithConcurrency<Item, Result>(
  items: Item[],
  limit: number,
  work: (item: Item) => Promise<Result>,
): Promise<Result[]> {
  const results: Result[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
  return results;
}

export function mtimeMs(path: string): number {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}

/**
 * Parsed JSON; null when the file is missing; `{ __error__ }` when it does not
 * parse, so the tree shows the error.
 */
export function readJson(path: string): unknown {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR')
      return null;
    return { __error__: errorText(error) };
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    return { __error__: errorText(error) };
  }
}

export function readText(path: string): null | string {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

export function splitLines(text: string): string[] {
  const lines = text.split(/\r\n|\n|\r/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/**
 * Every file under a directory whose name passes the test, sorted; symlinked
 * directories are not entered.
 */
export function walkFiles(
  directory: string,
  accept: (name: string) => boolean,
): string[] {
  const found: string[] = [];
  const visit = (current: string) => {
    for (const name of listDir(current)) {
      const path = join(current, name);
      const link = lstatSync(path, { throwIfNoEntry: false });
      if (!link) continue;
      if (link.isDirectory()) visit(path);
      else if (
        (link.isFile() || (link.isSymbolicLink() && isFile(path))) &&
        accept(name)
      )
        found.push(path);
    }
  };
  if (isDir(directory)) visit(directory);
  return found.sort();
}
