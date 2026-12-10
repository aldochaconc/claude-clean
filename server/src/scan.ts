import { join, relative, resolve, sep } from 'node:path';

import { type Env, type PluginList, pluginsDir } from './env.ts';
import { type HookItem, hookItems } from './hooks.ts';
import {
  asArray,
  asRecord,
  asString,
  byName,
  displayPath,
  frontmatter,
  isDir,
  isFile,
  isRecord,
  type Json,
  listDir,
  mtimeMs,
  readJson,
  walkFiles,
} from './util.ts';

/** Highest precedence first, as Claude Code merges them. */
export const PRECEDENCE = [
  'managed',
  'remote',
  'local',
  'project',
  'user',
] as const;
/** Server name → where the decision was made. */
export type Approval = Map<string, string>;

/** Plugin id → its installs, from installed_plugins.json. */
export type Installed = Map<string, InstallEntry[]>;

export interface InstallEntry {
  [key: string]: unknown;
  installPath?: string;
  projectPath?: string;
  scope?: string;
  version?: string;
}

export type Layer = (typeof PRECEDENCE)[number];

/**
 * Directories where a session ran or a plugin was installed for a project, plus
 * $HOME.
 */
export function contexts(env: Env, installed: Installed): string[] {
  const found = new Set([env.home]);
  for (const project of Object.keys(
    asRecord(asRecord(readJson(join(env.home, '.claude.json'))).projects),
  ))
    found.add(project);
  for (const entries of installed.values())
    for (const entry of entries)
      if (entry.projectPath) found.add(entry.projectPath);
  return [...found].filter((directory) => isDir(directory)).sort();
}

/** The value of the highest-precedence layer that sets it, and that layer. */
export function decide<Value>(
  valuesByLayer: Partial<Record<Layer, Value>>,
): [null | Value, Layer | null] {
  for (const layer of PRECEDENCE)
    if (layer in valuesByLayer) return [valuesByLayer[layer] as Value, layer];
  return [null, null];
}

export function layers(env: Env, directory: string): [Layer, string][] {
  return [
    ['managed', join(env.managedDir, 'managed-settings.json')],
    ['remote', join(env.claudeDir, 'remote-settings.json')],
    ['user', join(env.claudeDir, 'settings.json')],
    ['project', join(directory, '.claude', 'settings.json')],
    ['local', join(directory, '.claude', 'settings.local.json')],
  ];
}

/**
 * {layer: mapping} for a mapping-valued settings key (enabledPlugins,
 * skillOverrides).
 */
export function layerValues(
  env: Env,
  directory: string,
  key: string,
): Partial<Record<Layer, Json>> {
  const valuesByLayer: Partial<Record<Layer, Json>> = {};
  const readPaths = new Set<string>();
  for (const [layer, path] of layers(env, directory)) {
    if (readPaths.has(path)) continue;
    readPaths.add(path);
    const settings = readJson(path);
    if (isRecord(settings) && isRecord(settings[key]))
      valuesByLayer[layer] = settings[key];
  }
  return valuesByLayer;
}

export function loadInstalled(env: Env): Installed {
  const plugins = asRecord(
    asRecord(readJson(join(pluginsDir(env), 'installed_plugins.json'))).plugins,
  );
  const installed: Installed = new Map();
  for (const [pluginId, entries] of Object.entries(plugins)) {
    if (Array.isArray(entries))
      installed.set(pluginId, entries.filter(isRecord) as InstallEntry[]);
  }
  return installed;
}

/**
 * Approval of the servers in <directory>/.mcp.json, approved and rejected.
 * Every settings layer can decide, and so can the project's entry in
 * ~/.claude.json; enableAllProjectMcpServers approves them all under the key
 * "*". A rejection wins.
 */
export function mcpjsonApproval(
  env: Env,
  projectState: Json,
  directory: string,
): [approved: Approval, rejected: Approval] {
  const approved: Approval = new Map();
  const rejected: Approval = new Map();
  const sources: [settings: Json, where: string][] = [];
  for (const [, path] of layers(env, directory)) {
    const settings = readJson(path);
    if (isRecord(settings))
      sources.push([settings, displayPath(env.home, path)]);
  }
  sources.push([projectState, '$HOME/.claude.json']);
  for (const [settings, where] of sources) {
    for (const name of asArray(settings.enabledMcpjsonServers).map((value) =>
      asString(value),
    )) {
      if (!approved.has(name)) approved.set(name, where);
    }
    for (const name of asArray(settings.disabledMcpjsonServers).map((value) =>
      asString(value),
    )) {
      if (!rejected.has(name)) rejected.set(name, where);
    }
    if (settings.enableAllProjectMcpServers === true && !approved.has('*'))
      approved.set('*', `${where} · enableAllProjectMcpServers`);
  }
  return [approved, rejected];
}

/**
 * The project and local files of a directory; in $HOME the project file is the
 * user file, so it is left out.
 */
export function ownLayers(env: Env, directory: string): [Layer, string][] {
  const userSettings = join(env.claudeDir, 'settings.json');
  return layers(env, directory).filter(
    ([layer, path]) =>
      (layer === 'project' || layer === 'local') && path !== userSettings,
  );
}

const pluginListCache = new Map<
  string,
  { result: PluginList; signature: string }
>();

export type Component = [name: string, description: string, file: string];

export interface PluginComponents {
  agents: Component[];
  commands: Component[];
  hooks: HookItem[];
  lsp: [name: string, config: Json][];
  mcp: [name: string, config: Json][];
  skills: Component[];
}

export function clearCliCache(): void {
  pluginListCache.clear();
}

/**
 * `claude plugin list --json` in a directory, cached until a file it depends on
 * changes.
 */
