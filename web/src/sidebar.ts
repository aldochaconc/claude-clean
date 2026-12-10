// Sidebar: lenses, places, search and legend; and the breadcrumbs above the
// graph.

import type { Status } from '../../server/src/model.ts';

import { centerOn, drawGraph, isDrawn, reveal } from './graph.ts';
import { actions, byId, cssColor, state } from './state.ts';
import { LENSES, type LensKey, STATUS_MEANING, TEXT } from './strings.ts';
import { configurationRowCount, drawTable } from './table.ts';
import {
  isConfiguration,
  isDirectory,
  lineage,
  shortLabel,
  type ViewNode,
  walk,
} from './view-tree.ts';

type PlaceButton = HTMLButtonElement & { viewNode?: ViewNode };

const LEGEND_STATUSES: Status[] = [
  'active',
  'partial',
  'inactive',
  'broken',
  'leftover',
  'info',
];

export const redraw = () =>
  state.view === 'table' ? drawTable() : drawGraph();

/**
 * The topmost nodes that pass the test; what lies under a match belongs to it.
 */
function topMatches(test: (viewNode: ViewNode) => boolean): ViewNode[] {
  const matches: ViewNode[] = [];
  const visit = (viewNode: ViewNode) => {
    if (test(viewNode)) matches.push(viewNode);
    else viewNode.children.forEach(visit);
  };
  visit(state.root);
  return matches;
}

const lensMatches = new Map<LensKey, ViewNode[]>();

export function buildLegend(): void {
  const container = byId('legend');
  container.textContent = '';
  for (const status of LEGEND_STATUSES) {
    const row = document.createElement('div');
    row.className = 'legend-row';
    const dot = document.createElement('span');
    dot.className = 'dot';
    dot.style.background = cssColor(status);
    row.append(dot, STATUS_MEANING[status]);
    container.append(row);
  }
}

export function buildLenses(onSelectionCleared: () => void): void {
  const container = byId('lenses');
  container.textContent = '';
  for (const lens of LENSES) {
    const test =
      lens.key === 'records'
        ? (viewNode: ViewNode) => viewNode.record
        : (viewNode: ViewNode) =>
            isConfiguration(viewNode) && viewNode.status === lens.key;
    const matches = lens.key === 'all' ? [] : topMatches(test);
    lensMatches.set(lens.key, matches);
    const count = lens.key === 'all' ? configurationRowCount() : matches.length;
    const button = document.createElement('button');
    button.className = 'lens';
    if (lens.key === state.lens.key) button.classList.add('selected');
    if (!count) button.classList.add('zero-count');
    button.dataset.lens = lens.key;
    button.title = lens.title;
    button.style.setProperty('--lens-color', `var(--${lens.color})`);
    button.append(
      span('lens-glyph', lens.glyph),
      span('lens-count', String(count)),
      span('lens-label', lens.label),
    );
    button.onclick = () => setLens(lens.key, onSelectionCleared);
    container.append(button);
  }
}

export function buildPlaces(): void {
  const container = byId('places');
  container.textContent = '';
  walk(state.root, (viewNode) => {
    if (viewNode.kind !== 'directory' || !viewNode.row) return;
    const path = viewNode.row.dir;
    const lastSlash = path.lastIndexOf('/');
    const ownItems = ownItemCount(viewNode);
    const isHome = path === '$HOME';
    const button = document.createElement('button') as PlaceButton;
    button.className = 'place';
    button.viewNode = viewNode;
    button.append(
      span('place-name', isHome ? '$HOME' : path.slice(lastSlash + 1)),
      span('place-count', ownItems ? String(ownItems) : TEXT.none),
      span('place-parent', isHome ? TEXT.userLayer : path.slice(0, lastSlash)),
    );
    button.title = `${path} · ${TEXT.ownItems(ownItems)}`;
    button.onclick = () => actions.select(viewNode);
    container.append(button);
  });
}

/**
 * Where the selection lives: the folder on disk that holds it, then the way
 * down inside that folder.
 */
