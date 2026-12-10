import { basename, join } from 'node:path';

import { asArray, asString, exists, expandHome, isRecord } from './util.ts';

export type HookItem = [event: string, matcher: string, command: string];

/**
 * (event, matcher, command) from a hooks mapping
 * `{ Event: [{ matcher, hooks: [...] }] }`.
 */
export function hookItems(config: unknown): HookItem[] {
  const items: HookItem[] = [];
  if (!isRecord(config)) return items;
  for (const [event, groups] of Object.entries(config)) {
    for (const group of asArray(groups)) {
      if (!isRecord(group)) continue;
      for (const hook of asArray(group.hooks)) {
        if (!isRecord(hook)) continue;
        const command =
          hook.command || hook.prompt || hook.url || hook.type || '?';
        items.push([event, asString(group.matcher) || '*', asString(command)]);
      }
    }
  }
  return items;
}

// Where a script path starts: home, the plugin root, the project, ./ or /.
const SCRIPT_ROOT = [
  '~',
  String.raw`\$\{CLAUDE_PLUGIN_ROOT\}`,
  String.raw`\$CLAUDE_PLUGIN_ROOT`,
  '@PROJECT@',
  String.raw`\./`,
  '/',
].join('|');
const SCRIPT_PATH = new RegExp(
  String.raw`(?<![\w.\-}])(?:${SCRIPT_ROOT})[\w.\-/{}$@]*` +
    String.raw`\.(?:py|sh|js|mjs|ts|rb)\b`,
  'g',
);
const PROJECT_VARIABLE = /"?\$\{?CLAUDE_PROJECT_DIR\}?"?/g;

export function missingScripts(
  command: string,
  home: string,
  pluginRoot?: null | string,
  project?: null | string,
): string[] {
  return scriptsIn(command, home, pluginRoot, project)
    .filter(([, path]) => path !== null && !exists(path))
    .map(([written]) => written);
}

/**
 * [as written, resolved path or null] for every script path a hook command
 * names. $CLAUDE_PROJECT_DIR and ./ resolve against the project whose settings
 * declare the hook; without one, as in user settings, they stay unresolved and
 * are never reported missing.
 */
export function scriptsIn(
  command: string,
  home: string,
  pluginRoot?: null | string,
  project?: null | string,
): [string, null | string][] {
  const scripts: [string, null | string][] = [];
  for (const written of (command || '')
    .replace(PROJECT_VARIABLE, '@PROJECT@')
    .match(SCRIPT_PATH) ?? []) {
    let path = pluginRoot
      ? written
          .replaceAll('${CLAUDE_PLUGIN_ROOT}', pluginRoot)
          .replaceAll('$CLAUDE_PLUGIN_ROOT', pluginRoot)
      : written;
    if (path.startsWith('@PROJECT@') || path.startsWith('./')) {
      path = project ? join(project, path.slice(path.indexOf('/') + 1)) : '$';
    }
    const unresolved = path.includes('$') || path.includes('{');
    scripts.push([
      written.replaceAll('@PROJECT@', '$CLAUDE_PROJECT_DIR'),
      unresolved ? null : expandHome(home, path),
    ]);
  }
  return scripts;
}

const SCRIPT_NAME = /[^\s;|&()<>'"]+\.(?:py|sh|js|mjs|cjs|ts|rb|cmd)\b/g;

/**
 * What a hook runs, short: its scripts by file name, an inline command while it
 * is short, or the named hook of a CLI wrapper (`acme claude hook push-guard`).
 */
export function hookName(command: string): string {
  const scriptNames = [
    ...new Set(
      (command.match(SCRIPT_NAME) ?? []).map((script) => basename(script)),
    ),
  ];
  if (scriptNames.length) return scriptNames.join(', ');
  if (command.length <= 40) return command;
  const namedHooks = [
    ...new Set(
      [...command.matchAll(/\bhook\s+([\w.-]+)/g)].map((match) => match[1]),
    ),
  ];
  return namedHooks.length
    ? namedHooks.join(', ')
    : `${command.trim().split(/\s+/)[0]} …`;
}
