import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { findTranscript } from './chat.ts';
import { runCheck } from './check.ts';
import { realEnv } from './env.ts';
import { createApp } from './http.ts';

const USAGE = `usage: node server/src/main.ts [options]

  --port N           port on 127.0.0.1 (default 8765)
  --pane ID          herdr pane of the Claude Code session the chat talks
                     to (default: $HERDR_PANE_ID)
  --transcript FILE  that session's transcript (default: the one of
                     $CLAUDE_CODE_SESSION_ID)
  --check            build the tree of this machine, verify its
                     invariants and exit`;

const { values } = parseArgs({
  options: {
    check: { default: false, type: 'boolean' },
    help: { default: false, short: 'h', type: 'boolean' },
    pane: { type: 'string' },
    port: { default: '8765', type: 'string' },
    transcript: { type: 'string' },
  },
});

if (values.help) {
  console.log(USAGE);
  process.exit(0);
}

const env = realEnv();

if (values.check) {
  const report = await runCheck(env);
  for (const failure of report.failures) console.error(`FAIL ${failure}`);
  const verdict = report.failures.length ? 'check failed' : 'check ok';
  const counts = [
    `${report.nodes} nodes`,
    `${report.files} files`,
    `${report.located} located`,
    `${report.contexts} directories`,
  ];
  console.log([verdict, ...counts].join(' · '));
  process.exit(report.failures.length ? 1 : 0);
}

const webDir = fileURLToPath(new URL('../../web/', import.meta.url));
if (!existsSync(new URL('../../web/dist/app.js', import.meta.url))) {
  console.error('web/dist/app.js missing. Run: npm run build');
  process.exit(1);
}

const port = Number.parseInt(values.port, 10);
const app = createApp({
  chat: {
    herdr: process.env.HERDR_BIN_PATH ?? 'herdr',
    home: env.home,
    pane: values.pane ?? process.env.HERDR_PANE_ID ?? null,
    transcript:
      values.transcript ??
      findTranscript(env.claudeDir, process.env.CLAUDE_CODE_SESSION_ID),
  },
  env,
  webDir,
});
app.server.listen(port, '127.0.0.1', () =>
  console.log(`http://127.0.0.1:${port}/`),
);
