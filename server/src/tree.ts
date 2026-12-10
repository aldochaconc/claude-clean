import { realpathSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';

import type { Facts, Issue, Status, TreeNode } from './model.ts';

import {
  type Env,
  type PluginEntry,
  type PluginList,
  pluginsDir,
} from './env.ts';
import { hookItems, hookName, missingScripts, scriptsIn } from './hooks.ts';
import { leftoversSection } from './leftovers.ts';
import { memoryFiles, memoryNode } from './memory.ts';
import {
  asRecordNode,
  group,
  jsonKey,
  node,
  walk,
  withFile,
  withRow,
  withSecondaryFile,
} from './nodes.ts';
import { redact } from './redact.ts';
import {
  clearCliCache,
  cliEntries,
  contexts,
  decide,
  emptyComponents,
  type Layer,
  layers,
  layerValues,
  loadInstalled,
  markdownFiles,
  mcpjsonApproval,
  mcpServers,
  ownLayers,
  parentMemory,
  type PluginComponents,
  scanPlugin,
} from './scan.ts';
import { systemSection } from './system.ts';
import {
  asArray,
  asRecord,
  asString,
  byName,
  displayPath,
  exists,
  frontmatter,
  isDir,
  isFile,
  isRecord,
  isSymlink,
  type Json,
  listDir,
  mapWithConcurrency,
  mtimeMs,
  readJson,
} from './util.ts';

const TYPE_ORDER = [
  'skills',
  'agents',
  'commands',
  'hooks',
  'MCP',
  'memory',
  'settings',
  'files',
] as const;
type Parts = Record<PartType, TreeNode[]>;
type PartType = (typeof TYPE_ORDER)[number];
const SINGULAR = {
  agents: 'agent',
  commands: 'command',
  skills: 'skill',
} as const;
const CLI_CONCURRENCY = 6;

export interface BuildResult {
  /** Paths chezmoi manages. */
  chezmoiManaged: Set<string>;
  contexts: number;
  errors: string[];
  /** Paths the tree links: the only ones the file API serves. */
  files: Set<string>;
  root: TreeNode;
  version: string;
}

/**
 * Whether a plugin loads in a directory, and which settings layer decided it.
 */
interface PluginState {
  active: boolean;
  decidedBy: Layer | null;
  enabled: boolean | null;
  valueByLayer: Partial<Record<Layer, boolean>>;
}

type SkillOverride = { layer: Layer | null; value: unknown };

export async function build(
  env: Env,
  options: { fresh?: boolean } = {},
): Promise<BuildResult> {
  if (options.fresh) clearCliCache();
  const home = env.home;
  const show = (path: string) => displayPath(home, path);
  const installed = loadInstalled(env);
  const directories = contexts(env, installed);
  const chezmoiPending = env.chezmoiManaged();
  const versionPending = env.claudeVersion();
  const pluginLists = await mapWithConcurrency(
    directories,
    CLI_CONCURRENCY,
    (directory) => cliEntries(env, directory),
  );
  const cliByDirectory = new Map<string, PluginList>(
    directories.map((directory, index) => [directory, pluginLists[index]]),
  );
  const claudeJsonPath = join(home, '.claude.json');
  const claudeJson = asRecord(readJson(claudeJsonPath));
  const projectsState = asRecord(claudeJson.projects);
  const knownMarketplaces = asRecord(
    readJson(join(pluginsDir(env), 'known_marketplaces.json')),
  );
  const userSettingsPath = join(env.claudeDir, 'settings.json');
  const userSettings = asRecord(readJson(userSettingsPath));
  const userMemory = join(env.claudeDir, 'CLAUDE.md');
  const builtin = new Map<string, PluginEntry>(
    (cliByDirectory.get(home)?.entries ?? [])
      .filter((entry) => entry.id.endsWith('@builtin'))
      .map((entry) => [entry.id, entry]),
  );

  const pluginScans = new Map<
    string,
    { components: PluginComponents; manifest: Json }
  >();
  for (const entries of installed.values()) {
    for (const entry of entries) {
      if (
        entry.installPath &&
        !pluginScans.has(entry.installPath) &&
        isDir(entry.installPath)
      ) {
        pluginScans.set(entry.installPath, scanPlugin(entry.installPath));
      }
    }
  }
  const pluginContent = (pluginId: string) => {
    for (const entry of installed.get(pluginId) ?? []) {
      const scanned = entry.installPath
        ? pluginScans.get(entry.installPath)
        : undefined;
      if (scanned) return { root: entry.installPath!, ...scanned };
    }
    return { components: emptyComponents(), manifest: {} as Json, root: null };
  };
  const installsFor = (pluginId: string, directory: string) =>
    (installed.get(pluginId) ?? []).filter(
      (entry) =>
        entry.scope === 'user' ||
        entry.scope === 'managed' ||
        entry.projectPath === directory,
    );

  // Effective state per directory: plugins from the CLI, skill overrides from
  // the layers.
  const pluginStates = new Map<string, Map<string, PluginState>>();
  const skillOverrides = new Map<
    string,
    Map<string, [unknown, Layer | null]>
  >();
  for (const directory of directories) {
    const enabledByCli = new Set(
      cliByDirectory
        .get(directory)!
        .entries.filter((entry) => entry.enabled)
        .map((entry) => entry.id),
    );
    const enabledByLayer = layerValues(env, directory, 'enabledPlugins');
    const states = new Map<string, PluginState>();
    const pluginIds = new Set([
      ...installed.keys(),
      ...Object.values(enabledByLayer).flatMap((mapping) =>
        Object.keys(mapping!),
      ),
    ]);
    for (const pluginId of pluginIds) {
      if (pluginId.endsWith('@builtin')) continue;
      const valueByLayer: Partial<Record<Layer, boolean>> = {};
      for (const [layer, mapping] of Object.entries(enabledByLayer) as [
        Layer,
        Json,
      ][]) {
        if (pluginId in mapping)
          valueByLayer[layer] = Boolean(mapping[pluginId]);
      }
      const [enabled, decidedBy] = decide(valueByLayer);
      const active =
        enabledByCli.has(pluginId) &&
        installsFor(pluginId, directory).length > 0;
      states.set(pluginId, { active, decidedBy, enabled, valueByLayer });
    }
    pluginStates.set(directory, states);
    const overridesByLayer = layerValues(env, directory, 'skillOverrides');
    const overrides = new Map<string, [unknown, Layer | null]>();
    for (const mapping of Object.values(overridesByLayer)) {
      for (const skill of Object.keys(mapping!)) {
        const valueByLayer: Partial<Record<Layer, unknown>> = {};
        for (const [layer, layerMapping] of Object.entries(
          overridesByLayer,
        ) as [Layer, Json][]) {
          if (skill in layerMapping) valueByLayer[layer] = layerMapping[skill];
        }
        overrides.set(skill, decide(valueByLayer));
      }
    }
    skillOverrides.set(directory, overrides);
  }
  const activeIn = new Map<string, string[]>();
  for (const [directory, states] of pluginStates) {
    for (const [pluginId, state] of states)
      if (state.active)
        activeIn.set(pluginId, [...(activeIn.get(pluginId) ?? []), directory]);
  }

  const skillState = (
    status: Status,
    name: string,
    directory: string,
  ): [Status, null | SkillOverride] => {
    const override = skillOverrides.get(directory)!.get(name);
    if (status !== 'active' || !override) return [status, null];
    const [value, layer] = override;
    return [value === 'off' ? 'inactive' : 'partial', { layer, value }];
  };

  const hookNode = (
    event: string,
    matcher: string,
    command: string,
    status: Status,
    source: string,
    context: {
      declaringFile?: null | string;
      pluginRoot?: null | string;
      project?: null | string;
    } = {},
  ): TreeNode => {
    const missing = missingScripts(
      command,
      home,
      context.pluginRoot,
      context.project,
    );
    const script =
      scriptsIn(command, home, context.pluginRoot, context.project).find(
        ([, path]) => path && isFile(path),
      )?.[1] ?? null;
    const hook = node(
      'hook',
      `${event} · ${matcher} · ${hookName(command)}`,
      missing.length ? 'broken' : status,
      {
        facts: { command, event, matcher, source },
        issues: missing.length
          ? [{ code: 'missing-script', detail: missing.join(', ') }]
          : undefined,
      },
    );
    // the file that declares the hook, with the script it runs beside it
    if (isFile(context.declaringFile)) {
      return withSecondaryFile(
        withFile(hook, context.declaringFile, jsonKey(command).slice(1, -1)),
        script,
        'script',
      );
    }
    return withFile(hook, script);
  };

  const serverNode = (
    kind: 'lsp' | 'mcp',
    name: string,
    config: Json,
    status: Status,
    source: string,
    context: { facts?: Facts; file?: null | string; issues?: Issue[] } = {},
  ): TreeNode => {
    const transport = asString(config.type) || (config.command ? 'stdio' : '?');
    const target = asString(config.command) || asString(config.url);
    return withFile(
      node(kind, `${name} · ${transport} · ${target}`, status, {
        facts: { source, ...context.facts, config: redact(config) },
        issues: context.issues,
      }),
      context.file,
      jsonKey(name),
    );
  };

  // A plugin under the directory where it was installed; a user-scope plugin
  // hangs from $HOME.
  const pluginNode = (pluginId: string, directory: string): TreeNode => {
    const dir = show(directory);
    const state = pluginStates.get(directory)!.get(pluginId);
    const at = pluginId.indexOf('@');
    const shortName = at < 0 ? pluginId : pluginId.slice(0, at);
    const marketplace = at < 0 ? '' : pluginId.slice(at + 1);
    const status: Status = state?.active
      ? 'active'
      : (installed.get(pluginId)?.length ?? 0) > 0
        ? 'inactive'
        : 'broken';
    const { components, manifest, root } = pluginContent(pluginId);
    const children: TreeNode[] = [];
    for (const kind of ['skills', 'agents', 'commands'] as const) {
      const items = components[kind].map(([name, description, file]) => {
        const qualified = `${shortName}:${name}`;
        const [itemStatus, override] =
          kind === 'skills'
            ? skillState(status, qualified, directory)
            : [status, null];
        const facts: Facts = { description };
        if (override) facts.override = override;
        facts.path = show(file);
        const label = kind === 'commands' ? `/${name}` : qualified;
        return withFile(
          withRow(
            node(SINGULAR[kind], label, itemStatus, { facts }),
            dir,
            marketplace,
            shortName,
            SINGULAR[kind],
            name,
          ),
          file,
        );
      });
      if (items.length) children.push(group(kind, items));
    }
    if (components.hooks.length) {
      const declaringFile = root ? join(root, 'hooks', 'hooks.json') : null;
      children.push(
        group(
          'hooks',
          components.hooks.map(([event, matcher, command]) =>
            withRow(
              hookNode(event, matcher, command, status, pluginId, {
                declaringFile,
                pluginRoot: root,
              }),
              dir,
              marketplace,
              shortName,
              'hook',
              `${event} · ${matcher}`,
            ),
          ),
        ),
      );
    }
    for (const [kind, fileName] of [
      ['mcp', '.mcp.json'],
      ['lsp', '.lsp.json'],
    ] as const) {
      if (!components[kind].length) continue;
      children.push(
        group(
          kind.toUpperCase(),
          components[kind].map(([name, config]) =>
            withRow(
              serverNode(kind, name, config, status, pluginId, {
                file: root ? join(root, fileName) : null,
              }),
              dir,
              marketplace,
              shortName,
              kind,
              name,
            ),
          ),
        ),
      );
    }
    const issues: Issue[] = [];
    if (status === 'broken') issues.push({ code: 'not-installed' });
    if (root && isDir(dirname(root))) {
      const versionsFolder = dirname(root);
      const newerVersions = listDir(versionsFolder).filter((version) => {
        const path = join(versionsFolder, version);
        return isDir(path) && path !== root && mtimeMs(path) > mtimeMs(root);
      });
      if (newerVersions.length)
        issues.push({
          code: 'update-pending',
          detail: newerVersions.join(', '),
        });
    }
    const componentCounts = Object.fromEntries(
      Object.entries(components)
        .filter(([, items]) => items.length)
        .map(([kind, items]) => [kind, items.length]),
    );
    const plugin = withRow(
      node('plugin', shortName, status, {
        children,
        facts: {
          activeIn: (activeIn.get(pluginId) ?? []).map(show),
          components: componentCounts,
          decidedBy: state?.decidedBy ?? null,
          description: asString(manifest.description),
          installs: installsFor(pluginId, directory).map((entry) => {
            const version = asString(entry.version);
            const where = show(entry.projectPath ?? home);
            return `${asString(entry.scope)} v${version} · ${where}`;
          }),
          layerValues: state?.valueByLayer ?? {},
        },
        issues,
      }),
      dir,
      marketplace,
      shortName,
      'plugin',
      shortName,
    );
    const manifestFile = root
      ? join(root, '.claude-plugin', 'plugin.json')
      : null;
    // Its state is defined by the enabledPlugins entry of the deciding layer;
    // its content by the manifest.
    const decidingFile = state?.decidedBy
      ? layers(env, directory).find(([layer]) => layer === state.decidedBy)?.[1]
      : undefined;
    const linked = decidingFile
      ? withFile(plugin, decidingFile, jsonKey(pluginId))
      : withFile(plugin, manifestFile);
    return withSecondaryFile(linked, manifestFile, 'manifest');
  };

  /**
   * Marketplace nodes for what was installed in a directory; at $HOME that
   * includes every user-scope plugin.
   */
  const marketplaceNodes = (directory: string): TreeNode[] => {
    const isHome = directory === home;
    const states = pluginStates.get(directory)!;
    const enabledIds = [...states]
      .filter(([, state]) => state.enabled)
      .map(([pluginId]) => pluginId);
    const pluginIds = new Set([...installed.keys(), ...enabledIds]);
    const pluginsByMarketplace = new Map<string, TreeNode[]>();
    for (const pluginId of [...pluginIds].sort()) {
      const entries = installed.get(pluginId) ?? [];
      let belongsHere =
        entries.some((entry) => entry.projectPath === directory) ||
        (isHome && entries.some((entry) => entry.scope === 'user'));
      // enabled but not installed: it belongs where the deciding layer lives
      if (!entries.length) {
        const decidedBy = states.get(pluginId)?.decidedBy;
        belongsHere =
          isHome || decidedBy === 'project' || decidedBy === 'local';
      }
      if (!belongsHere) continue;
      const marketplace = pluginId.includes('@')
        ? pluginId.slice(pluginId.indexOf('@') + 1)
        : '';
      pluginsByMarketplace.set(marketplace, [
        ...(pluginsByMarketplace.get(marketplace) ?? []),
        pluginNode(pluginId, directory),
      ]);
    }
    return [...pluginsByMarketplace.keys()].sort().map((marketplace) => {
      const plugins = pluginsByMarketplace.get(marketplace)!;
      const status: Status = plugins.some(
        (plugin) => plugin.status === 'active',
      )
        ? 'active'
        : plugins.every((plugin) => plugin.status === 'broken')
          ? 'broken'
          : 'inactive';
      const info = knownMarketplaces[marketplace];
      const location = isRecord(info) ? asString(info.installLocation) : '';
      return withFile(
        withRow(
          node('marketplace', marketplace, status, {
            children: plugins,
            facts: isRecord(info) ? { config: redact(info) } : {},
            issues: isRecord(info)
              ? undefined
              : [{ code: 'marketplace-unregistered' }],
          }),
          show(directory),
          marketplace,
          '',
          'marketplace',
          marketplace,
        ),
        location ? join(location, '.claude-plugin', 'marketplace.json') : null,
      );
    });
  };

  /**
   * A settings file is a leaf: its keys are read in the file. What it loads has
   * its own node elsewhere.
   */
  const settingsFileNode = (
    label: string,
    path: string,
    dir: string,
  ): null | TreeNode => {
    const settings = readJson(path);
    if (!isRecord(settings)) return null;
    let status: Status = 'active';
    const issues: Issue[] = [];
    let statusLineScript: null | string = null;
    if ('__error__' in settings) {
      status = 'broken';
      issues.push({
        code: 'invalid-json',
        detail: asString(settings.__error__),
      });
    }
    if (isRecord(settings.statusLine)) {
      const command = asString(settings.statusLine.command);
      statusLineScript =
        scriptsIn(command, home).find(
          ([, script]) => script && isFile(script),
        )?.[1] ?? null;
      const missing = missingScripts(command, home);
      if (missing.length) {
        status = 'broken';
        issues.push({
          code: 'statusline-missing-script',
          detail: missing.join(', '),
        });
      }
    }
    const settingsNode = withFile(
      withRow(
        node('settings', `${label} · ${show(path)}`, status, {
          facts: {
            keys: Object.keys(settings).filter((key) => key !== '__error__'),
          },
          issues,
        }),
        dir,
        '',
        '',
        'settings',
        show(path),
      ),
      path,
    );
    return withSecondaryFile(settingsNode, statusLineScript, 'statusline');
  };

  const skillNode = (
    name: string,
    skillFolder: string,
    directory: string,
    dir: string,
  ): TreeNode => {
    const [status, override] = skillState('active', name, directory);
    const facts: Facts = {
      description: frontmatter(join(skillFolder, 'SKILL.md')).description ?? '',
    };
    if (override) facts.override = override;
    facts.path = show(skillFolder);
    if (isSymlink(skillFolder))
      facts.linkTarget = show(resolveLink(skillFolder));
    return withFile(
      withRow(
        node('skill', name, status, { facts }),
        dir,
        '',
        '',
        'skill',
        name,
      ),
      join(skillFolder, 'SKILL.md'),
    );
  };

  const markdownNodes = (
    kind: 'agents' | 'commands',
    folder: string,
    dir: string,
  ): TreeNode[] =>
    markdownFiles(folder).map((file) => {
      const stem = basename(file, '.md');
      return withFile(
        withRow(
          node(SINGULAR[kind], stem, 'active', {
            facts: {
              description: frontmatter(file).description ?? '',
              path: show(file),
            },
          }),
          dir,
          '',
          '',
          SINGULAR[kind],
          stem,
        ),
        file,
      );
    });

  /** What the user scope sets up by hand, drawn under $HOME. */
  const userParts = (directory: string, dir: string): Parts => {
    const parts = emptyParts();
    const skillsFolder = join(env.claudeDir, 'skills');
    for (const name of listDir(skillsFolder)) {
      const skillFolder = join(skillsFolder, name);
      if (
        name === 'synced' ||
        name === '.trash' ||
        !exists(join(skillFolder, 'SKILL.md'))
      )
        continue;
      parts.skills.push(skillNode(name, skillFolder, directory, dir));
    }
    for (const kind of ['agents', 'commands'] as const)
      parts[kind].push(...markdownNodes(kind, join(env.claudeDir, kind), dir));
    for (const [event, matcher, command] of hookItems(userSettings.hooks)) {
      const hook = hookNode(
        event,
        matcher,
        command,
        'active',
        show(userSettingsPath),
        {
          declaringFile: userSettingsPath,
        },
      );
      parts.hooks.push(
        withRow(hook, dir, '', '', 'hook', `${event} · ${matcher}`),
      );
    }
    for (const [name, config] of Object.entries(
      mcpServers(claudeJson.mcpServers),
    )) {
      const server = serverNode(
        'mcp',
        name,
        config,
        'active',
        `${show(claudeJsonPath)} · user`,
        {
          file: claudeJsonPath,
        },
      );
      parts.MCP.push(withRow(server, dir, '', '', 'mcp', name));
    }
    for (const [name, config] of Object.entries(
      mcpServers(userSettings.mcpServers),
    )) {
      const server = serverNode(
        'mcp',
        name,
        config,
        'broken',
        show(userSettingsPath),
        {
          file: userSettingsPath,
          issues: [{ code: 'mcp-in-settings' }],
        },
      );
      parts.MCP.push(withRow(server, dir, '', '', 'mcp', name));
    }
    parts.memory.push(
      withRow(
        memoryNode(home, userMemory),
        dir,
        '',
        '',
        'memory',
        show(userMemory),
      ),
    );
    const settingsNode = settingsFileNode('user', userSettingsPath, dir);
    if (settingsNode) parts.settings.push(settingsNode);
    return parts;
  };

  /**
   * What a directory adds by hand: its settings layers, .claude folders,
   * .mcp.json and memory.
   */
  const ownParts = (directory: string, dir: string): Parts => {
    const parts = emptyParts();
    const isHome = directory === home;
    const claudeFolder = join(directory, '.claude');
    if (!isHome) {
      const skillsFolder = join(claudeFolder, 'skills');
      for (const name of listDir(skillsFolder)) {
        if (!name.startsWith('.'))
          parts.skills.push(
            skillNode(name, join(skillsFolder, name), directory, dir),
          );
      }
      for (const kind of ['agents', 'commands'] as const)
        parts[kind].push(...markdownNodes(kind, join(claudeFolder, kind), dir));
      for (const folderName of ['hooks', 'workflows', 'output-styles']) {
        const folder = join(claudeFolder, folderName);
        if (!isDir(folder)) continue;
        const files = listDir(folder)
          .filter((name) => !name.startsWith('.'))
          .map((name) =>
            withFile(
              node('file', name, 'info', {
                facts: { path: show(join(folder, name)) },
              }),
              join(folder, name),
            ),
          );
        parts.files.push(
          withRow(
            group(`.claude/${folderName}`, files),
            dir,
            '',
            '',
            'files',
            `.claude/${folderName}`,
          ),
        );
      }
    }
    for (const [layer, path] of ownLayers(env, directory)) {
      for (const [event, matcher, command] of hookItems(
        asRecord(readJson(path)).hooks,
      )) {
        const hook = hookNode(
          event,
          matcher,
          command,
          'active',
          `${layer} · ${show(path)}`,
          {
            declaringFile: path,
            project: directory,
          },
        );
        parts.hooks.push(
          withRow(hook, dir, '', '', 'hook', `${event} · ${matcher}`),
        );
      }
      const settingsNode = settingsFileNode(layer, path, dir);
      if (settingsNode) parts.settings.push(settingsNode);
    }
    const projectState = asRecord(projectsState[directory]);
    const [approved, rejected] = mcpjsonApproval(env, projectState, directory);
    const mcpJsonPath = join(directory, '.mcp.json');
    for (const [name, config] of Object.entries(
      mcpServers(readJson(mcpJsonPath)),
    )) {
      const status: Status = rejected.has(name)
        ? 'inactive'
        : approved.has(name) || approved.has('*')
          ? 'active'
          : 'partial';
      const facts: Facts =
        status === 'partial'
          ? { approval: 'pending' }
          : status === 'active'
            ? {
                approval: 'approved',
                decidedIn: approved.get(name) ?? approved.get('*'),
              }
            : { approval: 'rejected', decidedIn: rejected.get(name) };
      const server = serverNode(
        'mcp',
        name,
        config,
        status,
        `${show(mcpJsonPath)} · project`,
        {
          facts,
          file: mcpJsonPath,
        },
      );
      parts.MCP.push(withRow(server, dir, '', '', 'mcp', name));
    }
    for (const [name, config] of Object.entries(
      mcpServers(projectState.mcpServers),
    )) {
      const server = serverNode(
        'mcp',
        name,
        config,
        'active',
        `${show(claudeJsonPath)} · projects · local`,
        {
          file: claudeJsonPath,
        },
      );
      parts.MCP.push(withRow(server, dir, '', '', 'mcp', name));
    }
    for (const name of asArray(projectState.disabledMcpServers).map((value) =>
      asString(value),
    )) {
      const server = withFile(
        node('mcp', name, 'inactive', {
          facts: {
            disabledIn: `${show(claudeJsonPath)} · projects.disabledMcpServers`,
          },
        }),
        claudeJsonPath,
        jsonKey(name),
      );
      parts.MCP.push(withRow(server, dir, '', '', 'mcp', name));
    }
    for (const name of [
      'CLAUDE.md',
      'CLAUDE.local.md',
      join('.claude', 'CLAUDE.md'),
    ]) {
      const path = join(directory, name);
      if (isFile(path) && path !== userMemory)
        parts.memory.push(
          withRow(memoryNode(home, path), dir, '', '', 'memory', name),
        );
    }
    if (isHome) {
      const themes = join(env.claudeDir, 'themes');
      if (isDir(themes)) {
        const themeFiles = listDir(themes).map((name) =>
          withFile(
            node('file', name, 'info', {
              facts: { path: show(join(themes, name)) },
            }),
            join(themes, name),
          ),
        );
        parts.files.push(
          withRow(group('themes', themeFiles), dir, '', '', 'files', 'themes'),
        );
      }
      const declined = asArray(claudeJson.declinedPlugins).map((value) =>
        asString(value),
      );
      if (declined.length) {
        parts.files.push(
          asRecordNode(
            group(
              'declined plugins',
              declined.map((pluginId) =>
                withFile(
                  node('plugin', pluginId, 'inactive'),
                  claudeJsonPath,
                  jsonKey(pluginId),
                ),
              ),
            ),
          ),
        );
      }
      const claudeDirEntries = listDir(env.claudeDir).map((name) => {
        const path = join(env.claudeDir, name);
        const entry = node('file', name + (isDir(path) ? '/' : ''), 'info', {
          facts: { modified: formatMinute(mtimeMs(path)), path: show(path) },
        });
        return name === '.credentials.json' ? entry : withFile(entry, path);
      });
      parts.files.push(
        asRecordNode(
          withRow(
            group(show(env.claudeDir), claudeDirEntries),
            dir,
            '',
            '',
            'files',
            show(env.claudeDir),
          ),
        ),
      );
    }
    return parts;
  };

  /**
   * Typed groups of what a directory sets up without a plugin; at $HOME the
   * user layer comes first.
   */
  const configuredByHand = (directory: string): TreeNode[] => {
    const dir = show(directory);
    let parts = ownParts(directory, dir);
    if (directory === home) {
      const userLayer = userParts(directory, dir);
      for (const type of TYPE_ORDER) userLayer[type].push(...parts[type]);
      parts = userLayer;
    }
    // AGENTS.md is memory only when a loaded CLAUDE.md imports it, and then it
    // is drawn under that file.
    const agentsMd = join(directory, 'AGENTS.md');
    if (isFile(agentsMd)) {
      const loaded = new Set<string>();
      for (const memory of parts.memory) memoryFiles(memory, loaded);
      if (!loaded.has(resolveLink(agentsMd))) {
        parts.files.push(
          withFile(
            withRow(
              node('file', 'AGENTS.md', 'info', {
                facts: { path: show(agentsMd) },
              }),
              dir,
              '',
              '',
              'file',
              'AGENTS.md',
            ),
            agentsMd,
          ),
        );
      }
    }
    return TYPE_ORDER.filter((type) => parts[type].length).map((type) =>
      group(type, parts[type]),
    );
  };

  const directoryInfo = (directory: string): [Status, Facts, Issue[]] => {
    const states = pluginStates.get(directory)!;
    const activeCount =
      [...states.values()].filter((state) => state.active).length +
      [...builtin.values()].filter((entry) => entry.enabled).length;
    const installedHere = [...installed.values()].filter((entries) =>
      entries.some((entry) => entry.projectPath === directory),
    ).length;
    const userEnabled = asRecord(userSettings.enabledPlugins);
    const differsFromUser = [...states]
      .filter(
        ([pluginId, state]) =>
          state.active !==
          (Boolean(userEnabled[pluginId]) &&
            installsFor(pluginId, directory).length > 0),
      )
      .map(([pluginId]) => pluginId)
      .sort();
    const ownConfig = ownLayers(env, directory)
      .filter(([, path]) => isFile(path))
      .map(([, path]) => relative(directory, path));
    ownConfig.push(
      ...['.mcp.json', 'CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md'].filter(
        (name) => isFile(join(directory, name)),
      ),
    );
    if (directory !== home) {
      ownConfig.push(
        ...['skills', 'agents', 'commands', 'hooks', 'workflows']
          .filter((name) => isDir(join(directory, '.claude', name)))
          .map((name) => `.claude/${name}`),
      );
    }
    const ownOverrides = [...skillOverrides.get(directory)!]
      .filter(([, [, layer]]) => layer === 'local' || layer === 'project')
      .sort(([left], [right]) => byName(left, right))
      .map(
        ([skill, [value, layer]]) => `${skill}: ${asText(value)} · ${layer}`,
      );
    const cliError = cliByDirectory.get(directory)!.error;
    const status: Status =
      ownConfig.length || installedHere ? 'active' : 'info';
    return [
      status,
      {
        active: activeCount,
        differsFromUser,
        installedHere,
        ownConfig,
        parentMemory: parentMemory(env, directory).map(show),
        path: show(directory),
        skillOverrides: ownOverrides,
      },
      cliError ? [{ code: 'cli-error', detail: cliError }] : [],
    ];
  };

  /**
   * A folder on the way to the directories where sessions ran; `directory` is
   * set when one ran in it.
   */
  interface FolderLevel {
    directory?: string;
    subfolders: Map<string, FolderLevel>;
  }
  const underHome: FolderLevel = { subfolders: new Map() };
  const outsideHome: FolderLevel = { subfolders: new Map() };
  for (const directory of directories) {
    if (directory === home) {
      underHome.directory = directory;
      continue;
    }
    const isUnderHome = directory.startsWith(home + '/');
    let level = isUnderHome ? underHome : outsideHome;
    for (const segment of (isUnderHome
      ? directory.slice(home.length + 1)
      : directory
    )
      .split('/')
      .filter(Boolean)) {
      let next = level.subfolders.get(segment);
      if (!next)
        level.subfolders.set(segment, (next = { subfolders: new Map() }));
      level = next;
    }
    level.directory = directory;
  }
  const sortedSubfolders = (level: FolderLevel) =>
    [...level.subfolders].sort(([left], [right]) => byName(left, right));
  const folderNode = (name: string, level: FolderLevel): TreeNode => {
    let directory = level.directory;
    let subfolders = sortedSubfolders(level);
    while (directory === undefined && subfolders.length === 1) {
      // a chain of plain folders collapses into one node
      const [segment, only] = subfolders[0];
      name = `${name}/${segment}`;
      directory = only.directory;
      subfolders = sortedSubfolders(only);
    }
    const subfolderNodes = subfolders.map(([segment, sub]) =>
      folderNode(segment, sub),
    );
    if (directory === undefined)
      return node('folder', `${name}/`, 'group', {
        children: subfolderNodes,
        open: true,
      });
    const [status, facts, issues] = directoryInfo(directory);
    return withRow(
      node('directory', directory === home ? '$HOME' : `${name}/`, status, {
        children: [
          ...marketplaceNodes(directory),
          ...configuredByHand(directory),
          ...subfolderNodes,
        ],
        facts,
        issues,
        open: true,
      }),
      show(directory),
      '',
      '',
      'directory',
      show(directory),
    );
  };

  const version = await versionPending;
  const root = node('root', `Claude Code ${version}`, 'group', {
    children: [
      systemSection(env, builtin),
      folderNode('$HOME', underHome),
      ...sortedSubfolders(outsideHome).map(([segment, level]) =>
        folderNode(`/${segment}`, level),
      ),
      leftoversSection(
        env,
        installed,
        knownMarketplaces,
        directories,
        projectsState,
      ),
    ],
    open: true,
  });
  const files = new Set<string>();
  for (const treeNode of walk(root)) {
    if (treeNode.file) files.add(treeNode.file.path);
    if (treeNode.secondaryFile) files.add(treeNode.secondaryFile.path);
  }
  return {
    chezmoiManaged: await chezmoiPending,
    contexts: directories.length,
    errors: [...cliByDirectory]
      .filter(([, list]) => list.error)
      .map(([directory, list]) => `${show(directory)}: ${list.error}`),
    files,
    root,
    version,
  };
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function emptyParts(): Parts {
  return {
    agents: [],
    commands: [],
    files: [],
    hooks: [],
    MCP: [],
    memory: [],
    settings: [],
    skills: [],
  };
}

function formatMinute(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, '0');
  const day = [date.getFullYear(), date.getMonth() + 1, date.getDate()];
  const time = [date.getHours(), date.getMinutes()];
  return `${day.map(pad).join('-')} ${time.map(pad).join(':')}`;
}

function resolveLink(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}
