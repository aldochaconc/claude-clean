# claude-clean

Local viewer and editor for a Claude Code setup. It draws what Claude Code loads on one machine as a
tree (plugins, skills, agents, commands, hooks, MCP and LSP servers, memory files, settings layers)
for `$HOME` and every directory where a session ran, marks what is broken, partial or left over, and
opens the file behind each node in an editor.

## Requirements

- Node.js 26 or later
- Claude Code CLI (`claude`) on `PATH`
- Optional: `chezmoi`, to flag files it manages
- Optional: `herdr`, for the chat panel

## Run

```sh
npm install
npm start            # builds the page, serves http://127.0.0.1:8765/
node server/main.ts --port 9000 --pane <herdr-pane> --transcript <session.jsonl>
node server/main.ts --check   # builds the live tree, verifies its invariants, exits
```

## Develop

```sh
npm test             # node --test over a synthetic $HOME
npm run check        # tsc for server/, test/ and web/, ESLint, Prettier check
npm run fix          # ESLint perfectionist sort and Prettier format, written in place
npm run build        # esbuild bundle of web/src into web/dist/app.js
```

Two parts:

- `server/`: a local HTTP server on `127.0.0.1` that scans the disk, answers `/api/*` and serves the page
- `web/`: the page that runs in the browser, built from `web/src/` into `web/dist/app.js`

See `docs/design.md`.

## Safety

- Serves on `127.0.0.1` only and refuses any other `Host`.
- The API needs a token generated at start; writes also need a local `Origin`.
- Only files the last scan showed can be read or saved. Claude Code state files, plugin caches and
  synced folders are read-only.
- A save checks that the file did not change on disk, validates JSON, keeps a backup under
  `$HOME/.claude/backups/claude-clean` and replaces the file atomically.
- Values under `env`, `headers` and `args`, and keys that look like secrets, are redacted in the page;
  saving a redacted file writes the stored values back.
- Nothing is deleted from the page.

## License

MIT
