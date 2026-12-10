// The page's chat is a Claude Code session. What it shows is read from the
// session transcript; what it sends is typed into the session's herdr pane, as
// if typed in the terminal.

import {
  closeSync,
  fstatSync,
  openSync,
  readdirSync,
  readSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';

import type { AgentStatus, ApiError, ChatItem, ChatRef } from './model.ts';

import { run } from './env.ts';
import {
  asArray,
  asString,
  displayPath,
  errorText,
  isRecord,
  readText,
} from './util.ts';

// Read back on the first request, widened until the person speaks.
const TAIL_WINDOWS_MB = [4, 16, 64];
// Most bytes read per request.
const READ_STEP_BYTES = 16 * 1024 * 1024;
const NEWLINE = 0x0a;
const MAX_ITEMS = 300;
const STATUS_CACHE_MS = 1000;
export const MAX_PROMPT = 20000;

export interface ChatConfig {
  herdr: string;
  home: string;
  pane: null | string;
  transcript: null | string;
}

export interface ChatSlice {
  items: ChatItem[];
  next: number;
}

export function findTranscript(
  claudeDir: string,
  sessionId: string | undefined,
): null | string {
  if (!sessionId) return null;
  const projects = join(claudeDir, 'projects');
  let candidates: { mtime: number; path: string }[] = [];
  try {
    candidates = readdirSync(projects)
      .map((project) => join(projects, project, `${sessionId}.jsonl`))
      .flatMap((path) => {
        const stats = statSync(path, { throwIfNoEntry: false });
        return stats?.isFile() ? [{ mtime: stats.mtimeMs, path }] : [];
      });
  } catch {
    return null;
  }
  candidates.sort((left, right) => right.mtime - left.mtime);
  return candidates[0]?.path ?? null;
}

const SUMMARY_KEYS = [
  'description',
  'file_path',
  'notebook_path',
  'skill',
  'pattern',
  'query',
  'url',
  'prompt',
  'command',
];

/**
 * Chat items from byte offset start of the transcript. Without a valid offset
 * it reads back from the end, widening the window until a few of the person's
 * messages are in: one long turn can fill megabytes.
 */
export function chatRead(
  path: null | string,
  start: number,
  home: string,
): ChatSlice {
  const stats = path ? statSync(path, { throwIfNoEntry: false }) : undefined;
  if (!path || !stats?.isFile()) return { items: [], next: 0 };
  const size = stats.size;
  if (start >= 0 && start <= size)
    return readFrom(path, start, READ_STEP_BYTES, home);
  let slice: ChatSlice = { items: [], next: 0 };
  for (const megabytes of TAIL_WINDOWS_MB) {
    const begin = Math.max(0, size - megabytes * 1024 * 1024);
    slice = readFrom(path, begin, size - begin, home, begin > 0);
    if (
      begin === 0 ||
      slice.items.filter((item) => item.kind === 'user').length >= 3
    )
      break;
  }
  return { items: slice.items.slice(-MAX_ITEMS), next: slice.next };
}

/**
 * A transcript record as the chat items a person reads in the terminal: no
 * thinking, no tool output. A message sent while Claude works is stored as a
 * queued_command attachment, not as a user record.
 */
export function chatRecord(record: unknown, home: string): ChatItem[] {
  if (!isRecord(record) || record.isSidechain) return [];
  const id = typeof record.uuid === 'string' ? record.uuid : null;
  if (
    record.type === 'attachment' &&
    isRecord(record.attachment) &&
    record.attachment.type === 'queued_command'
  ) {
    const attachment = record.attachment;
    const origin = isRecord(attachment.origin) ? attachment.origin : {};
    const timestamp =
      asString(record.timestamp) || asString(attachment.timestamp) || null;
    if (origin.kind === 'human') {
      const text = textOf(attachment.prompt);
      return text ? [{ id, kind: 'user', text, timestamp }] : [];
    }
    if (origin.kind === 'peer') {
      return [
        {
          from: asString(origin.name) || null,
          id,
          kind: 'peer',
          text: asString(origin.body).slice(0, 600),
          timestamp,
        },
      ];
    }
    return [];
  }
  if (record.type !== 'user' && record.type !== 'assistant') return [];
  const content = isRecord(record.message) ? record.message.content : undefined;
  const timestamp = asString(record.timestamp) || null;
  if (record.type === 'assistant') {
    const items: ChatItem[] = [];
    for (const block of asArray(content)) {
      if (!isRecord(block)) continue;
      if (block.type === 'text' && asString(block.text).trim()) {
        items.push({
          id,
          kind: 'claude',
          text: asString(block.text),
          timestamp,
        });
      } else if (
        block.type === 'tool_use' &&
        block.name === 'AskUserQuestion'
      ) {
        const questions = asArray(
          isRecord(block.input) ? block.input.questions : undefined,
        ).filter(isRecord);
        items.push({
          id,
          kind: 'ask',
          questions: questions.map((question) => ({
            options: asArray(question.options)
              .filter(isRecord)
              .map((option) => asString(option.label)),
            question: asString(question.question),
          })),
          timestamp,
        });
      } else if (block.type === 'tool_use') {
        items.push({
          id,
          kind: 'tool',
          name: asString(block.name),
          text: toolSummary(home, block.input),
          timestamp,
        });
      }
    }
    return items;
  }
  const origin = isRecord(record.origin) ? record.origin : {};
  if (record.isCompactSummary)
    return [{ event: 'compacted', id, kind: 'divider', timestamp }];
  if (origin.kind === 'human') {
    const text = textOf(content);
    return text ? [{ id, kind: 'user', text, timestamp }] : [];
  }
  if (origin.kind === 'peer') {
    return [
      {
        from: asString(origin.name) || null,
        id,
        kind: 'peer',
        text: asString(origin.body).slice(0, 600),
        timestamp,
      },
    ];
  }
  if (record.isMeta || origin.kind) return [];
  for (const block of asArray(content)) {
    if (isRecord(block) && block.type === 'tool_result') {
      const text = textOf(block.content);
      const answered =
        text.startsWith('The user answered') ||
        text.startsWith('User has answered');
      return answered ? [{ id, kind: 'answer', text, timestamp }] : [];
    }
  }
  if (textOf(content).startsWith('[Request interrupted'))
    return [{ event: 'interrupted', id, kind: 'divider', timestamp }];
  return [];
}

/**
 * Chat items in whole lines from byte offset start, at most limit bytes;
 * skipPartialLine drops a cut first line.
 */
export function readFrom(
  path: string,
  start: number,
  limit: number,
  home: string,
  skipPartialLine = false,
): ChatSlice {
  const descriptor = openSync(path, 'r');
  let data: Buffer;
  try {
    const buffer = Buffer.alloc(
      Math.min(limit, Math.max(0, fstatSync(descriptor).size - start)),
    );
    const bytesRead = readSync(descriptor, buffer, 0, buffer.length, start);
    data = buffer.subarray(0, bytesRead);
  } finally {
    closeSync(descriptor);
  }
  if (skipPartialLine) {
    const firstLineEnd = data.indexOf(NEWLINE) + 1;
    data = data.subarray(firstLineEnd);
    start += firstLineEnd;
  }
  const wholeLinesEnd = data.lastIndexOf(NEWLINE) + 1;
  // one record longer than a step is no chat message
  if (!wholeLinesEnd && data.length === limit)
    return { items: [], next: start + data.length };
  const items: ChatItem[] = [];
  for (const line of data
    .subarray(0, wholeLinesEnd)
    .toString('utf8')
    .split('\n')) {
    if (!line.trim()) continue;
    try {
      items.push(...chatRecord(JSON.parse(line), home));
    } catch {
      // a broken line is skipped
    }
  }
  return { items, next: start + wholeLinesEnd };
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content
    .filter(isRecord)
    .map((block) =>
      block.type === 'text'
        ? asString(block.text)
        : block.type === 'image'
          ? '[image]'
          : '',
    )
    .join('\n')
    .trim();
}

function toolSummary(home: string, input: unknown): string {
  if (!isRecord(input)) return '';
  for (const key of SUMMARY_KEYS) {
    const value = input[key];
    if (typeof value === 'string' && value.trim()) {
      return (key.endsWith('path') ? displayPath(home, value) : value)
        .trim()
        .split('\n')[0]
        .slice(0, 140);
    }
  }
  return '';
}

const statusCache = { checkedAt: 0, value: null as AgentStatus | null };

/**
 * The text typed into the pane: a line naming the selected node and where it is
 * declared, then the message.
 */
export function chatMessage(
  text: string,
  ref: ChatRef | null,
  files: Set<string>,
  home: string,
): string {
  if (!ref) return text;
  let header = `[ref] ${asString(ref.crumbs).slice(0, 400)}`;
  if (ref.status) header += ` · ${ref.status}`;
  if (ref.file && files.has(ref.file)) {
    const line = lineOf(ref.file, ref.declaringText);
    header += ` · ${displayPath(home, ref.file)}${line ? `:${line}` : ''}`;
  }
  return `${header}\n${text}`;
}

export async function chatSend(
  config: ChatConfig,
  text: string,
  ref: ChatRef | null,
  files: Set<string>,
): Promise<[number, ApiError | { ok: true; sent: string }]> {
  if (!config.pane) return [503, { error: 'no-pane' }];
  const message = chatMessage(text, ref, files, config.home);
  let result;
  try {
    result = await run(
      config.herdr,
      ['agent', 'prompt', config.pane, message],
      { timeout: 15000 },
    );
  } catch (error) {
    return [502, { detail: errorText(error), error: 'herdr-failed' }];
  }
  const output = (result.stdout + result.stderr).trim();
  if (output.includes('agent_blocked'))
    return [409, { error: 'agent-blocked' }];
  if (result.code !== 0)
    return [502, { detail: output.slice(0, 300), error: 'herdr-failed' }];
  statusCache.checkedAt = 0; // the next poll asks again: the state just changed
  return [200, { ok: true, sent: message }];
}

/** The agent state herdr reports for the pane; null without herdr or a pane. */
export async function chatStatus(
  config: ChatConfig,
): Promise<AgentStatus | null> {
  if (!config.pane) return null;
  const now = Date.now();
  if (now - statusCache.checkedAt > STATUS_CACHE_MS) {
    statusCache.checkedAt = now;
    try {
      const result = await run(config.herdr, ['agent', 'get', config.pane], {
        timeout: 3000,
      });
      statusCache.value =
        JSON.parse(result.stdout).result.agent.agent_status ?? null;
    } catch {
      statusCache.value = null;
    }
  }
  return statusCache.value;
}

function lineOf(path: string, declaringText: string): null | number {
  const text = readText(path);
  if (text === null || !declaringText) return null;
  for (const searched of [declaringText, declaringText.slice(0, 40)]) {
    const index = text.indexOf(searched);
    if (index >= 0) return text.slice(0, index).split('\n').length;
  }
  return null;
}
