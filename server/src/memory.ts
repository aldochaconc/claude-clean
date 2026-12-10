import { realpathSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';

import type { TreeNode } from './model.ts';

import { node, withFile } from './nodes.ts';
import {
  displayPath,
  expandHome,
  isFile,
  readText,
  splitLines,
} from './util.ts';

export const IMPORT = /(?<![\w`/])@((?:~\/|\.{1,2}\/|\/)?[\w.\-/]+\.md)\b/g;
const MAX_IMPORT_DEPTH = 5;

/** Every file a memory tree reaches, resolved. */
export function memoryFiles(
  memory: TreeNode,
  found = new Set<string>(),
): Set<string> {
  if (memory.file) {
    try {
      found.add(realpathSync(memory.file.path));
    } catch {
      found.add(memory.file.path);
    }
  }
  for (const child of memory.children ?? []) memoryFiles(child, found);
  return found;
}

/**
 * A memory file and, nested under it, the files its @imports pull in, outside
 * code fences.
 */
export function memoryNode(
  home: string,
  path: string,
  imported = false,
  depth = 0,
  visited = new Set<string>(),
): TreeNode {
  const shown = displayPath(home, path);
  if (!isFile(path)) {
    return node('memory', shown, imported ? 'broken' : 'inactive', {
      issues: [{ code: imported ? 'import-missing' : 'missing-file' }],
    });
  }
  const realPath = realpathSync(path);
  if (visited.has(realPath) || depth > MAX_IMPORT_DEPTH) {
    return withFile(
      node('memory', shown, 'info', { issues: [{ code: 'import-repeated' }] }),
      path,
    );
  }
  visited.add(realPath);
  const text = readText(path) ?? '';
  const outsideFences = text.replace(/```[\s\S]*?```/g, '');
  const children: TreeNode[] = [];
  for (const importPath of new Set(
    [...outsideFences.matchAll(IMPORT)].map((match) => match[1]),
  )) {
    const expanded = expandHome(home, importPath);
    children.push(
      memoryNode(
        home,
        isAbsolute(expanded) ? expanded : join(dirname(path), expanded),
        true,
        depth + 1,
        visited,
      ),
    );
  }
  const lines = splitLines(text);
  return withFile(
    node('memory', shown, 'active', {
      children,
      facts: {
        bytes: Buffer.byteLength(text),
        lines: lines.length,
        preview: lines.slice(0, 40).join('\n'),
      },
    }),
    path,
  );
}
