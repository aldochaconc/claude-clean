# claude-clean design

claude-clean shows the Claude Code setup of one machine as a tree and lets the files behind it be
edited in place. It has a backend and a frontend. The browser page cannot read `$HOME/.claude`,
run `claude plugin list`, write files or reach herdr, so a local Node server does that, answers
`/api/*` and serves the page on `127.0.0.1`.

## Layout

```text
server/         backend, runs in Node: disk scan, tree model, file API, chat, HTTP routes
  model.ts      types shared with the page (type-only import)
  main.ts       command line entry
web/            frontend, runs in the browser
  index.html    static markup
  styles.css
  src/          page code, bundled by esbuild into web/dist/app.js
test/           node --test suites over a synthetic $HOME
```

`server/` never produces a sentence. Node names are identifiers built from data (a plugin id, a
path, `event · matcher · script`) and fixed category nouns (`skills`, `Leftovers`). Everything a
person reads as text (status names, fact labels, issue messages, button captions, errors) lives in
`web/`: static captions in `index.html`, generated text in `web/src/strings.ts`.

## Tree contract

`GET /api/tree` returns `{ root, meta }`.

| Field           | Meaning                                                                                                                                                                 |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kind`          | `root`, `section`, `folder`, `directory`, `group`, `marketplace`, `plugin`, `skill`, `agent`, `command`, `hook`, `mcp`, `lsp`, `memory`, `settings`, `file`, `leftover` |
| `name`          | identifier shown on the node                                                                                                                                            |
| `status`        | `active`, `partial`, `inactive`, `broken`, `leftover`, `info`, `group`                                                                                                  |
| `facts`         | map of fact key to value; keys are identifiers the page labels                                                                                                          |
| `issues`        | `{ code, detail? }` list; the page writes the message for each code                                                                                                     |
| `file`          | `{ path, declaringText? }`: the file that defines the node and the text that declares it                                                                                |
| `secondaryFile` | `{ path, role }`: a second file (`script`, `manifest`, `statusline`)                                                                                                    |
| `row`           | table columns: `dir`, `origin`, `plugin`, `type`, `component`                                                                                                           |
| `providedBy`    | `binary` or `account`: present on a fresh install                                                                                                                       |
| `record`        | history or snapshot, not configuration                                                                                                                                  |
| `open`          | open on first render                                                                                                                                                    |
| `children`      | child nodes                                                                                                                                                             |

Paths shown to a person are written from `$HOME` (`$HOME/.claude/settings.json`). `file.path`
stays absolute: it is the key of the file API.

## Tree shape

1. `System`: builtin plugins, what the account syncs (skill buckets, account plugins), managed
   and remote settings, the plugin blocklist.
2. `$HOME` and its folders down to every directory where a session ran. Under each directory:
   marketplaces, their plugins and each plugin's skills, agents, commands, hooks, MCP and LSP
   servers; beside them, typed groups for what was set up by hand (`skills`, `agents`,
   `commands`, `hooks`, `MCP`, `memory`, `settings`, `files`). What a directory receives from
   `$HOME` is drawn once, under `$HOME`.
3. `Leftovers`: cache without a marketplace, unreferenced plugin versions, data of uninstalled
   plugins, `enabledPlugins` without an install, marketplaces without plugins, installs and
   projects whose directory is gone, skill trash, temporary files, hook scripts nothing calls.
   Nothing is deleted from the page.

A directory outside `$HOME` is drawn as its own top-level directory after `$HOME`.

An `AGENTS.md` counts as memory only when a loaded `CLAUDE.md` imports it; otherwise it is listed
under `files`.

## Effective state

The plugin state of a directory is what `claude plugin list --json` reports when run there,
cached until a settings layer, `installed_plugins.json` or `known_marketplaces.json` changes.
Settings layers merge as `managed > remote > local > project > user`. Skill overrides come from
`skillOverrides` in the same layers.

## File API

| Route                                             | Guard                                                  |
| ------------------------------------------------- | ------------------------------------------------------ |
| `GET /`                                           | `Host` is `127.0.0.1` or `localhost`                   |
| `GET /api/tree`, `GET /api/file`, `GET /api/chat` | `Host`, `X-Token`                                      |
| `POST /api/save`, `POST /api/chat`                | `Host`, `X-Token`, local `Origin` with the server port |

The token is random per start and reaches the page in a `<meta>` element of `index.html`.
`/api/file` and `/api/save` serve only paths the last scan showed. A save is refused for paths
outside `$HOME`, Claude Code state files, plugin caches and synced folders, files larger than
512 KiB, non-UTF-8 files and files without write permission. A save checks that the file did not
change since it was opened (409), validates JSON (422), keeps a backup under
`$HOME/.claude/backups/claude-clean` and replaces the file atomically. Values under `env`,
`headers` and `args`, and keys that look like secrets, are redacted; a redacted JSON file is
saved with each marker restored to its stored value. Files managed by chezmoi carry their source
path. Errors travel as codes.

## Chat

The panel is always shown. It reads the Claude Code session transcript (`--transcript`, or the
one of `CLAUDE_CODE_SESSION_ID`) and types messages into the session's herdr pane (`--pane`, or
`HERDR_PANE_ID`), prefixed by `[ref]` and the selected node's path and file line. Without herdr,
a pane or a transcript, the panel shows which one is missing.

## Page

Graph (SVG, free pan and zoom), table, lenses by status, places, search, breadcrumbs, and a
panel with the chat and the node detail plus file editor. Unsaved edits are never discarded by a
dialog: an action that would replace them is refused and the editor bar offers `Save` and
`Discard`.

## Checks

| Command                       | What it proves                                                                      |
| ----------------------------- | ----------------------------------------------------------------------------------- |
| `npm test`                    | scan, redaction, save, chat parsing and HTTP guards over a synthetic `$HOME`        |
| `npm run check`               | types of `server/`, `test/` and `web/`; ESLint perfectionist order; Prettier format |
| `npm run build`               | the page bundles                                                                    |
| `node server/main.ts --check` | the live tree builds and every declaring text is found in its file                  |
