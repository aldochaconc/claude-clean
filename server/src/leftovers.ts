import { readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, extname, join } from 'node:path';

import type { Facts, LeftoverReason, TreeNode } from './model.ts';

import { type Env, pluginsDir } from './env.ts';
import { hookItems, scriptsIn } from './hooks.ts';
import { jsonKey, node, withFile, withRow } from './nodes.ts';
import { redact } from './redact.ts';
import { type Installed, type Layer, layers } from './scan.ts';
import {
  asRecord,
  asString,
  dirSize,
  displayPath,
  isDir,
  isFile,
  isRecord,
  listDir,
  mtimeMs,
  readJson,
} from './util.ts';

const HOOK_SCRIPT = /\.(?:py|sh|js|mjs|cjs|ts|rb)$/;

function resolveLink(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

const marketplaceOf = (pluginId: string) => pluginId.split('@')[1] ?? '';

/** Cleanup candidates. The page never deletes them. */
export function leftoversSection(
  env: Env,
  installed: Installed,
  knownMarketplaces: Record<string, unknown>,
  directories: string[],
  projectsState: Record<string, unknown>,
): TreeNode {
  const show = (path: string) => displayPath(env.home, path);
  const leftovers: TreeNode[] = [];
  const add = (
    reason: LeftoverReason,
    name: string,
    facts: Facts,
    file?: string,
    declaringText?: string,
  ) => {
    const leftover = node('leftover', name, 'leftover', {
      facts: { reason, ...facts },
    });
    leftovers.push(
      withFile(
        withRow(leftover, '', 'leftover', '', reason, name),
        file,
        declaringText,
      ),
    );
  };

  const plugins = pluginsDir(env);
  const cache = join(plugins, 'cache');
  const marketplacesInUse = new Set([...installed.keys()].map(marketplaceOf));
  const referencedInstalls = new Set(
    [...installed.values()]
      .flat()
      .map((entry) => entry.installPath)
      .filter(Boolean),
  );
  for (const marketplace of listDir(cache)) {
    const marketplaceCache = join(cache, marketplace);
    if (
      !(marketplace in knownMarketplaces) &&
      !marketplacesInUse.has(marketplace)
    ) {
      add('cache-without-marketplace', marketplace, {
        bytes: dirSize(marketplaceCache),
        path: show(marketplaceCache),
      });
      continue;
    }
    for (const plugin of listDir(marketplaceCache).filter((name) =>
      isDir(join(marketplaceCache, name)),
    )) {
      const pluginCache = join(marketplaceCache, plugin);
      const installPaths = (installed.get(`${plugin}@${marketplace}`) ?? [])
        .map((entry) => entry.installPath)
        .filter((path): path is string => !!path);
      for (const version of listDir(pluginCache).filter((name) =>
        isDir(join(pluginCache, name)),
      )) {
        const versionPath = join(pluginCache, version);
        // `claude plugin list` downloads the newest version of an installed
        // plugin before it is applied, so deleting it is undone by the next
        // scan: the plugin's own node reports it instead.
        if (
          installPaths.length &&
          installPaths.every((path) => mtimeMs(versionPath) > mtimeMs(path))
        )
          continue;
        if (!referencedInstalls.has(versionPath)) {
          add('unreferenced-version', `${marketplace}/${plugin}/${version}`, {
            bytes: dirSize(versionPath),
            path: show(versionPath),
          });
        }
      }
    }
  }

  const expectedDataFolders = new Set(
    [...installed.keys()].map((pluginId) => pluginId.replace('@', '-')),
  );
  const pluginData = join(plugins, 'data');
  for (const folder of listDir(pluginData)) {
    if (expectedDataFolders.has(folder)) continue;
    const path = join(pluginData, folder);
    // -inline: a plugin loaded with --plugin-dir or from a skills directory; it
    // may still be in use.
    add('orphan-plugin-data', folder, {
      bytes: dirSize(path),
      mayBeInUse: folder.endsWith('-inline'),
      path: show(path),
    });
  }

  const settingsFiles = new Map<string, Layer>();
  for (const directory of directories) {
    for (const [layer, path] of layers(env, directory))
      if (!settingsFiles.has(path)) settingsFiles.set(path, layer);
  }
  const referencedMarketplaces = new Set<string>();
  for (const [path, layer] of settingsFiles) {
    const settings = readJson(path);
    if (!isRecord(settings)) continue;
    // A marketplace a layer declares is wanted there even before any of its
    // plugins is enabled.
    if (isRecord(settings.extraKnownMarketplaces)) {
      for (const marketplace of Object.keys(settings.extraKnownMarketplaces))
        referencedMarketplaces.add(marketplace);
    }
    for (const [pluginId, value] of Object.entries(
      asRecord(settings.enabledPlugins),
    )) {
      referencedMarketplaces.add(marketplaceOf(pluginId));
      // A project layer is the repository's shared settings: its references are
      // team configuration.
      if (
        !installed.has(pluginId) &&
        !pluginId.endsWith('@builtin') &&
        layer !== 'project'
      ) {
        add(
          'enabled-not-installed',
          pluginId,
          { file: show(path), layer, value },
          path,
          jsonKey(pluginId),
        );
      }
    }
  }
  for (const [marketplace, info] of Object.entries(knownMarketplaces)) {
    if (
      !marketplacesInUse.has(marketplace) &&
      !referencedMarketplaces.has(marketplace)
    ) {
      add('marketplace-without-plugins', marketplace, { config: redact(info) });
    }
  }
  for (const pluginId of [...installed.keys()].sort()) {
    for (const entry of installed.get(pluginId)!) {
      if (entry.projectPath && !isDir(entry.projectPath)) {
        add(
          'install-without-directory',
          `${pluginId} · ${show(entry.projectPath)}`,
          { config: redact(entry) },
        );
      }
    }
  }
  for (const project of Object.keys(projectsState).sort()) {
    if (!isDir(project))
      add(
        'project-without-directory',
        show(project),
        {},
        join(env.home, '.claude.json'),
        jsonKey(project),
      );
  }
  const skillTrash = join(env.claudeDir, 'skills', '.trash');
  for (const name of listDir(skillTrash))
    add('skill-trash', name, { path: show(join(skillTrash, name)) });
  for (const folder of [env.claudeDir, plugins]) {
    for (const name of listDir(folder).filter((entry) =>
      /\.tmp\./.test(entry),
    )) {
      const path = join(folder, name);
      if (isFile(path))
        add(
          'temporary-file',
          name,
          { bytes: statSync(path).size, path: show(path) },
          path,
        );
    }
  }

  // A hook script is in use when a settings layer calls it from a hook or a
  // statusLine, or when a called script names or imports it.
  const calledScripts = new Set<string>();
  const readSettings = new Set<string>();
  for (const directory of directories) {
    for (const [layer, path] of layers(env, directory)) {
      if (readSettings.has(path)) continue;
      readSettings.add(path);
      const settings = asRecord(readJson(path));
      const project =
        layer === 'project' || layer === 'local' ? directory : null;
      const commands = hookItems(settings.hooks).map(
        ([, , command]) => command,
      );
      if (isRecord(settings.statusLine))
        commands.push(asString(settings.statusLine.command));
      for (const command of commands) {
        for (const [, script] of scriptsIn(command, env.home, null, project)) {
          if (script && isFile(script)) calledScripts.add(resolveLink(script));
        }
      }
    }
  }
  const calledText = [...calledScripts]
    .map((path) => readFileSync(path, 'utf8'))
    .join('\n');
  const hooksFolder = join(env.claudeDir, 'hooks');
  for (const name of listDir(hooksFolder).filter((entry) =>
    HOOK_SCRIPT.test(entry),
  )) {
    const path = join(hooksFolder, name);
    if (!isFile(path) || calledScripts.has(resolveLink(path))) continue;
    const stem = basename(name, extname(name)).replace(
      /[.*+?^${}()|[\]\\]/g,
      '\\$&',
    );
    const imported = new RegExp(
      `^.*\\b(?:from|import|require|source)\\b.*\\b${stem}\\b`,
      'm',
    ).test(calledText);
    if (!calledText.includes(name) && !imported)
      add('unused-hook-script', name, { path: show(path) }, path);
  }
  return node('section', 'Leftovers', 'leftover', { children: leftovers });
}