export function drawBreadcrumbs(): void {
  const container = byId('breadcrumbs');
  container.textContent = '';
  if (!state.selected) return;
  const path = [...lineage(state.selected)].reverse().slice(1);
  let diskIndex = -1;
  path.forEach((viewNode, index) => {
    if (viewNode.kind === 'directory' && viewNode.row) diskIndex = index;
  });
  const addCrumb = (text: string, target: ViewNode, className?: string) => {
    if (container.children.length) container.append(span('separator', '›'));
    const button = document.createElement('button');
    button.textContent = text;
    if (className) button.className = className;
    button.title = target.name;
    button.onclick = () => actions.select(target);
    container.append(button);
  };
  if (diskIndex >= 0)
    addCrumb(path[diskIndex].row!.dir, path[diskIndex], 'disk');
  for (const viewNode of path.slice(diskIndex + 1))
    addCrumb(shortLabel(viewNode), viewNode);
}

export function initSearch(): void {
  const input = byId<HTMLInputElement>('search');
  input.oninput = () => {
    if (state.view === 'table') drawTable();
  };
  input.onkeydown = (event) => {
    if (event.key !== 'Enter' || state.view !== 'graph') return;
    const query = input.value.toLowerCase();
    const hits: ViewNode[] = [];
    walk(state.root, (viewNode) => {
      const matches =
        viewNode.name.toLowerCase().includes(query) ||
        JSON.stringify(viewNode.facts).toLowerCase().includes(query);
      viewNode.searchHit = !!query && matches;
      if (viewNode.searchHit && isDrawn(viewNode)) hits.push(viewNode);
    });
    for (const hit of hits)
      for (let ancestor = hit.parent; ancestor; ancestor = ancestor.parent)
        ancestor.open = true;
    byId('result-count').textContent = query ? TEXT.results(hits.length) : '';
    drawGraph();
    if (hits[0]?.labelElement?.isConnected) centerOn(hits[0]);
  };
}

export function markSelectedPlace(): void {
  for (const button of document.querySelectorAll<PlaceButton>('.place'))
    button.classList.toggle('selected', button.viewNode === state.selected);
}

/**
 * Lenses light what needs a look where it is: the tree keeps its shape and
 * order, only the way to each match opens.
 */
export function setLens(key: LensKey, onSelectionCleared: () => void): void {
  state.showRecords = key === 'records';
  if (key === 'all') state.lens = { key, lit: null };
  else {
    const lit = new Set<ViewNode>();
    for (const match of lensMatches.get(key) ?? []) {
      for (
        let ancestor: null | ViewNode = match;
        ancestor;
        ancestor = ancestor.parent
      ) {
        lit.add(ancestor);
        if (ancestor !== match) ancestor.open = true;
      }
      const lightContents = (current: ViewNode) => {
        for (const child of current.children) {
          if (key === 'records' || isConfiguration(child)) {
            lit.add(child);
            lightContents(child);
          }
        }
      };
      lightContents(match);
    }
    state.lens = { key, lit };
  }
  if (state.selected) {
    state.selected = null;
    onSelectionCleared();
  }
  for (const button of document.querySelectorAll<HTMLElement>('.lens'))
    button.classList.toggle('selected', button.dataset.lens === key);
  redraw();
  const firstMatch = lensMatches.get(key)?.[0];
  if (state.view === 'graph' && firstMatch) reveal(firstMatch);
}

/**
 * What a directory adds itself, outside what every session gets from $HOME and
 * System.
 */
function ownItemCount(directory: ViewNode): number {
  let count = 0;
  const visit = (current: ViewNode) => {
    for (const child of current.children) {
      if (isDirectory(child) || !isConfiguration(child)) continue;
      if (child.row) count++;
      visit(child);
    }
  };
  visit(directory);
  return count;
}

function span(className: string, text: string): HTMLSpanElement {
  const element = document.createElement('span');
  element.className = className;
  element.textContent = text;
  return element;
}
