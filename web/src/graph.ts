// The graph: one SVG tree, drawn in the same order every time, on a free
// canvas.

import { actions, byId, cssColor, state } from './state.ts';
import { PROVIDED_BY_LABEL, STATUS_MEANING } from './strings.ts';
import { isDirectory, label, litBy, type ViewNode } from './view-tree.ts';

const ROW_HEIGHT = 22;
const COLUMN_WIDTH = 330;
const LEFT_MARGIN = 30;
const TOP_MARGIN = 20;
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 4;
const VIEWPORT_KEY = 'viewport';

/**
 * The graph always draws the same tree in the same order; only records wait for
 * their lens.
 */
export const isDrawn = (viewNode: ViewNode) =>
  state.showRecords || !viewNode.underRecord;

function svgElement<Tag extends keyof SVGElementTagNameMap>(
  tag: Tag,
  attributes: Record<string, number | string> = {},
): SVGElementTagNameMap[Tag] {
  const element = document.createElementNS(SVG_NAMESPACE, tag);
  for (const [name, value] of Object.entries(attributes))
    element.setAttribute(name, String(value));
  return element;
}

const truncate = (text: string, length: number) =>
  text.length > length ? text.slice(0, length - 1) + '…' : text;

export function tooltip(viewNode: ViewNode): string {
  const provided = viewNode.providedBy
    ? ` · ${PROVIDED_BY_LABEL[viewNode.providedBy]}`
    : '';
  return `${label(viewNode)}\n${STATUS_MEANING[viewNode.status]}${provided}`;
}

// Free canvas: one translate+scale on the group that holds the graph, with no
// bounds. The wheel scrolls (Shift: sideways); Ctrl+wheel and a touchpad pinch,
// which browsers report as Ctrl+wheel, zoom at the pointer.
const viewport: { scale: number; x: number; y: number } = {
  scale: 1,
  x: 0,
  y: 40,
  ...JSON.parse(localStorage.getItem(VIEWPORT_KEY) || '{}'),
};

export function applyViewport(): void {
  byId('graph-content')?.setAttribute(
    'transform',
    `translate(${viewport.x},${viewport.y}) scale(${viewport.scale})`,
  );
  byId('zoom-percent').textContent = `${Math.round(viewport.scale * 100)} %`;
  localStorage.setItem(VIEWPORT_KEY, JSON.stringify(viewport));
}

/**
 * Manual zoom stays within 10 %–400 %; Fit may go lower, and the floor then
 * follows it.
 */
export function zoomAt(factor: number, centerX: number, centerY: number): void {
  const scale = Math.min(
    MAX_ZOOM,
    Math.max(Math.min(MIN_ZOOM, viewport.scale), viewport.scale * factor),
  );
  viewport.x = centerX - ((centerX - viewport.x) * scale) / viewport.scale;
  viewport.y = centerY - ((centerY - viewport.y) * scale) / viewport.scale;
  viewport.scale = scale;
  applyViewport();
}

const container = () => byId('graph-viewport');
const containerCenter = (): [number, number] => [
  container().clientWidth / 2,
  container().clientHeight / 2,
];

export function centerOn(viewNode: ViewNode): void {
  viewport.x = container().clientWidth / 2 - viewNode.x * viewport.scale;
  viewport.y = container().clientHeight / 2 - viewNode.y * viewport.scale;
  applyViewport();
}

