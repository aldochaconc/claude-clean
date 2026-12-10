// Panel: two tabs. Chat is its home; Detail shows the selected node and the
// file that defines it, opened at the text that declares it. Edits stay local
// until Save. An action that would replace them is refused.

import type { FileInfo, SaveResult } from '../../server/src/model.ts';

import { failureText, getJson, postJson } from './api.ts';
import { byId, cssColor, state } from './state.ts';
import {
  FACT_LABEL,
  FILE_ROLE_LABEL,
  formatBytes,
  LEFTOVER_LABEL,
  PROVIDED_BY_LABEL,
  PURPOSE_LABEL,
  READONLY_TEXT,
  STATUS_MEANING,
  TEXT,
} from './strings.ts';
import { crumbsOf, issueText, label, type ViewNode } from './view-tree.ts';

export type Tab = 'chat' | 'detail';
type OpenFile = FileInfo & { error: string; message: string; original: string };

const PANEL_OPEN_KEY = 'panel-open';
const DETAIL_FOLDED_KEY = 'detail-folded';
const SEARCH_PREFIX_LENGTH = 40;

let openFile: null | OpenFile = null;
let shownNode: null | ViewNode = null;
let loadSequence = 0;
let currentTab: Tab = 'chat';
let onChatShown = () => {};

const editor = () => byId<HTMLTextAreaElement>('editor');
export const activeTab = () => currentTab;
export const hasUnsavedEdits = () =>
  !!openFile && openFile.editable && editor().value !== openFile.original;
export const isPanelOpen = () => !byId('panel').hidden;
export const isDetailShown = () => isPanelOpen() && currentTab === 'detail';
/** Showing the node would replace a file that has unsaved edits. */
export const wouldLoseEdits = (viewNode: ViewNode) =>
  !!viewNode.file && hasUnsavedEdits() && openFile!.path !== viewNode.file.path;

export function closePanel(): void {
  if (hasUnsavedEdits()) return refuseUnsaved();
  openFile = null;
  shownNode = null;
  byId('detail-pane').classList.add('empty');
  byId('panel').hidden = true;
  byId('panel-splitter').hidden = true;
  byId('open-panel').hidden = false;
  localStorage.setItem(PANEL_OPEN_KEY, '0');
}

export function openPanel(tab: Tab, syncSelection = true): void {
  byId('panel').hidden = false;
  byId('panel-splitter').hidden = false;
  byId('open-panel').hidden = true;
  localStorage.setItem(PANEL_OPEN_KEY, '1');
  setTab(tab, syncSelection);
}

/**
 * Refuses an action that would drop unsaved edits; the editor bar names the
 * file and the way out.
 */
export function refuseUnsaved(): void {
  if (!openFile) return;
  if (currentTab !== 'detail') showTab('detail');
  openFile.error = TEXT.blocked(openFile.display);
  updateEditorStatus();
  const status = byId('editor-status');
  status.classList.remove('flash');
  void status.offsetWidth; // restarts the animation
  status.classList.add('flash');
}

/**
 * Switches tab; Detail first follows the selection unless syncSelection is
 * false.
 */
export function setTab(tab: Tab, syncSelection = true): void {
  if (
    tab === 'detail' &&
    syncSelection &&
    state.selected &&
    shownNode !== state.selected
  ) {
    if (wouldLoseEdits(state.selected)) return refuseUnsaved();
    void showNode(state.selected);
    return;
  }
  showTab(tab);
}

function showTab(tab: Tab): void {
  currentTab = tab;
  byId('chat-pane').hidden = tab !== 'chat';
  byId('detail-pane').hidden = tab !== 'detail';
  byId('tab-chat').classList.toggle('selected', tab === 'chat');
  byId('tab-detail').classList.toggle('selected', tab === 'detail');
  if (tab === 'chat') onChatShown();
}

function updateEditorStatus(): void {
  const unsaved = hasUnsavedEdits();
  const status = byId('editor-status');
  byId<HTMLButtonElement>('save').disabled = !unsaved;
  byId<HTMLButtonElement>('discard').disabled = !unsaved;
  status.className = openFile?.error ? 'error' : unsaved ? 'unsaved' : '';
  if (!openFile) status.textContent = '';
  else if (openFile.error) status.textContent = openFile.error;
  else if (unsaved) status.textContent = TEXT.unsaved;
  else
    status.textContent =
      openFile.message || (openFile.editable ? TEXT.clean : TEXT.readOnly);
}

export const panelWasClosed = () =>
  localStorage.getItem(PANEL_OPEN_KEY) === '0';

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const asLine = (value: unknown) =>
  typeof value === 'string' ? value : JSON.stringify(value);

