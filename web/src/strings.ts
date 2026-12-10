// Every piece of text the page code writes. Static captions live in index.html.

import type {
  ErrorCode,
  FileRole,
  IssueCode,
  LeftoverReason,
  ReadonlyReason,
  Status,
} from '../../server/src/model.ts';

export function formatBytes(bytes: number): string {
  let size = bytes;
  for (const unit of ['B', 'KB', 'MB', 'GB']) {
    if (size < 1024) return `${Math.round(size)} ${unit}`;
    size /= 1024;
  }
  return `${size.toFixed(1)} TB`;
}

export const STATUS_LABEL: Record<Status, string> = {
  active: 'active',
  broken: 'broken',
  group: 'group',
  inactive: 'inactive',
  info: 'info',
  leftover: 'leftover',
  partial: 'partial',
};

export const STATUS_MEANING: Record<Status, string> = {
  active: 'active in this directory',
  broken: 'broken or inconsistent',
  group: 'group',
  inactive: 'disabled or missing',
  info: 'informational',
  leftover: 'on disk, nothing uses it',
  partial: 'narrowed by a skill override, or pending approval',
};

export const PROVIDED_BY_LABEL: Record<'account' | 'binary', string> = {
  account: 'arrives with the account',
  binary: 'ships with Claude Code',
};

export interface Lens {
  /** CSS color variable, without the leading dashes. */
  color: string;
  glyph: string;
  key: LensKey;
  label: string;
  title: string;
}

export type LensKey =
  'all' | 'broken' | 'inactive' | 'leftover' | 'partial' | 'records';

export const LENSES: Lens[] = [
  {
    color: 'info',
    glyph: '●',
    key: 'all',
    label: 'All',
    title: 'configuration, each item once, where it is defined',
  },
  {
    color: 'broken',
    glyph: '!',
    key: 'broken',
    label: 'Broken',
    title: STATUS_MEANING.broken,
  },
  {
    color: 'partial',
    glyph: '◐',
    key: 'partial',
    label: 'Partial',
    title: STATUS_MEANING.partial,
  },
  {
    color: 'inactive',
    glyph: '○',
    key: 'inactive',
    label: 'Inactive',
    title: STATUS_MEANING.inactive,
  },
  {
    color: 'leftover',
    glyph: '×',
    key: 'leftover',
    label: 'Leftovers',
    title: STATUS_MEANING.leftover,
  },
  {
    color: 'muted',
    glyph: '≡',
    key: 'records',
    label: 'Records',
    title:
      'history and missing files: nothing here changes what a session loads',
  },
];

export const FACT_LABEL: Record<string, string> = {
  active: 'active plugins',
  activeIn: 'active in',
  approval: 'approval',
  bucket: 'bucket',
  bytes: 'size',
  command: 'command',
  components: 'components',
  config: 'config',
  decidedBy: 'decided by',
  decidedIn: 'decided in',
  description: 'description',
  differsFromUser: 'differs from user',
  disabledIn: 'disabled in',
  event: 'event',
  file: 'file',
  installedHere: 'plugins installed here',
  installs: 'installs',
  inUse: 'in use',
  keys: 'keys',
  layer: 'layer',
  layerValues: 'value per layer',
  lines: 'lines',
  linkTarget: 'link target',
  matcher: 'matcher',
  mayBeInUse: 'may be in use',
  modified: 'modified',
  override: 'override',
  ownConfig: 'own config',
  parentMemory: 'parent CLAUDE.md',
  path: 'path',
  preview: 'preview',
  purpose: 'purpose',
  reason: 'reason',
  scope: 'scope',
  skillOverrides: 'skill overrides',
  source: 'source',
  value: 'value',
};

export const ISSUE_TEXT: Record<IssueCode, (detail: string) => string> = {
  'cli-error': (detail) => `claude plugin list failed: ${detail}`,
  'import-missing': () => 'imported file does not exist',
  'import-repeated': () => 'imported earlier, or circular',
  'invalid-json': (detail) => `invalid JSON: ${detail}`,
  'marketplace-unregistered': () => 'not in known_marketplaces.json',
  'mcp-in-settings': () =>
    'settings.json is not an MCP source: claude mcp list ignores it',
  'missing-file': () => 'file does not exist',
  'missing-script': (detail) => `missing script: ${detail}`,
  'not-installed': () => 'enabled in settings, not installed',
  'statusline-missing-script': (detail) =>
    `statusLine script missing: ${detail}`,
  'update-pending': (detail) => `downloaded, not applied: ${detail}`,
};

export const LEFTOVER_LABEL: Record<LeftoverReason, string> = {
  'cache-without-marketplace': 'cache without marketplace',
  'enabled-not-installed': 'enabled, not installed',
  'install-without-directory': 'install for missing directory',
  'marketplace-without-plugins': 'marketplace without plugins',
  'orphan-plugin-data': 'data of uninstalled plugin',
  'project-without-directory': 'project without directory',
  'skill-trash': 'skill trash',
  'temporary-file': 'temporary file',
  'unreferenced-version': 'unreferenced version',
  'unused-hook-script': 'unused hook script',
};