// An open node sits on the row of its first child, so opening or closing it
// moves only what lies below it: the node and every row above keep their place.
export function drawGraph(): void {
  const svg = byId('graph') as unknown as SVGSVGElement;
  svg.textContent = '';
  let rowCount = 0;
  const drawn: ViewNode[] = [];
  const lit = state.selected ? litBy(state.selected) : state.lens.lit;
  const place = (viewNode: ViewNode) => {
    const children = viewNode.open ? viewNode.children.filter(isDrawn) : [];
    viewNode.visibleChildren = children;
    if (!children.length) viewNode.y = TOP_MARGIN + rowCount++ * ROW_HEIGHT;
    else {
      children.forEach(place);
      viewNode.y = children[0].y;
    }
    viewNode.x = LEFT_MARGIN + viewNode.depth * COLUMN_WIDTH;
    drawn.push(viewNode);
  };
  place(state.root);
  const content = svgElement('g', { id: 'graph-content' });
  const edges = svgElement('g');
  const markers = svgElement('g');
  content.append(edges, markers);
  svg.append(content);
  applyViewport();
  for (const parent of drawn) {
    for (const child of parent.visibleChildren) {
      const middleX = (parent.x + child.x) / 2;
      const start = `M${parent.x},${parent.y}`;
      const controls = `${middleX},${parent.y} ${middleX},${child.y}`;
      const edge = svgElement('path', {
        d: `${start}C${controls} ${child.x},${child.y}`,
      });
      if (lit?.has(child)) edge.classList.add('lit');
      edges.append(edge);
    }
  }
  const background = cssColor('background');
  const groupColor = cssColor('group');
  let selectedHandlers:
    | [
        onClick: (event: MouseEvent) => void,
        onContextMenu: (event: MouseEvent) => void,
      ]
    | null = null;
  for (const viewNode of drawn) {
    const children = viewNode.children.filter(isDrawn);
    const hasChildren = children.length > 0;
    const isOpen = hasChildren && viewNode.visibleChildren.length > 0;
    const statusColor = cssColor(viewNode.status);
    const fill = isOpen ? background : statusColor;
    const marker = isDirectory(viewNode)
      ? svgElement('rect', {
          fill,
          height: 12,
          stroke: groupColor,
          width: 12,
          x: viewNode.x - 6,
          y: viewNode.y - 6,
        })
      : svgElement('circle', {
          cx: viewNode.x,
          cy: viewNode.y,
          fill,
          r: hasChildren ? 5.5 : 4,
          stroke: statusColor,
        });
    // the label stays on the right whether open or not; an open one is cut
    // before its first child
    const text = svgElement('text', { x: viewNode.x + 10, y: viewNode.y + 4 });
    const closedCount = hasChildren && !isOpen ? `  ▸ ${children.length}` : '';
    text.textContent = truncate(
      label(viewNode) + closedCount,
      isOpen ? 40 : 120,
    );
    if (viewNode.file) text.classList.add('has-file');
    if (viewNode.searchHit) text.classList.add('search-hit');
    if (viewNode === state.selected) text.classList.add('selected');
    if (lit?.has(viewNode)) {
      marker.classList.add('lit');
      text.classList.add('lit');
    }
    const title = svgElement('title');
    title.textContent = tooltip(viewNode);
    marker.append(title.cloneNode(true));
    text.append(title);
    const toggleOpen = () => {
      if (!hasChildren) return;
      keepInPlace(viewNode, () => {
        viewNode.open = !viewNode.open;
        drawGraph();
      });
    };
    // the second click of a double click arrives with detail 2: it undoes a
    // toggle the first one made
    const onClick = (event: MouseEvent) => {
      event.stopPropagation();
      if (event.detail === 2) {
        if (state.toggledByFirstClick === viewNode) toggleOpen();
        state.toggledByFirstClick = null;
        actions.openDetail(viewNode);
        return;
      }
      if (event.detail > 2) return;
      state.toggledByFirstClick = null;
      if (viewNode === state.selected) {
        toggleOpen();
        state.toggledByFirstClick = viewNode;
        actions.referenceInChat(viewNode);
      } else actions.select(viewNode);
    };
    const onContextMenu = (event: MouseEvent) => {
      event.preventDefault();
      toggleOpen();
    };
    for (const element of [marker, text] as SVGElement[]) {
      element.addEventListener('click', onClick);
      element.addEventListener('contextmenu', onContextMenu);
    }
    markers.append(marker, text);
    viewNode.labelElement = text;
    if (viewNode === state.selected)
      selectedHandlers = [onClick, onContextMenu];
  }
  // the selected label sits on a filled marker
  const selectedLabel = state.selected?.labelElement;
  if (selectedLabel?.isConnected && selectedHandlers) {
    const box = selectedLabel.getBBox();
    const backdrop = svgElement('rect', {
      class: 'selected-background',
      height: box.height + 2,
      rx: 4,
      width: box.width + 8,
      x: box.x - 4,
      y: box.y - 1,
    });
    backdrop.addEventListener('click', selectedHandlers[0]);
    backdrop.addEventListener('contextmenu', selectedHandlers[1]);
    selectedLabel.before(backdrop);
  }
}

export function fitGraph(): void {
  const bounds = (byId('graph-content') as unknown as SVGGElement).getBBox();
  if (!bounds.width) return;
  const width = container().clientWidth;
  const height = container().clientHeight;
  const scale = Math.min(
    MAX_ZOOM,
    Math.min(width / bounds.width, height / bounds.height) * 0.95,
  );
  viewport.scale = scale;
  viewport.x = (width - bounds.width * scale) / 2 - bounds.x * scale;
  viewport.y = (height - bounds.height * scale) / 2 - bounds.y * scale;
  applyViewport();
}