export function initPanel(chatShown: () => void): void {
  onChatShown = chatShown;
  byId('detail-toggle').onclick = () =>
    setDetailFolded(!byId('detail-section').classList.contains('folded'));
  setDetailFolded(!!localStorage.getItem(DETAIL_FOLDED_KEY));
  byId('secondary-file').onclick = () => {
    const file = shownNode?.file;
    const secondary = shownNode?.secondaryFile;
    if (!file || !secondary || !openFile) return;
    if (hasUnsavedEdits()) return refuseUnsaved();
    const target =
      openFile.path === secondary.path ? file.path : secondary.path;
    void loadFile(
      target,
      target === file.path ? file.declaringText : undefined,
    );
  };
  editor().oninput = () => {
    if (openFile) openFile.error = '';
    updateEditorStatus();
  };
  editor().onkeydown = (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 's') {
      event.preventDefault();
      void save();
    } else if (event.key === 'Tab' && !editor().readOnly) {
      event.preventDefault();
      editor().setRangeText(
        '  ',
        editor().selectionStart,
        editor().selectionEnd,
        'end',
      );
      updateEditorStatus();
    }
  };
  byId('save').onclick = () => void save();
  byId('discard').onclick = () => {
    if (!openFile) return;
    editor().value = openFile.original;
    openFile.error = '';
    updateEditorStatus();
  };
  byId('close-panel').onclick = closePanel;
  byId('tab-chat').onclick = () => setTab('chat');
  byId('tab-detail').onclick = () => setTab('detail');
  byId('open-panel').onclick = () => openPanel('chat');
  addEventListener('beforeunload', (event) => {
    if (hasUnsavedEdits()) event.preventDefault();
  });
}

export async function showNode(viewNode: ViewNode): Promise<void> {
  shownNode = viewNode;
  openPanel('detail', false);
  byId('detail-pane').classList.remove('empty');
  byId('detail-title').textContent = label(viewNode);
  const tags = byId('detail-tags');
  tags.textContent = '';
  const addTag = (text: string, dotColor?: string) => {
    const tag = document.createElement('span');
    if (dotColor) {
      const dot = document.createElement('span');
      dot.className = 'dot';
      dot.style.cssText = `background:${dotColor};margin-right:4px`;
      tag.append(dot);
    }
    tag.append(text);
    tags.append(tag);
  };
  addTag(STATUS_MEANING[viewNode.status], cssColor(viewNode.status));
  if (viewNode.providedBy) addTag(PROVIDED_BY_LABEL[viewNode.providedBy]);
  if (viewNode.children.length) addTag(TEXT.children(viewNode.children.length));
  renderFacts(viewNode);
  byId('panel').classList.toggle('no-file', !viewNode.file);
  if (viewNode.file)
    await loadFile(viewNode.file.path, viewNode.file.declaringText);
}

function addNote(className: string, text: string): void {
  const note = document.createElement('div');
  note.className = className;
  note.textContent = text;
  byId('file-notes').append(note);
}

function factValue(key: string, value: unknown): Node | string {
  if (key === 'config' || key === 'preview') {
    const pre = document.createElement('pre');
    pre.textContent =
      key === 'config' ? JSON.stringify(value, null, 2) : String(value);
    return pre;
  }
  if (key === 'bytes' && typeof value === 'number') return formatBytes(value);
  if (key === 'reason')
    return (
      LEFTOVER_LABEL[value as keyof typeof LEFTOVER_LABEL] ?? String(value)
    );
  if (key === 'purpose') return PURPOSE_LABEL[String(value)] ?? String(value);
  if (key === 'activeIn' && Array.isArray(value))
    return [`${value.length}/${state.meta.contexts}`, ...value].join('\n');
  if (key === 'override' && isObject(value))
    return `${String(value.value)} · ${String(value.layer)}`;
  if (typeof value === 'boolean') return value ? TEXT.yes : TEXT.no;
  if (value === null) return TEXT.none;
  if (Array.isArray(value))
    return value.length ? value.map(asLine).join('\n') : TEXT.none;
  if (isObject(value)) {
    const entries = Object.entries(value);
    return entries.length
      ? entries.map(([name, inner]) => `${name}: ${asLine(inner)}`).join('\n')
      : TEXT.none;
  }
  return String(value);
}

