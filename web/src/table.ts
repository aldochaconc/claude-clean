// The table: one row per node the server gave columns, in tree order until a
// header is clicked.

import type { Status } from '../../server/src/model.ts';

import { tooltip } from './graph.ts';
import { actions, byId, cssColor, state } from './state.ts';
import {
  type ColumnKey,
  COLUMNS,
  LEFTOVER_LABEL,
  STATUS_LABEL,
  TEXT,
} from './strings.ts';
import { isConfiguration, summary, type ViewNode, walk } from './view-tree.ts';

type RowElement = HTMLTableRowElement & { viewNode?: ViewNode };
type TableRow = Record<ColumnKey, number | string> & { viewNode: ViewNode };

/** Status sort order: what needs a look first. */
const STATUS_ORDER: Status[] = [
  'broken',
  'leftover',
  'active',
  'partial',
  'inactive',
  'info',
  'group',
];
let rows: TableRow[] = [];
let sortKey: ColumnKey = 'index';
let sortDirection = 1;

export function buildRows(): void {
  rows = [];
  walk(state.root, (viewNode) => {
    const row = viewNode.row;
    if (!row) return;
    const type =
      viewNode.kind === 'leftover'
        ? (LEFTOVER_LABEL[
            viewNode.facts.reason as keyof typeof LEFTOVER_LABEL
          ] ?? row.type)
        : row.type;
    rows.push({
      component: row.component,
      dir: row.dir || TEXT.none,
      index: viewNode.index,
      origin: row.origin || TEXT.none,
      plugin: row.plugin || TEXT.none,
      status: STATUS_ORDER.indexOf(viewNode.status),
      summary: summary(viewNode),
      type,
      viewNode,
    });
  });
  const header = byId('table-head');
  header.textContent = '';
  for (const [key, text] of COLUMNS) {
    const cell = document.createElement('th');
    cell.textContent = text;
    cell.onclick = () => {
      sortDirection = sortKey === key ? -sortDirection : 1;
      sortKey = key;
      drawTable();
    };
    header.append(cell);
  }
}

export const configurationRowCount = () =>
  rows.filter((row) => isConfiguration(row.viewNode)).length;

export function drawTable(): void {
  const query = byId<HTMLInputElement>('search').value.toLowerCase();
  const shown = rows.filter(
    (row) => inLens(row.viewNode) && matchesSearch(row, query),
  );
  shown.sort((left, right) => {
    const leftValue = left[sortKey];
    const rightValue = right[sortKey];
    return (
      (leftValue < rightValue ? -1 : leftValue > rightValue ? 1 : 0) *
      sortDirection
    );
  });
  const body = byId('table-body');
  const fragment = document.createDocumentFragment();
  body.textContent = '';
  for (const row of shown) {
    const rowElement = document.createElement('tr') as RowElement;
    rowElement.viewNode = row.viewNode;
    if (row.viewNode.file) rowElement.classList.add('has-file');
    if (row.viewNode === state.selected) rowElement.classList.add('selected');
    rowElement.title = tooltip(row.viewNode);
    for (const [key] of COLUMNS) {
      const cell = document.createElement('td');
      cell.className = key;
      if (key === 'status') {
        const dot = document.createElement('span');
        dot.className = 'dot';
        dot.style.background = cssColor(row.viewNode.status);
        dot.style.marginRight = '5px';
        cell.append(dot, STATUS_LABEL[row.viewNode.status]);
      } else cell.textContent = String(row[key]);
      rowElement.append(cell);
    }
    rowElement.onclick = () => actions.select(row.viewNode);
    rowElement.ondblclick = () => actions.openDetail(row.viewNode);
    fragment.append(rowElement);
  }
  body.append(fragment);
  byId('result-count').textContent = TEXT.rows(shown.length);
}

export function markSelectedRow(): void {
  for (const rowElement of byId('table-body')
    .children as HTMLCollectionOf<RowElement>) {
    rowElement.classList.toggle(
      'selected',
      rowElement.viewNode === state.selected,
    );
  }
}

/** A lens keeps the rows in its state; the records lens keeps the records. */
function inLens(viewNode: ViewNode): boolean {
  if (state.lens.key === 'all') return isConfiguration(viewNode);
  if (state.lens.key === 'records') return viewNode.underRecord;
  return isConfiguration(viewNode) && viewNode.status === state.lens.key;
}

function matchesSearch(row: TableRow, query: string): boolean {
  if (!query) return true;
  const haystack = [
    row.dir,
    row.origin,
    row.plugin,
    row.type,
    row.component,
    row.viewNode.name,
    row.summary,
  ].join(' ');
  return haystack.toLowerCase().includes(query);
}
