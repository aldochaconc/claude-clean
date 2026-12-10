import type { TreeResponse } from '../../server/src/model.ts';

import { failureText, getJson } from './api.ts';
import {
  initChat,
  onChatShown,
  referenceInChat,
  setReference,
} from './chat.ts';
import {
  centerOn,
  drawGraph,
  initGraph,
  keepInPlace,
  reveal,
  zoomByKey,
} from './graph.ts';
import {
  initPanel,
  isDetailShown,
  openPanel,
  panelWasClosed,
  refuseUnsaved,
  setTab,
  showNode,
  wouldLoseEdits,
} from './panel.ts';
import {
  buildLegend,
  buildLenses,
  buildPlaces,
  drawBreadcrumbs,
  initSearch,
  markSelectedPlace,
  redraw,
} from './sidebar.ts';
import { actions, byId, state, type View } from './state.ts';
import { TEXT } from './strings.ts';
import { buildRows, markSelectedRow } from './table.ts';
import {
  forEachInside,
  isDirectory,
  prepare,
  type ViewNode,
} from './view-tree.ts';

const MIN_PANEL_WIDTH_PX = 180;
const MAX_PANEL_WIDTH_FRACTION = 0.75;

state.token =
  document.querySelector<HTMLMetaElement>('meta[name="token"]')?.content ?? '';

function clearSelection(): void {
  if (!state.selected) return;
  state.selected = null;
  setReference(null);
  markSelectedPlace();
  drawBreadcrumbs();
  if (state.view === 'graph') drawGraph();
  else markSelectedRow();
}

function openDetail(viewNode: ViewNode): void {
  if (wouldLoseEdits(viewNode)) return refuseUnsaved();
  void showNode(viewNode);
}

/**
 * A click selects; with the chat in view the node becomes the message's
 * reference.
 */
function select(viewNode: ViewNode): void {
  const detailShown = isDetailShown();
  if (detailShown && wouldLoseEdits(viewNode)) return refuseUnsaved();
  state.selected = viewNode;
  for (let ancestor = viewNode.parent; ancestor; ancestor = ancestor.parent)
    ancestor.open = true;
  viewNode.open = true;
  forEachInside(viewNode, (descendant) => {
    // what it holds opens; a subfolder stays as it was
    if (!(isDirectory(viewNode) && isDirectory(descendant)))
      descendant.open = true;
  });
  markSelectedPlace();
  drawBreadcrumbs();
  if (state.view === 'graph') {
    keepInPlace(viewNode, drawGraph);
    reveal(viewNode);
  } else {
    markSelectedRow();
    state.centerOnReturn = viewNode;
  }
  if (detailShown) void showNode(viewNode);
  else referenceInChat(viewNode);
}

Object.assign(actions, { clearSelection, openDetail, referenceInChat, select });

const LEVEL_BUTTONS = [
  'open-folders',
  'open-level-1',
  'open-level-2',
  'open-level-3',
  'open-all',
];

/**
 * Splitters: drag a border to resize the sidebar or the panel; the width
 * survives a reload.
 */
function initSplitters(): void {
  for (const splitter of document.querySelectorAll<HTMLElement>('.splitter')) {
    const target = splitter.dataset.target!;
    const resized = byId(target);
    const direction = target === 'sidebar' ? 1 : -1;
    const storageKey = `width-${target}`;
    const savedWidth = localStorage.getItem(storageKey);
    if (savedWidth) resized.style.width = savedWidth;
    splitter.onmousedown = (event) => {
      event.preventDefault();
      const startX = event.clientX;
      const startWidth = resized.offsetWidth;
      splitter.classList.add('dragging');
      const onMove = (moveEvent: MouseEvent) => {
        const width = startWidth + direction * (moveEvent.clientX - startX);
        const maxWidth = innerWidth * MAX_PANEL_WIDTH_FRACTION;
        const clamped = Math.min(maxWidth, width);
        resized.style.width = `${Math.max(MIN_PANEL_WIDTH_PX, clamped)}px`;
      };
      const onUp = () => {
        removeEventListener('mousemove', onMove);
        removeEventListener('mouseup', onUp);
        splitter.classList.remove('dragging');
        localStorage.setItem(storageKey, resized.style.width);
      };
      addEventListener('mousemove', onMove);
      addEventListener('mouseup', onUp);
    };
  }
}

async function loadTree(): Promise<void> {
  const fresh = new URLSearchParams(location.search).get('fresh') === '1';
  let tree: TreeResponse;
  try {
    tree = await getJson<TreeResponse>(`/api/tree${fresh ? '?fresh=1' : ''}`);
  } catch (error) {
    byId('scan-meta').textContent = TEXT.scanFailed;
    byId('failure').hidden = false;
    byId('failure').textContent = failureText(error);
    return;
  }
  if (fresh) history.replaceState(null, '', '/');
  state.root = prepare(tree.root);
  state.meta = tree.meta;
  const generatedAt = new Date(tree.meta.generatedAt);
  const cliErrors = tree.meta.errors.length
    ? TEXT.cliErrors(tree.meta.errors.join('; '))
    : '';
  const chatSource = tree.meta.chat.transcript
    ? TEXT.chatTitle(
        tree.meta.chat.pane ?? TEXT.none,
        tree.meta.chat.transcript,
      )
    : '';
  byId('title').textContent = tree.root.name;
  byId('scan-meta').textContent =
    TEXT.scanSummary(
      generatedAt.toLocaleTimeString(),
      tree.meta.seconds,
      tree.meta.contexts,
    ) + cliErrors;
  byId('scan-meta').title =
    TEXT.scanTitle(generatedAt.toLocaleString()) + chatSource;
  const onSelectionCleared = () => {
    setReference(null);
    markSelectedPlace();
    drawBreadcrumbs();
  };
  buildRows();
  buildLenses(onSelectionCleared);
  buildPlaces();
  buildLegend();
  initSearch();
  initGraph();
  drawBreadcrumbs();
  drawGraph();
  initChat();
}

function onKeyDown(event: KeyboardEvent): void {
  if (/^(TEXTAREA|INPUT)$/.test((event.target as HTMLElement).tagName)) return;
  if (event.key === 'Escape')
    return isDetailShown() ? setTab('chat') : clearSelection();
  if (state.view !== 'graph' || event.ctrlKey || event.metaKey || event.altKey)
    return;
  zoomByKey(event.key);
}

function setView(view: View): void {
  state.view = view;
  const isTable = view === 'table';
  byId('graph-viewport').style.display = isTable ? 'none' : '';
  byId('table-viewport').style.display = isTable ? 'block' : 'none';
  byId('view-graph').classList.toggle('selected', !isTable);
  byId('view-table').classList.toggle('selected', isTable);
  for (const id of LEVEL_BUTTONS)
    byId<HTMLButtonElement>(id).disabled = isTable;
  byId('zoom').style.display = isTable ? 'none' : '';
  byId('result-count').textContent = '';
  redraw();
  if (!isTable && state.centerOnReturn) {
    centerOn(state.centerOnReturn);
    state.centerOnReturn = null;
  }
}

initPanel(onChatShown);
initSplitters();
byId('view-graph').onclick = () => setView('graph');
byId('view-table').onclick = () => setView('table');
byId('rescan').onclick = () => location.assign('/');
byId('rescan-cli').onclick = () => location.assign('/?fresh=1');
addEventListener('keydown', onKeyDown);
if (panelWasClosed()) byId('open-panel').hidden = false;
else openPanel('chat');
void loadTree();