export async function cliEntries(
  env: Env,
  directory: string,
): Promise<PluginList> {
  const dependencies = [
    ...layers(env, directory).map(([, path]) => path),
    join(pluginsDir(env), 'installed_plugins.json'),
    join(pluginsDir(env), 'known_marketplaces.json'),
  ];
  const signature = dependencies.map(mtimeMs).join(',');
  const cached = pluginListCache.get(directory);
  if (cached && cached.signature === signature) return cached.result;
  const result = await env.pluginList(directory);
  pluginListCache.set(directory, { result, signature });
  return result;
}

export function emptyComponents(): PluginComponents {
  return { agents: [], commands: [], hooks: [], lsp: [], mcp: [], skills: [] };
}

export function markdownFiles(directory: string): string[] {
  return walkFiles(directory, (name) => name.endsWith('.md'));
}

/**
 * Server name → configuration, from a file that holds `{ mcpServers: {...} }`
 * or the mapping itself.
 */
export function mcpServers(config: unknown): Record<string, Json> {
  if (!isRecord(config)) return {};
  const servers = 'mcpServers' in config ? config.mcpServers : config;
  if (!isRecord(servers)) return {};
  return Object.fromEntries(
    Object.entries(servers).filter(([, server]) => isRecord(server)),
  ) as Record<string, Json>;
}

/**
 * CLAUDE.md files of the folders between $HOME and a directory, which a session
 * started there also loads.
 */
export function parentMemory(env: Env, directory: string): string[] {
  const homeSegments = env.home.split('/').filter(Boolean);
  const segments = directory.split('/').filter(Boolean);
  const userMemory = join(env.claudeDir, 'CLAUDE.md');
  const found: string[] = [];
  for (let depth = homeSegments.length; depth < segments.length; depth++) {
    const ancestor = '/' + segments.slice(0, depth).join('/');
    for (const name of [
      'CLAUDE.md',
      'CLAUDE.local.md',
      join('.claude', 'CLAUDE.md'),
    ]) {
      const path = join(ancestor, name);
      if (isFile(path) && path !== userMemory) found.push(path);
    }
  }
  return found;
}

export function scanPlugin(pluginRoot: string): {
  components: PluginComponents;
  manifest: Json;
} {
  const manifest = asRecord(
    readJson(join(pluginRoot, '.claude-plugin', 'plugin.json')),
  );
  const components = emptyComponents();
  for (const folder of componentPaths(pluginRoot, manifest.skills, 'skills')) {
    const skillFiles = isFile(join(folder, 'SKILL.md'))
      ? [join(folder, 'SKILL.md')]
      : listDir(folder)
          .map((name) => join(folder, name, 'SKILL.md'))
          .filter((file) => isFile(file));
    for (const file of skillFiles) {
      const fields = frontmatter(file);
      components.skills.push([
        fields.name || file.split(sep).at(-2)!,
        fields.description ?? '',
        file,
      ]);
    }
  }
  for (const kind of ['agents', 'commands'] as const) {
    for (const folder of componentPaths(pluginRoot, manifest[kind], kind)) {
      const files = isFile(folder)
        ? [folder]
        : walkFiles(folder, (name) => name.endsWith('.md'));
      for (const file of files) {
        const fields = frontmatter(file);
        const nameFromPath =
          file === folder
            ? file.split(sep).at(-1)!.replace(/\.md$/, '')
            : relative(folder, file).replace(/\.md$/, '').split(sep).join(':');
        components[kind].push([
          fields.name || nameFromPath,
          fields.description ?? '',
          file,
        ]);
      }
    }
  }
  const manifestHooks = manifest.hooks;
  const hookFiles = [join(pluginRoot, 'hooks', 'hooks.json')];
  if (typeof manifestHooks === 'string')
    hookFiles.push(join(pluginRoot, manifestHooks));
  else
    for (const path of asArray(manifestHooks))
      if (typeof path === 'string') hookFiles.push(join(pluginRoot, path));
  const hookConfigs: unknown[] = [...new Set(hookFiles)]
    .filter((path) => isFile(path))
    .map(readJson);
  if (isRecord(manifestHooks)) hookConfigs.push(manifestHooks);
  for (const config of hookConfigs) {
    if (isRecord(config))
      components.hooks.push(
        ...hookItems('hooks' in config ? config.hooks : config),
      );
  }
  for (const [kind, manifestKey, defaultFile] of [
    ['mcp', 'mcpServers', '.mcp.json'],
    ['lsp', 'lspServers', '.lsp.json'],
  ] as const) {
    const declared = manifest[manifestKey];
    let servers = isFile(join(pluginRoot, defaultFile))
      ? mcpServers(readJson(join(pluginRoot, defaultFile)))
      : {};
    if (typeof declared === 'string')
      servers = {
        ...servers,
        ...mcpServers(readJson(join(pluginRoot, declared))),
      };
    else if (isRecord(declared))
      servers = { ...servers, ...mcpServers(declared) };
    components[kind] = Object.entries(servers).sort(([left], [right]) =>
      byName(left, right),
    );
  }
  return { components, manifest };
}

/**
 * Component folders of a plugin: the default one and those the manifest names,
 * normalized so that `skills`, `./skills` and `./skills/` count once.
 */
function componentPaths(
  pluginRoot: string,
  manifestValue: unknown,
  defaultFolder: string,
): string[] {
  const paths = [resolve(pluginRoot, defaultFolder)];
  const declared =
    typeof manifestValue === 'string'
      ? [manifestValue]
      : asArray(manifestValue);
  for (const path of declared)
    if (typeof path === 'string') paths.push(resolve(pluginRoot, path));
  return [...new Set(paths)];
}
