// The tree as the page holds it: the server's nodes plus parent links, layout
// and view state.

import type {
  Facts,
  FileRole,
  Issue,
  Kind,
  LeftoverReason,
  Row,
  Status,
  TreeNode,
} from '../../server/src/model.ts';

import { formatBytes, ISSUE_TEXT, LEFTOVER_LABEL } from './strings.ts';

export type Provider = 'account' | 'binary';

export interface ViewNode {
  children: ViewNode[];
  depth: number;
  facts: Facts;
  file?: { declaringText?: string; path: string };
  index: number;
  issues: Issue[];
  kind: Kind;
  labelElement: null | SVGTextElement;
  name: string;
  open: boolean;
  parent: null | ViewNode;
  /** providedBy of the node or its nearest ancestor */
  providedBy: '' | Provider;
  record: boolean;
  row?: Row;
  searchHit: boolean;
  secondaryFile?: { path: string; role: FileRole };
  status: Status;
  /** record flag of the node or any ancestor */
  underRecord: boolean;
  visibleChildren: ViewNode[];
  x: number;
  y: number;
}

export function prepare(root: TreeNode): ViewNode {
  let index = 0;
  const convert = (
    source: TreeNode,
    parent: null | ViewNode,
    depth: number,
  ): ViewNode => {
    const converted: ViewNode = {
      children: [],
      depth,
      facts: source.facts ?? {},
      file: source.file,
      index: index++,
      issues: source.issues ?? [],
      kind: source.kind,
      labelElement: null,
      name: source.name,
      open: !!source.open,
      parent,
      providedBy: source.providedBy ?? parent?.providedBy ?? '',
      record: !!source.record,
      row: source.row,
      searchHit: false,
      secondaryFile: source.secondaryFile,
      status: source.status,
      underRecord: !!source.record || !!parent?.underRecord,
      visibleChildren: [],
      x: 0,
      y: 0,
    };
    converted.children = (source.children ?? []).map((child) =>
      convert(child, converted, depth + 1),
    );
    return converted;
  };
  return convert(root, null, 0);
}

export const isDirectory = (viewNode: ViewNode) =>
  viewNode.kind === 'directory' || viewNode.kind === 'folder';

/**
 * Configuration, counted once where it is defined: what the lists count and the
 * table lists.
 */
export const isConfiguration = (viewNode: ViewNode) => !viewNode.underRecord;

/**
 * Everything a node holds; a directory's subdirectories are reached but not
 * entered.
 */
export function forEachInside(
  container: ViewNode,
  visit: (descendant: ViewNode) => void,
): void {
  if (!container.parent) return;
  const descend = (current: ViewNode) => {
    for (const child of current.children) {
      visit(child);
      // a subfolder is an entry of its folder, not its content
      if (!(isDirectory(container) && isDirectory(child))) descend(child);
    }
  };
  descend(container);
}

export function label(viewNode: ViewNode): string {
  if (viewNode.kind !== 'leftover') return viewNode.name;
  const reason = viewNode.facts.reason as LeftoverReason;
  const bytes = viewNode.facts.bytes;
  const size = typeof bytes === 'number' ? ` · ${formatBytes(bytes)}` : '';
  return `${LEFTOVER_LABEL[reason] ?? reason} · ${viewNode.name}${size}`;
}

export function lineage(viewNode: ViewNode): Set<ViewNode> {
  const ancestors = new Set<ViewNode>();
  for (
    let current: null | ViewNode = viewNode;
    current;
    current = current.parent
  )
    ancestors.add(current);
  return ancestors;
}

/** What a selection lights: its line from the root and everything inside it. */
export function litBy(selected: ViewNode): Set<ViewNode> {
  const lit = lineage(selected);
  forEachInside(selected, (descendant) => lit.add(descendant));
  return lit;
}

export function walk(
  start: ViewNode,
  visit: (viewNode: ViewNode) => void,
): void {
  visit(start);
  for (const child of start.children) walk(child, visit);
}

export const shortLabel = (viewNode: ViewNode) =>
  label(viewNode).split(' · ')[0];

export function crumbsOf(viewNode: ViewNode): string {
  return [...lineage(viewNode)].reverse().slice(1).map(shortLabel).join(' › ');
}

export function issueText(issue: Issue): string {
  return ISSUE_TEXT[issue.code]?.(issue.detail ?? '') ?? issue.code;
}

const SUMMARY_FACTS = ['description', 'command', 'path', 'source'];

/** One line for the table: the first issue, else what the node is or runs. */
export function summary(viewNode: ViewNode): string {
  if (viewNode.issues.length) return issueText(viewNode.issues[0]);
  for (const key of SUMMARY_FACTS) {
    const value = viewNode.facts[key];
    if (typeof value === 'string' && value) return value.split('\n')[0];
  }
  return '';
}
