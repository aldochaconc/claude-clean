import { join } from 'node:path';

import type { Env } from './env.ts';

import { fileInfo } from './files.ts';
import { walk } from './nodes.ts';
import { parentMemory } from './scan.ts';
import { build } from './tree.ts';
import { displayPath, fromDisplay } from './util.ts';

export interface CheckReport {
  contexts: number;
  failures: string[];
  files: number;
  located: number;
  nodes: number;
}

/**
 * Invariants of the live tree: what the page relies on, checked against this
 * machine.
 */
export async function runCheck(env: Env): Promise<CheckReport> {
  const built = await build(env);
  const nodes = [...walk(built.root)];
  const failures: string[] = [];
  const topLevel = (built.root.children ?? []).map((child) => child.name);
  if (
    topLevel[0] !== 'System' ||
    topLevel[1] !== '$HOME' ||
    topLevel.at(-1) !== 'Leftovers'
  ) {
    failures.push(`top-level nodes: ${topLevel.join(', ')}`);
  }
  if (built.root.children?.[1]?.kind !== 'directory')
    failures.push('$HOME is not a directory node');
  if (!nodes.some((treeNode) => treeNode.providedBy))
    failures.push('no node marks what a fresh install has');
  if (!nodes.some((treeNode) => treeNode.secondaryFile))
    failures.push('no node carries a script or manifest');
  for (const treeNode of nodes) {
    if (treeNode.kind !== 'directory' || !treeNode.facts) continue;
    const listed = (treeNode.facts.parentMemory as string[] | undefined) ?? [];
    const directory = fromDisplay(env.home, String(treeNode.facts.path));
    for (const memory of parentMemory(env, directory).map((path) =>
      displayPath(env.home, path),
    )) {
      if (!listed.includes(memory))
        failures.push(
          `${treeNode.facts.path}: parent memory ${memory} not listed`,
        );
    }
    if (treeNode.name.startsWith('~'))
      failures.push(`${treeNode.name}: home written as ~`);
  }
  const userSettings = join(env.claudeDir, 'settings.json');
  if (
    !built.files.has(userSettings) ||
    !(await fileInfo(env, userSettings, built.chezmoiManaged))
  ) {
    failures.push('user settings not served');
  }
  // Every declaring text must be found in what the editor shows for its file,
  // or the editor opens at the top.
  const shownContent = new Map<string, string>();
  let located = 0;
  for (const treeNode of nodes) {
    const declaringText = treeNode.file?.declaringText;
    if (!treeNode.file || !declaringText) continue;
    located++;
    const path = treeNode.file.path;
    if (!shownContent.has(path))
      shownContent.set(
        path,
        (await fileInfo(env, path, built.chezmoiManaged))?.content ?? '',
      );
    const content = shownContent.get(path)!;
    if (
      !content.includes(declaringText) &&
      !content.includes(declaringText.slice(0, 40))
    ) {
      const shownPath = displayPath(env.home, path);
      const excerpt = declaringText.slice(0, 60);
      failures.push(`${shownPath}: declaring text not found: ${excerpt}`);
    }
  }
  if (!located) failures.push('no node carries its declaring text');
  return {
    contexts: built.contexts,
    failures,
    files: built.files.size,
    located,
    nodes: nodes.length,
  };
}
