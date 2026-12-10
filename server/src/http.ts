import type { AddressInfo } from 'node:net';

import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { join } from 'node:path';

import type {
  ApiError,
  ChatPage,
  ChatRef,
  ErrorCode,
  TreeResponse,
} from './model.ts';

import {
  type ChatConfig,
  chatRead,
  chatSend,
  chatStatus,
  MAX_PROMPT,
} from './chat.ts';
import { backupsDir, type Env } from './env.ts';
import { fileInfo, MAX_EDIT, writeChecked } from './files.ts';
import { RedactionError, restoreRedacted } from './redact.ts';
import { build } from './tree.ts';
import { asString, displayPath, errorText, isRecord } from './util.ts';

export interface App {
  server: Server;
  token: string;
}

export interface AppOptions {
  chat: ChatConfig;
  env: Env;
  token?: string;
  webDir: string;
}

const STATIC_FILES: Record<string, [file: string, contentType: string]> = {
  '/app.js': ['dist/app.js', 'text/javascript; charset=utf-8'],
  '/search.svg': ['search.svg', 'image/svg+xml'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
};

export function createApp(options: AppOptions): App {
  const { chat, env, webDir } = options;
  const token = options.token ?? randomBytes(24).toString('base64url');
  // Paths the last scan showed: the only ones the file API serves. Replaced
  // whole after each scan.
  let treeFiles = new Set<string>();
  let chezmoiManaged = new Set<string>();

  const server = createServer(async (request, response) => {
    try {
      // DNS rebinding guard
      const host = (request.headers.host ?? '').replace(/:\d+$/, '');
      if (host !== '127.0.0.1' && host !== 'localhost')
        return fail(response, 403, 'host');
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      const port = (server.address() as AddressInfo).port;
      const isApi = url.pathname.startsWith('/api/');
      if (isApi && request.headers['x-token'] !== token)
        return fail(response, 403, 'token');
      if (request.method === 'POST') {
        const origin = request.headers.origin;
        if (
          origin !== `http://127.0.0.1:${port}` &&
          origin !== `http://localhost:${port}`
        )
          return fail(response, 403, 'origin');
      }

      if (request.method === 'GET') {
        if (url.pathname === '/' || url.pathname === '/index.html') {
          const page = readFileSync(join(webDir, 'index.html'), 'utf8').replace(
            '__TOKEN__',
            token,
          );
          return send(response, 200, page, 'text/html; charset=utf-8');
        }
        const staticFile = STATIC_FILES[url.pathname];
        if (staticFile) {
          const [file, contentType] = staticFile;
          let body: string;
          try {
            body = readFileSync(join(webDir, file), 'utf8');
          } catch {
            return fail(response, 404, 'not-found', file);
          }
          return send(response, 200, body, contentType);
        }
        if (url.pathname === '/api/tree') {
          const startedAt = performance.now();
          let built;
          try {
            built = await build(env, {
              fresh: url.searchParams.get('fresh') === '1',
            });
          } catch (error) {
            return fail(
              response,
              500,
              'scan-failed',
              error instanceof Error ? error.stack : String(error),
            );
          }
          treeFiles = built.files;
          chezmoiManaged = built.chezmoiManaged;
          const body: TreeResponse = {
            meta: {
              chat: {
                pane: chat.pane,
                transcript: chat.transcript
                  ? displayPath(env.home, chat.transcript)
                  : null,
              },
              contexts: built.contexts,
              errors: built.errors,
              generatedAt: new Date().toISOString(),
              seconds: Math.round((performance.now() - startedAt) / 100) / 10,
              version: built.version,
            },
            root: built.root,
          };
          return send(response, 200, body);
        }
        if (url.pathname === '/api/file') {
          const path = url.searchParams.get('path') ?? '';
          if (!treeFiles.has(path)) return fail(response, 403, 'not-in-tree');
          const info = await fileInfo(env, path, chezmoiManaged);
          return info
            ? send(response, 200, info)
            : fail(response, 404, 'not-found');
        }
        if (url.pathname === '/api/chat') {
          const from = Number.parseInt(
            url.searchParams.get('from') ?? '-1',
            10,
          );
          const slice = chatRead(
            chat.transcript,
            Number.isNaN(from) ? -1 : from,
            env.home,
          );
          const page: ChatPage = { ...slice, status: await chatStatus(chat) };
          return send(response, 200, page);
        }
        return fail(response, 404, 'not-found');
      }

      if (request.method === 'POST' && url.pathname === '/api/chat') {
        const raw = await readBody(request, 4 * MAX_PROMPT);
        if (raw === null) return fail(response, 413, 'too-large');
        let text: string;
        let ref: ChatRef | null;
        try {
          const body: unknown = JSON.parse(raw);
          if (!isRecord(body) || typeof body.text !== 'string')
            throw new Error('shape');
          text = body.text.trim();
          ref = isRecord(body.ref)
            ? {
                crumbs: asString(body.ref.crumbs),
                declaringText: asString(body.ref.declaringText),
                file: asString(body.ref.file),
                status: asString(body.ref.status),
              }
            : null;
        } catch {
          return fail(response, 400, 'bad-request');
        }
        if (!text || text.length > MAX_PROMPT)
          return fail(response, 400, 'empty-message');
        const [status, payload] = await chatSend(chat, text, ref, treeFiles);
        return send(response, status, payload);
      }

      if (request.method === 'POST' && url.pathname === '/api/save') {
        const raw = await readBody(request, 4 * MAX_EDIT);
        if (raw === null) return fail(response, 413, 'too-large');
        let path: string;
        let content: string;
        let mtime: string;
        try {
          const body: unknown = JSON.parse(raw);
          if (
            !isRecord(body) ||
            typeof body.path !== 'string' ||
            typeof body.content !== 'string'
          )
            throw new Error('shape');
          path = body.path;
          content = body.content;
          mtime = asString(body.mtime);
        } catch {
          return fail(response, 400, 'bad-request');
        }
        if (!treeFiles.has(path)) return fail(response, 403, 'not-in-tree');
        const info = await fileInfo(env, path, chezmoiManaged);
        if (!info) return fail(response, 404, 'not-found');
        if (!info.editable)
          return fail(response, 403, 'readonly', info.reason ?? undefined);
        if (info.redacted) {
          try {
            content = restoreRedacted(content, info.realPath);
          } catch (error) {
            if (error instanceof RedactionError)
              return fail(response, 422, 'redaction-unresolved', error.message);
            return fail(
              response,
              422,
              'invalid-json',
              (error as Error).message,
            );
          }
        }
        try {
          const [status, payload] = writeChecked(
            info.realPath,
            content,
            mtime,
            backupsDir(env),
            env.home,
          );
          return send(response, status, payload);
        } catch (error) {
          return fail(response, 500, 'write-failed', errorText(error));
        }
      }
      return fail(response, 404, 'not-found');
    } catch (error) {
      if (!response.headersSent)
        fail(response, 500, 'scan-failed', errorText(error));
    }
  });
  return { server, token };
}

function fail(
  response: ServerResponse,
  status: number,
  error: ErrorCode,
  detail?: string,
): void {
  const body: ApiError = detail ? { detail, error } : { error };
  send(response, status, body);
}

function readBody(
  request: IncomingMessage,
  limit: number,
): Promise<null | string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        resolve(null);
        request.destroy();
      } else chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

function send(
  response: ServerResponse,
  status: number,
  body: unknown,
  contentType = 'application/json; charset=utf-8',
): void {
  const bytes = Buffer.from(
    typeof body === 'string' ? body : JSON.stringify(body),
  );
  response.writeHead(status, {
    'Cache-Control': 'no-store',
    'Content-Length': bytes.length,
    'Content-Type': contentType,
  });
  response.end(bytes);
}