export function initGraph(): void {
  const area = container();
  let drag: null | {
    moved: boolean;
    startX: number;
    startY: number;
    viewportX: number;
    viewportY: number;
  } = null;
  area.addEventListener('mousedown', (event) => {
    if (
      event.button !== 0 ||
      (event.target as Element).closest('circle,rect,text')
    )
      return;
    drag = {
      moved: false,
      startX: event.clientX,
      startY: event.clientY,
      viewportX: viewport.x,
      viewportY: viewport.y,
    };
    area.style.cursor = 'grabbing';
    event.preventDefault();
  });
  addEventListener('mousemove', (event) => {
    if (!drag) return;
    const deltaX = event.clientX - drag.startX;
    const deltaY = event.clientY - drag.startY;
    if (Math.abs(deltaX) + Math.abs(deltaY) > 3) drag.moved = true;
    viewport.x = drag.viewportX + deltaX;
    viewport.y = drag.viewportY + deltaY;
    applyViewport();
  });
  addEventListener('mouseup', () => {
    if (drag && !drag.moved) actions.clearSelection();
    drag = null;
    area.style.cursor = '';
  });
  area.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault();
      const unit = event.deltaMode ? ROW_HEIGHT : 1;
      const deltaX = event.deltaX * unit;
      const deltaY = event.deltaY * unit;
      if (event.ctrlKey) {
        const areaBox = area.getBoundingClientRect();
        zoomAt(
          Math.exp(-deltaY * 0.002),
          event.clientX - areaBox.left,
          event.clientY - areaBox.top,
        );
      } else if (event.shiftKey) viewport.x -= deltaY || deltaX;
      else {
        viewport.x -= deltaX;
        viewport.y -= deltaY;
      }
      applyViewport();
    },
    { passive: false },
  );
  byId('zoom-in').onclick = () => zoomAt(1.25, ...containerCenter());
  byId('zoom-out').onclick = () => zoomAt(0.8, ...containerCenter());
  byId('zoom-reset').onclick = () =>
    zoomAt(1 / viewport.scale, ...containerCenter());
  byId('zoom-fit').onclick = fitGraph;
  byId('open-level-1').onclick = () => openToLevel(1);
  byId('open-level-2').onclick = () => openToLevel(2);
  byId('open-level-3').onclick = () => openToLevel(3);
  byId('open-all').onclick = openAll;
  byId('open-folders').onclick = openFolders;
}

/**
 * Redraws without moving the node on screen: the node under the pointer stays
 * there.
 */
export function keepInPlace(viewNode: ViewNode, redraw: () => void): void {
  const wasDrawn = !!viewNode.labelElement?.isConnected;
  const { x, y } = viewNode;
  redraw();
  if (wasDrawn && viewNode.labelElement?.isConnected) {
    viewport.x += (x - viewNode.x) * viewport.scale;
    viewport.y += (y - viewNode.y) * viewport.scale;
    applyViewport();
  }
}

export function openAll(): void {
  setOpen(() => true);
  drawGraph();
}

export function openFolders(): void {
  setOpen(
    (viewNode) =>
      !viewNode.parent ||
      isDirectory(viewNode) ||
      viewNode.children.some(isDirectory),
  );
  drawGraph();
}

/**
 * Opens every node above the depth. Levels never close the way to the
 * selection.
 */
export function openToLevel(depth: number): void {
  setOpen((viewNode) => viewNode.depth < depth);
  for (
    let ancestor = state.selected?.parent ?? null;
    ancestor;
    ancestor = ancestor.parent
  )
    ancestor.open = true;
  drawGraph();
}

/**
 * Pans only when the node is out of sight, so a node already in view never
 * moves.
 */
export function reveal(viewNode: ViewNode): void {
  if (!viewNode.labelElement?.isConnected) return;
  const labelBox = viewNode.labelElement.getBoundingClientRect();
  const containerBox = container().getBoundingClientRect();
  const outOfSight =
    labelBox.left < containerBox.left + 10 ||
    labelBox.left > containerBox.right - 160 ||
    labelBox.top < containerBox.top + 80 ||
    labelBox.bottom > containerBox.bottom - 30;
  if (!outOfSight) return;
  viewport.x = containerBox.width * 0.1 - viewNode.x * viewport.scale;
  viewport.y = 130 - viewNode.y * viewport.scale;
  applyViewport();
}

export function zoomByKey(key: string): void {
  if (key === '+' || key === '=') zoomAt(1.25, ...containerCenter());
  else if (key === '-') zoomAt(0.8, ...containerCenter());
  else if (key === '0') zoomAt(1 / viewport.scale, ...containerCenter());
}

function setOpen(decide: (viewNode: ViewNode) => boolean): void {
  const visit = (viewNode: ViewNode) => {
    viewNode.open = decide(viewNode);
    viewNode.children.forEach(visit);
  };
  visit(state.root);
}
