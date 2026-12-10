// A synthetic $HOME with one of each thing the scan reads, and an Env that
// never leaves it.

import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import type { Env, PluginEntry } from '../src/env.ts';

export interface Fixture {
  app: string;
  cleanup(): void;
  env: Env;
  home: string;
}

const ONE_DAY_MS = 86_400_000;

export function makeFixture(): Fixture {
  const home = mkdtempSync(join(tmpdir(), 'claude-clean-home-'));
  const claudeDir = join(home, '.claude');
  const plugins = join(claudeDir, 'plugins');
  const app = join(home, 'work', 'app');
  const linked = join(home, 'work', 'linked');
  const cache = join(plugins, 'cache');
  const demoInstall = join(cache, 'acme', 'demo', '1.0.0');
  const localInstall = join(cache, 'acme', 'local', '0.1.0');

  put(join(claudeDir, 'settings.json'), {
    enabledPlugins: { 'demo@acme': true, 'ghost@acme': true },
    env: { API_TOKEN: 's3cr3t', ENABLE_X: 'true' },
    hooks: {
      PreToolUse: [
        {
          hooks: [
            { command: 'python3 ~/.claude/hooks/guard.py', type: 'command' },
          ],
          matcher: 'Bash',
        },
      ],
      Stop: [
        {
          hooks: [
            { command: 'bash ~/.claude/hooks/missing.sh', type: 'command' },
          ],
        },
      ],
    },
    mcpServers: { misplaced: { command: 'node' } },
    skillOverrides: { 'demo:hello': 'name-only' },
    statusLine: { command: '~/.claude/status.sh', type: 'command' },
  });
  put(join(claudeDir, 'status.sh'), '#!/bin/sh\necho ok\n');
  put(join(claudeDir, 'hooks', 'guard.py'), 'import helper\n');
  put(join(claudeDir, 'hooks', 'helper.py'), 'X = 1\n');
  put(join(claudeDir, 'hooks', 'unused.py'), 'print(1)\n');
  put(
    join(claudeDir, 'CLAUDE.md'),
    '# Rules\n\n@AGENTS.md\n@missing.md\n\n```\n@ignored.md\n```\n',
  );
  put(join(claudeDir, 'AGENTS.md'), 'Shared rules.\n');
  put(
    join(claudeDir, 'skills', 'my-skill', 'SKILL.md'),
    '---\nname: my-skill\ndescription: >\n  Does one\n  thing.\n---\nBody\n',
  );
  put(
    join(claudeDir, 'agents', 'reviewer.md'),
    '---\ndescription: Reviews code\n---\n',
  );
  put(join(claudeDir, 'commands', 'deploy.md'), 'Deploy.\n');
  put(join(claudeDir, 'skills', '.trash', 'old-skill', 'SKILL.md'), 'old\n');
  put(join(claudeDir, 'history.tmp.123'), 'x');

  put(join(plugins, 'installed_plugins.json'), {
    plugins: {
      'demo@acme': [
        { installPath: demoInstall, scope: 'user', version: '1.0.0' },
      ],
      'gone@acme': [
        {
          installPath: localInstall,
          projectPath: join(home, 'deleted'),
          scope: 'project',
          version: '0.1.0',
        },
      ],
      'local@acme': [
        {
          installPath: localInstall,
          projectPath: app,
          scope: 'project',
          version: '0.1.0',
        },
      ],
    },
    version: 2,
  });
  put(join(plugins, 'known_marketplaces.json'), {
    acme: {
      installLocation: join(plugins, 'marketplaces', 'acme'),
      source: { repo: 'acme/plugins', source: 'github' },
    },
    unused: {
      installLocation: join(plugins, 'marketplaces', 'unused'),
      source: { repo: 'acme/unused', source: 'github' },
    },
  });
  put(
    join(plugins, 'marketplaces', 'acme', '.claude-plugin', 'marketplace.json'),
    { name: 'acme' },
  );
  put(join(demoInstall, '.claude-plugin', 'plugin.json'), {
    description: 'Demo plugin',
    name: 'demo',
    skills: './skills/',
  });
  put(
    join(demoInstall, 'skills', 'hello', 'SKILL.md'),
    '---\nname: hello\ndescription: Says hello\n---\n',
  );
  put(join(demoInstall, 'commands', 'sub', 'run.md'), 'Run.\n');
  put(join(demoInstall, 'hooks', 'hooks.json'), {
    hooks: {
      SessionStart: [
        {
          hooks: [
            {
              command: '${CLAUDE_PLUGIN_ROOT}/hooks/start.sh',
              type: 'command',
            },
          ],
        },
      ],
    },
  });
  put(join(demoInstall, 'hooks', 'start.sh'), '#!/bin/sh\n');
  put(join(demoInstall, '.mcp.json'), {
    mcpServers: { search: { args: ['--key', 'x'], command: 'npx' } },
  });
  put(join(localInstall, '.claude-plugin', 'plugin.json'), { name: 'local' });
  // an older version nothing references, and a cache whose marketplace is gone
  const olderVersion = join(cache, 'acme', 'demo', '0.9.0');
  put(join(olderVersion, '.claude-plugin', 'plugin.json'), { name: 'demo' });
  const yesterday = new Date(Date.now() - ONE_DAY_MS);
  utimesSync(olderVersion, yesterday, yesterday);
  put(join(cache, 'gone-market', 'x', '1.0.0', 'README.md'), 'x');
  put(join(plugins, 'data', 'stale-acme', 'state.json'), '{}');

  put(join(home, '.claude.json'), {
    declinedPlugins: ['nope@acme'],
    mcpServers: { 'user-srv': { args: ['--key', 'x'], command: 'node' } },
    projects: {
      [app]: {
        disabledMcpServers: ['noisy'],
        mcpServers: { localdb: { command: 'pg' } },
      },
      [join(home, 'deleted')]: {},
      [linked]: {},
    },
  });

  put(join(home, 'work', 'CLAUDE.md'), 'Parent folder rules.\n');
  put(join(app, '.claude', 'settings.json'), {
    enabledMcpjsonServers: ['db'],
    enabledPlugins: { 'local@acme': true },
    hooks: {
      PostToolUse: [
        {
          hooks: [
            {
              command: '"$CLAUDE_PROJECT_DIR"/.claude/hooks/fmt.sh',
              type: 'command',
            },
          ],
          matcher: 'Edit',
        },
      ],
    },
  });
  put(join(app, '.claude', 'settings.local.json'), {
    disabledMcpjsonServers: ['other'],
    skillOverrides: { 'my-skill': 'off' },
  });
  put(join(app, '.claude', 'hooks', 'fmt.sh'), '#!/bin/sh\n');
  put(join(app, '.mcp.json'), {
    mcpServers: {
      db: { command: 'pg' },
      fresh: { command: 'x' },
      other: { url: 'http://localhost:1' },
    },
  });
  put(join(app, 'AGENTS.md'), 'Agents.\n');
  put(join(app, 'CLAUDE.md'), 'App rules.\n');
  put(join(linked, 'AGENTS.md'), 'Linked rules.\n');
  symlinkSync('AGENTS.md', join(linked, 'CLAUDE.md'));

  const pluginEntries = (directory: string): PluginEntry[] => [
    { enabled: true, id: 'demo@acme', scope: 'user' },
    { enabled: directory === app, id: 'local@acme', scope: 'project' },
    { enabled: true, id: 'core@builtin', scope: 'user' },
  ];
  const env: Env = {
    chezmoiManaged: async () => new Set([join(claudeDir, 'settings.json')]),
    chezmoiSource: async (path) =>
      join(
        home,
        '.local',
        'share',
        'chezmoi',
        'dot_claude',
        path.split('/').at(-1)!,
      ),
    claudeDir,
    claudeVersion: async () => '9.9.9',
    home,
    managedDir: join(home, 'etc-claude-code'),
    pluginList: async (directory) => ({
      entries: pluginEntries(directory),
      error: null,
    }),
  };
  return {
    app,
    cleanup: () => rmSync(home, { force: true, recursive: true }),
    env,
    home,
  };
}

function put(path: string, content: object | string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    typeof content === 'string'
      ? content
      : JSON.stringify(content, null, 2) + '\n',
  );
}
