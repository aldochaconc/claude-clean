import type {
  Facts,
  FileRole,
  Issue,
  Kind,
  Row,
  Status,
  TreeNode,
} from './model.ts';

import { isFile } from './util.ts';

export interface NodeOptions {
  children?: TreeNode[];
  facts?: Facts;
  issues?: Issue[];
  open?: boolean;
}

/**
 * History or a snapshot instead of configuration: nothing marked changes what a
 * session loads.
 */
export function asRecordNode(target: TreeNode): TreeNode {
  target.record = true;
  return target;
}

export function group(
  name: string,
  children: TreeNode[],
  options: Omit<NodeOptions, 'children'> & { status?: Status } = {},
): TreeNode {
  return node('group', name, options.status ?? 'group', {
    ...options,
    children,
  });
}

/** How a key or a string value is written in a JSON file, quotes included. */
export function jsonKey(key: string): string {
  return JSON.stringify(key);
}

export function node(
  kind: Kind,
  name: string,
  status: Status,
  options: NodeOptions = {},
): TreeNode {
  const created: TreeNode = { kind, name, status };
  if (options.facts && Object.keys(options.facts).length)
    created.facts = options.facts;
  if (options.issues?.length) created.issues = options.issues;
  if (options.children?.length) created.children = options.children;
  if (options.open) created.open = true;
  return created;
}

/**
 * What a fresh install already has: shipped in the binary or synced from the
 * account.
 */
export function providedBy(
  target: TreeNode,
  provider: 'account' | 'binary',
): TreeNode {
  target.providedBy = provider;
  return target;
}

export function* walk(start: TreeNode): Generator<TreeNode> {
  yield start;
  for (const child of start.children ?? []) yield* walk(child);
}

/**
 * Links a node to the file that defines it; declaringText is what the editor
 * selects inside that file.
 */
export function withFile(
  target: TreeNode,
  path: null | string | undefined,
  declaringText?: string,
): TreeNode {
  if (isFile(path))
    target.file = declaringText ? { declaringText, path } : { path };
  return target;
}

export function withRow(
  target: TreeNode,
  dir: string,
  origin: string,
  plugin: string,
  type: string,
  component: string,
): TreeNode {
  const row: Row = { component, dir, origin, plugin, type };
  target.row = row;
  return target;
}

/**
 * A second file the editor offers for the node: the script a hook runs, a
 * plugin's manifest.
 */
export function withSecondaryFile(
  target: TreeNode,
  path: null | string | undefined,
  role: FileRole,
): TreeNode {
  if (isFile(path) && path !== target.file?.path)
    target.secondaryFile = { path, role };
  return target;
}
