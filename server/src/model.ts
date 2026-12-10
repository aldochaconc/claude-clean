// The contract between the scan and the page. The page imports these types
// only.

export type AgentStatus = 'blocked' | 'done' | 'idle' | 'unknown' | 'working';

export interface ApiError {
  detail?: string;
  error: ErrorCode;
}

export type ChatItem =
  | (ChatItemBase & { event: 'compacted' | 'interrupted'; kind: 'divider' })
  | (ChatItemBase & { from: null | string; kind: 'peer'; text: string })
  | (ChatItemBase & { kind: 'answer'; text: string })
  | (ChatItemBase & {
      kind: 'ask';
      questions: { options: string[]; question: string }[];
    })
  | (ChatItemBase & { kind: 'claude'; text: string })
  | (ChatItemBase & { kind: 'tool'; name: string; text: string })
  | (ChatItemBase & { kind: 'user'; text: string });

export interface ChatPage {
  items: ChatItem[];
  next: number;
  status: AgentStatus | null;
}

export interface ChatRef {
  crumbs: string;
  declaringText: string;
  file: string;
  status: string;
}

export type ErrorCode =
  | 'agent-blocked'
  | 'bad-request'
  | 'empty-message'
  | 'herdr-failed'
  | 'host'
  | 'invalid-json'
  | 'no-pane'
  | 'not-found'
  | 'not-in-tree'
  | 'origin'
  | 'readonly'
  | 'redaction-unresolved'
  | 'scan-failed'
  | 'stale'
  | 'token'
  | 'too-large'
  | 'write-failed';

export type Facts = Record<string, unknown>;

export interface FileInfo {
  /** chezmoi source path, display form, when chezmoi manages the file. */
  chezmoiSource: string;
  content: string;
  display: string;
  editable: boolean;
  /** Nanoseconds as text: a JS number would round them. */
  mtime: string;
  path: string;
  realPath: string;
  realPathDisplay: string;
  reason: null | ReadonlyReason;
  reasonDetail: string;
  redacted: boolean;
}

export type FileRole = 'manifest' | 'script' | 'statusline';

export interface Issue {
  code: IssueCode;
  detail?: string;
}

export type IssueCode =
  | 'cli-error' // detail: error of `claude plugin list`
  | 'import-missing'
  | 'import-repeated'
  | 'invalid-json' // detail: parse error
  | 'marketplace-unregistered'
  // MCP servers declared in settings.json, which Claude Code ignores
  | 'mcp-in-settings'
  | 'missing-file'
  | 'missing-script' // detail: scripts a hook names that do not exist
  | 'not-installed' // enabled in settings, no install
  | 'statusline-missing-script' // detail: same, for statusLine
  | 'update-pending'; // detail: downloaded versions not applied

export type Kind =
  | 'agent'
  | 'command'
  | 'directory'
  | 'file'
  | 'folder'
  | 'group'
  | 'hook'
  | 'leftover'
  | 'lsp'
  | 'marketplace'
  | 'mcp'
  | 'memory'
  | 'plugin'
  | 'root'
  | 'section'
  | 'settings'
  | 'skill';

export type LeftoverReason =
  | 'cache-without-marketplace'
  | 'enabled-not-installed'
  | 'install-without-directory'
  | 'marketplace-without-plugins'
  | 'orphan-plugin-data'
  | 'project-without-directory'
  | 'skill-trash'
  | 'temporary-file'
  | 'unreferenced-version'
  | 'unused-hook-script';

export type ReadonlyReason =
  | 'claude-state'
  | 'managed-by-claude'
  | 'no-write-permission'
  | 'not-utf8'
  | 'outside-home'
  | 'too-large';

export interface Row {
  component: string;
  dir: string;
  origin: string;
  plugin: string;
  type: string;
}

export interface SaveResult {
  backup: string;
  mtime: string;
  ok: true;
}

export type Status =
  'active' | 'broken' | 'group' | 'inactive' | 'info' | 'leftover' | 'partial';

export interface TreeMeta {
  chat: { pane: null | string; transcript: null | string };
  contexts: number;
  errors: string[];
  generatedAt: string;
  seconds: number;
  version: string;
}

export interface TreeNode {
  children?: TreeNode[];
  facts?: Facts;
  /**
   * The file that defines the node, and the text inside it that declares the
   * node.
   */
  file?: { declaringText?: string; path: string };
  issues?: Issue[];
  kind: Kind;
  name: string;
  open?: true;
  /**
   * Present on a fresh install: shipped in the binary or synced from the
   * account.
   */
  providedBy?: 'account' | 'binary';
  /** History or a snapshot, not configuration. */
  record?: true;
  row?: Row;
  /**
   * A second file worth opening: the script a hook runs, a plugin's manifest.
   */
  secondaryFile?: { path: string; role: FileRole };
  status: Status;
}

export interface TreeResponse {
  meta: TreeMeta;
  root: TreeNode;
}

interface ChatItemBase {
  id: null | string;
  timestamp: null | string;
}
