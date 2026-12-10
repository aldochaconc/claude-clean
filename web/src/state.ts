import type { TreeMeta } from '../../server/src/model.ts';
import type { LensKey } from './strings.ts';
import type { ViewNode } from './view-tree.ts';

export type View = 'graph' | 'table';

export const state = {
  /** a row picked in the table, centered when the graph returns */
  centerOnReturn: null as null | ViewNode,
  lens: { key: 'all' as LensKey, lit: null as null | Set<ViewNode> },
  meta: null as unknown as TreeMeta,
  root: null as unknown as ViewNode,
  selected: null as null | ViewNode,
  showRecords: false,
  /**
   * the node a first click opened or closed, undone if that click turns into a
   * double click
   */
  toggledByFirstClick: null as null | ViewNode,
  token: '',
  view: 'graph' as View,
};

/** Cross-module actions, assigned by main.ts. */
export const actions = {
  clearSelection: (): void => {},
  openDetail: (_viewNode: ViewNode): void => {},
  referenceInChat: (_viewNode: ViewNode): void => {},
  select: (_viewNode: ViewNode): void => {},
};

export const byId = <Element extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as Element;

const cssColors = new Map<string, string>();

/** The value of a CSS color variable: --active, --background, --muted… */
export function cssColor(name: string): string {
  let value = cssColors.get(name);
  if (value === undefined) {
    value = getComputedStyle(document.documentElement)
      .getPropertyValue(`--${name}`)
      .trim();
    cssColors.set(name, value);
  }
  return value;
}