export const PURPOSE_LABEL: Record<string, string> = {
  'machine-mcp': 'machine MCP servers',
  'machine-settings': 'machine settings',
  'org-limits': 'organization limits',
  'org-settings': 'organization settings',
};

export const READONLY_TEXT: Record<ReadonlyReason, (detail: string) => string> =
  {
    'claude-state': () => 'state or policy Claude Code writes',
    'managed-by-claude': () =>
      'Claude Code rewrites it on plugin update or sync',
    'no-write-permission': () => 'no write permission',
    'not-utf8': () => 'not UTF-8 text',
    'outside-home': (detail) => `outside $HOME: ${detail}`,
    'too-large': (detail) =>
      `${formatBytes(Number(detail))}, over the 512 KB limit`,
  };

export const ERROR_TEXT: Record<ErrorCode, string> = {
  'agent-blocked': 'Claude is waiting for an answer in the terminal',
  'bad-request': 'malformed request',
  'empty-message': 'empty or too long',
  'herdr-failed': 'herdr failed',
  host: 'host not allowed',
  'invalid-json': 'invalid JSON',
  'no-pane': 'no herdr pane: start with --pane',
  'not-found': 'not found',
  'not-in-tree': 'file not in the tree: rescan',
  origin: 'origin not allowed',
  readonly: 'read-only',
  'redaction-unresolved': 'a <redacted> marker has no stored value',
  'scan-failed': 'scan failed',
  stale: 'the file changed on disk since it was opened: reopen it',
  token: 'invalid token: reload the page',
  'too-large': 'too large',
  'write-failed': 'write failed',
};

export type ColumnKey =
  | 'component'
  | 'dir'
  | 'index'
  | 'origin'
  | 'plugin'
  | 'status'
  | 'summary'
  | 'type';

/** Table columns, in display order. */
export const COLUMNS: [key: ColumnKey, label: string][] = [
  ['index', '#'],
  ['dir', 'path'],
  ['origin', 'origin'],
  ['plugin', 'plugin'],
  ['type', 'type'],
  ['component', 'component'],
  ['status', 'status'],
  ['summary', 'summary'],
];

export const FILE_ROLE_LABEL: Record<FileRole, string> = {
  manifest: 'manifest',
  script: 'script',
  statusline: 'statusLine script',
};

export const TEXT = {
  // chat
  actions: (count: number) => (count === 1 ? '1 action' : `${count} actions`),
  anotherSession: 'another session',
  answerInTerminal: 'answered in the terminal',
  answers: 'answers',
  blocked: (path: string) =>
    `unsaved changes in ${path}: Save or Discard first`,
  blockedAgent: 'Claude is waiting for an answer in the terminal.',
  cannotOpen: (reason: string) => `cannot open: ${reason}`,
  chatTitle: (pane: string, transcript: string) =>
    ` · chat: pane ${pane}, ${transcript}`,
  chezmoi: (source: string) =>
    `managed by chezmoi · source ${source} · ` +
    'chezmoi apply overwrites this file',
  children: (count: number) => `${count} children`,
  clean: 'no changes',
  cliErrors: (errors: string) => ` · CLI errors: ${errors}`,
  compacted: 'context compacted',
  definition: 'definition',
  detail: 'Detail',
  editable: 'editable · written only on Save',
  herdrSilent: (pane: string) => `herdr does not answer for pane ${pane}.`,
  interrupted: 'interrupted',
  issue: 'issue',
  // editor
  link: (target: string) => `link → ${target}`,
  no: 'no',
  none: '—',
  noPane: 'No herdr pane. Start with --pane, or from a Claude Code session.',
  noTranscript:
    'No session transcript. ' +
    'Start with --transcript, or from a Claude Code session.',
  notSaved: (reason: string) => `not saved: ${reason}`,
  notSent: (reason: string) => `not sent: ${reason}`,
  ownItems: (count: number) => `${count} own items`,
  readonly: (reason: string) => `read-only: ${reason}`,
  readOnly: 'read-only',
  redacted:
    'secrets redacted · ' +
    'each <redacted> keeps its stored value on save · ' +
    'rewritten with 2-space indent',
  restarted: 'The server restarted. Reload the page.',
  results: (count: number) => `${count} results`,
  rows: (count: number) => `${count} rows`,
  saved: (time: string, backup: string) =>
    `saved ${time} · backup ${backup} · rescan to see the effect`,
  scanFailed: 'Scan failed',
  scanSummary: (time: string, seconds: number, directories: number) =>
    `${time} · ${seconds} s · ${directories} directories`,
  scanTitle: (generatedAt: string) =>
    `generated ${generatedAt} · secrets redacted`,
  treePath: 'tree path',
  unsaved: 'unsaved changes',
  userLayer: 'user layer',
  yes: 'yes',
};
