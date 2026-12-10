import assert from 'node:assert/strict';
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import type { ChatItem } from '../src/model.ts';

import { chatMessage, chatRead, chatRecord } from '../src/chat.ts';

const HOME = '/home/someone';
const userRecord = (fields: Record<string, unknown>) => ({
  isSidechain: false,
  type: 'user',
  uuid: 'u',
  ...fields,
});
const textOf = (item: ChatItem) => ('text' in item ? item.text : '');

test('transcript records become what a person reads', () => {
  const kindOf = (record: unknown) => chatRecord(record, HOME)[0]?.kind;
  assert.equal(
    kindOf(
      userRecord({ message: { content: 'hello' }, origin: { kind: 'human' } }),
    ),
    'user',
  );
  assert.deepEqual(
    chatRecord(
      userRecord({
        message: { content: '<task-notification>' },
        origin: { kind: 'task-notification' },
      }),
      HOME,
    ),
    [],
  );
  assert.deepEqual(
    chatRecord(
      userRecord({
        isMeta: true,
        message: { content: [{ text: 'Base directory', type: 'text' }] },
      }),
      HOME,
    ),
    [],
  );
  assert.deepEqual(
    chatRecord(
      userRecord({
        isCompactSummary: true,
        message: { content: 'This session' },
      }),
      HOME,
    )[0],
    {
      event: 'compacted',
      id: 'u',
      kind: 'divider',
      timestamp: null,
    },
  );
  assert.deepEqual(
    chatRecord(
      userRecord({
        message: {
          content: [{ content: 'secret output', type: 'tool_result' }],
        },
      }),
      HOME,
    ),
    [],
  );
  assert.equal(
    kindOf(
      userRecord({
        message: {
          content: [
            { content: 'The user answered: "a"="b"', type: 'tool_result' },
          ],
        },
      }),
    ),
    'answer',
  );
  assert.equal(
    kindOf(
      userRecord({ message: { content: '[Request interrupted by user]' } }),
    ),
    'divider',
  );
  const assistantItems = chatRecord(
    {
      message: {
        content: [
          { thinking: 'x', type: 'thinking' },
          { text: 'done', type: 'text' },
          {
            input: { command: 'ls', description: 'List files' },
            name: 'Bash',
            type: 'tool_use',
          },
          {
            input: { file_path: `${HOME}/a.txt` },
            name: 'Read',
            type: 'tool_use',
          },
          {
            input: {
              questions: [
                {
                  options: [{ label: 'A' }, { label: 'B' }],
                  question: 'Which?',
                },
              ],
            },
            name: 'AskUserQuestion',
            type: 'tool_use',
          },
        ],
      },
      type: 'assistant',
    },
    HOME,
  );
  assert.deepEqual(
    assistantItems.map((item) => [
      item.kind,
      'text' in item ? item.text : 'questions' in item ? item.questions : null,
    ]),
    [
      ['claude', 'done'],
      ['tool', 'List files'],
      ['tool', '$HOME/a.txt'],
      ['ask', [{ options: ['A', 'B'], question: 'Which?' }]],
    ],
  );
  const queued = {
    attachment: {
      origin: { kind: 'human' },
      prompt: [{ text: 'mid-turn', type: 'text' }],
      type: 'queued_command',
    },
    type: 'attachment',
  };
  assert.deepEqual(chatRecord(queued, HOME), [
    { id: null, kind: 'user', text: 'mid-turn', timestamp: null },
  ]);
  queued.attachment.origin = { kind: 'task-notification' };
  assert.deepEqual(chatRecord(queued, HOME), []);
  assert.deepEqual(
    chatRecord(
      {
        ...userRecord({ message: { content: 'x' }, origin: { kind: 'human' } }),
        isSidechain: true,
      },
      HOME,
    ),
    [],
  );
});

test('the pane receives a reference line before the message', () => {
  assert.equal(chatMessage('explain', null, new Set(), HOME), 'explain');
  const outsideTree = {
    crumbs: '$HOME › skills',
    declaringText: '',
    file: '/not/in/tree',
    status: 'active',
  };
  assert.equal(
    chatMessage('explain', outsideTree, new Set(), HOME),
    '[ref] $HOME › skills · active\nexplain',
  );
  const folder = mkdtempSync(join(tmpdir(), 'claude-clean-ref-'));
  try {
    const settings = join(folder, 's.json');
    writeFileSync(settings, '{\n  "a": 1,\n  "hooks": {}\n}\n');
    const ref = {
      crumbs: 'c',
      declaringText: '"hooks"',
      file: settings,
      status: '',
    };
    assert.equal(
      chatMessage('x', ref, new Set([settings]), folder),
      `[ref] c · $HOME/s.json:3\nx`,
    );
  } finally {
    rmSync(folder, { recursive: true });
  }
});

test('reading continues from the offset and waits for a partial line', () => {
  const folder = mkdtempSync(join(tmpdir(), 'claude-clean-chat-'));
  try {
    const transcript = join(folder, 's.jsonl');
    const said = (content: string) =>
      JSON.stringify(
        userRecord({ message: { content }, origin: { kind: 'human' } }),
      ) + '\n';
    writeFileSync(transcript, said('one') + '{"partial');
    const first = chatRead(transcript, -1, HOME);
    assert.deepEqual(first.items.map(textOf), ['one']);
    assert.equal(
      first.next,
      readFileSync(transcript, 'utf8').indexOf('{"partial'),
    );
    appendFileSync(transcript, '": 1}\n' + said('two'));
    const more = chatRead(transcript, first.next, HOME);
    assert.deepEqual(more.items.map(textOf), ['two']);
    assert.equal(more.next, statSync(transcript).size);
    assert.deepEqual(chatRead(join(folder, 'none.jsonl'), -1, HOME), {
      items: [],
      next: 0,
    });
  } finally {
    rmSync(folder, { recursive: true });
  }
});
