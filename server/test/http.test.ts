import type { AddressInfo } from 'node:net';

import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import type {
  ApiError,
  ChatPage,
  FileInfo,
  SaveResult,
  TreeResponse,
} from '../src/model.ts';

import { type App, createApp } from '../src/http.ts';
import { type Fixture, makeFixture } from './fixture.ts';

let fixture: Fixture;
let app: App;
let port: number;
let webDir: string;

before(async () => {
  fixture = makeFixture();
  webDir = mkdtempSync(join(tmpdir(), 'claude-clean-web-'));
  writeFileSync(
    join(webDir, 'index.html'),
    '<meta name="token" content="__TOKEN__">',
  );
  writeFileSync(join(webDir, 'styles.css'), 'body{}');
  mkdirSync(join(webDir, 'dist'));
  writeFileSync(join(webDir, 'dist', 'app.js'), 'export {};');
  app = createApp({
    chat: { herdr: 'herdr', home: fixture.home, pane: null, transcript: null },
    env: fixture.env,
    webDir,
  });
  await new Promise<void>((resolve) =>
    app.server.listen(0, '127.0.0.1', resolve),
  );
  port = (app.server.address() as AddressInfo).port;
});
after(() => {
  app.server.close();
  fixture.cleanup();
  rmSync(webDir, { recursive: true });
});

interface CallOptions {
  body?: unknown;
  host?: string;
  origin?: null | string;
  token?: null | string;
}

interface Reply {
  body: string;
  json<Body>(): Body;
  status: number;
}

function call(
  method: string,
  path: string,
  options: CallOptions = {},
): Promise<Reply> {
  const headers: Record<string, string> = {
    Host: options.host ?? `127.0.0.1:${port}`,
  };
  if (options.token !== null) headers['X-Token'] = options.token ?? app.token;
  if (options.origin !== null && method === 'POST')
    headers.Origin = options.origin ?? `http://127.0.0.1:${port}`;
  const payload =
    options.body === undefined ? undefined : JSON.stringify(options.body);
  if (payload) headers['Content-Type'] = 'application/json';
  return new Promise((resolve, reject) => {
    const outgoing = request(
      { headers, host: '127.0.0.1', method, path, port },
      (incoming) => {
        let body = '';
        incoming.on('data', (chunk) => (body += chunk));
        incoming.on('end', () =>
          resolve({
            body,
            json: () => JSON.parse(body),
            status: incoming.statusCode!,
          }),
        );
      },
    );
    outgoing.on('error', reject);
    outgoing.end(payload);
  });
}

const fileUrl = (path: string) => `/api/file?path=${encodeURIComponent(path)}`;

test('the page carries the token; a foreign Host is refused', async () => {
  const page = await call('GET', '/', { token: null });
  assert.equal(page.status, 200);
  assert.ok(page.body.includes(app.token));
  assert.equal(
    (await call('GET', '/', { host: 'evil.example:80', token: null })).status,
    403,
  );
  assert.equal((await call('GET', '/app.js', { token: null })).status, 200);
});

test('the API needs the token; writes need a local Origin', async () => {
  assert.deepEqual((await call('GET', '/api/tree', { token: null })).json(), {
    error: 'token',
  });
  assert.deepEqual(
    (await call('GET', '/api/tree', { token: 'wrong' })).json(),
    { error: 'token' },
  );
  const foreignOrigin = await call('POST', '/api/save', {
    body: {},
    origin: 'http://evil.example',
  });
  assert.deepEqual(
    [foreignOrigin.status, foreignOrigin.json()],
    [403, { error: 'origin' }],
  );
  assert.equal(
    (await call('POST', '/api/save', { body: {}, origin: null })).status,
    403,
  );
});

test('tree, file, save round trip; stale and out-of-tree refused', async () => {
  const treeReply = await call('GET', '/api/tree');
  assert.equal(treeReply.status, 200);
  const tree = treeReply.json<TreeResponse>();
  assert.equal(tree.root.children![1].name, '$HOME');
  assert.equal(tree.meta.version, '9.9.9');

  const outsideTree = join(fixture.home, 'work', 'app', 'src.txt');
  writeFileSync(outsideTree, 'x');
  assert.deepEqual((await call('GET', fileUrl(outsideTree))).json(), {
    error: 'not-in-tree',
  });

  const reviewer = join(fixture.home, '.claude', 'agents', 'reviewer.md');
  const info = (await call('GET', fileUrl(reviewer))).json<FileInfo>();
  assert.equal(info.editable, true);
  const stale = await call('POST', '/api/save', {
    body: { content: 'new', mtime: '1', path: reviewer },
  });
  assert.deepEqual([stale.status, stale.json()], [409, { error: 'stale' }]);
  const saved = await call('POST', '/api/save', {
    body: { content: 'new\n', mtime: info.mtime, path: reviewer },
  });
  assert.equal(saved.status, 200);
  assert.equal(readFileSync(reviewer, 'utf8'), 'new\n');
  assert.match(
    saved.json<SaveResult>().backup,
    /^\$HOME\/\.claude\/backups\/claude-clean\//,
  );

  const claudeState = join(fixture.home, '.claude.json');
  const readonly = await call('POST', '/api/save', {
    body: { content: '{}', mtime: '1', path: claudeState },
  });
  assert.deepEqual(
    [readonly.status, readonly.json()],
    [403, { detail: 'claude-state', error: 'readonly' }],
  );
});

test('redacted JSON saves stored secrets, refuses a moved marker', async () => {
  await call('GET', '/api/tree');
  const settings = join(fixture.home, '.claude', 'settings.json');
  const info = (await call('GET', fileUrl(settings))).json<FileInfo>();
  assert.ok(info.redacted);
  const edited = info.content.replace(
    '"ENABLE_X": "true"',
    '"ENABLE_X": "false"',
  );
  const saved = await call('POST', '/api/save', {
    body: { content: edited, mtime: info.mtime, path: settings },
  });
  assert.equal(saved.status, 200);
  const written = JSON.parse(readFileSync(settings, 'utf8'));
  assert.equal(written.env.API_TOKEN, 's3cr3t');
  assert.equal(written.env.ENABLE_X, 'false');
  const reread = (await call('GET', fileUrl(settings))).json<FileInfo>();
  const movedMarker = reread.content.replace('"API_TOKEN"', '"OTHER"');
  const refused = await call('POST', '/api/save', {
    body: { content: movedMarker, mtime: reread.mtime, path: settings },
  });
  assert.equal(refused.status, 422);
  assert.equal(refused.json<ApiError>().error, 'redaction-unresolved');
});

test('chat without a pane says so; an empty message is refused', async () => {
  const page = (await call('GET', '/api/chat?from=-1')).json<ChatPage>();
  assert.deepEqual(page, { items: [], next: 0, status: null });
  assert.deepEqual(
    (await call('POST', '/api/chat', { body: { text: 'hi' } })).json(),
    { error: 'no-pane' },
  );
  assert.deepEqual(
    (await call('POST', '/api/chat', { body: { text: '  ' } })).json(),
    { error: 'empty-message' },
  );
});