async function loadFile(path: string, declaringText?: string): Promise<void> {
  const sequence = ++loadSequence;
  if (!openFile || openFile.path !== path) {
    let info: FileInfo;
    try {
      info = await getJson<FileInfo>(
        `/api/file?path=${encodeURIComponent(path)}`,
      );
    } catch (error) {
      if (sequence !== loadSequence) return;
      openFile = null;
      byId('file-path').textContent = path;
      byId('file-notes').textContent = '';
      addNote('error', TEXT.cannotOpen(failureText(error)));
      editor().value = '';
      editor().readOnly = true;
      byId('secondary-file').hidden = true;
      updateEditorStatus();
      return;
    }
    // A later selection already asked for another file.
    if (sequence !== loadSequence) return;
    openFile = { ...info, error: '', message: '', original: info.content };
    byId('file-notes').textContent = '';
    if (info.realPath !== info.path)
      addNote('', TEXT.link(info.realPathDisplay));
    const readonlyReason = info.reason
      ? READONLY_TEXT[info.reason](info.reasonDetail)
      : '';
    addNote(
      info.editable ? 'editable-note' : 'readonly-note',
      info.editable ? TEXT.editable : TEXT.readonly(readonlyReason),
    );
    if (info.redacted) addNote('readonly-note', TEXT.redacted);
    if (info.chezmoiSource)
      addNote('readonly-note', TEXT.chezmoi(info.chezmoiSource));
    editor().value = info.content;
    editor().readOnly = !info.editable;
  }
  byId('file-path').textContent = openFile.display;
  const secondary = shownNode?.secondaryFile;
  const otherPath = secondary
    ? openFile.path === secondary.path
      ? shownNode?.file?.path
      : secondary.path
    : undefined;
  const otherButton = byId('secondary-file');
  otherButton.hidden = !otherPath;
  if (otherPath && secondary) {
    const caption =
      otherPath === secondary.path
        ? FILE_ROLE_LABEL[secondary.role]
        : TEXT.definition;
    otherButton.textContent = `${caption}: ${otherPath.split('/').pop()}`;
  }
  selectDeclaringText(declaringText);
  updateEditorStatus();
}

function renderFacts(viewNode: ViewNode): void {
  const container = byId('detail-facts');
  container.textContent = '';
  const list = document.createElement('dl');
  const addEntry = (term: string, value: Node | string, className?: string) => {
    const termElement = document.createElement('dt');
    termElement.textContent = term;
    const valueElement = document.createElement('dd');
    if (className) valueElement.className = className;
    valueElement.append(value);
    list.append(termElement, valueElement);
  };
  addEntry(TEXT.treePath, crumbsOf(viewNode));
  if (viewNode.row?.origin) addEntry('origin', viewNode.row.origin);
  if (viewNode.row?.plugin) addEntry('plugin', viewNode.row.plugin);
  for (const issue of viewNode.issues)
    addEntry(TEXT.issue, issueText(issue), 'issue');
  for (const [key, value] of Object.entries(viewNode.facts)) {
    if (value === undefined || value === '') continue;
    addEntry(FACT_LABEL[key] ?? key, factValue(key, value));
  }
  container.append(list);
  container.scrollTop = 0;
}

async function save(): Promise<void> {
  if (!openFile || !hasUnsavedEdits()) return;
  byId<HTMLButtonElement>('save').disabled = true;
  try {
    const result = await postJson<SaveResult>('/api/save', {
      content: editor().value,
      mtime: openFile.mtime,
      path: openFile.path,
    });
    openFile.original = editor().value;
    openFile.mtime = result.mtime;
    openFile.error = '';
    openFile.message = TEXT.saved(
      new Date().toLocaleTimeString(),
      result.backup,
    );
  } catch (error) {
    openFile.error = TEXT.notSaved(failureText(error));
  }
  updateEditorStatus();
}

/**
 * Selects the first occurrence of the declaring text and scrolls it near the
 * top of the editor.
 */
function selectDeclaringText(declaringText?: string): void {
  const textarea = editor();
  let start = -1;
  let length = 0;
  if (declaringText) {
    start = textarea.value.indexOf(declaringText);
    length = declaringText.length;
    if (start < 0 && declaringText.length > SEARCH_PREFIX_LENGTH) {
      start = textarea.value.indexOf(
        declaringText.slice(0, SEARCH_PREFIX_LENGTH),
      );
      length = SEARCH_PREFIX_LENGTH;
    }
  }
  if (start < 0) {
    textarea.scrollTop = 0;
    return;
  }
  textarea.focus({ preventScroll: true });
  textarea.setSelectionRange(start, start + length);
  const line = textarea.value.slice(0, start).split('\n').length - 1;
  const lineHeight = parseFloat(getComputedStyle(textarea).lineHeight) || 18;
  textarea.scrollTop = Math.max(0, (line - 4) * lineHeight);
}

function setDetailFolded(folded: boolean): void {
  byId('detail-section').classList.toggle('folded', folded);
  byId('detail-toggle').textContent = `${folded ? '▸' : '▾'} ${TEXT.detail}`;
  localStorage.setItem(DETAIL_FOLDED_KEY, folded ? '1' : '');
}
