import { join } from 'node:path';

import type { TreeNode } from './model.ts';

import { type Env, type PluginEntry, pluginsDir } from './env.ts';
import {
  asRecordNode,
  group,
  node,
  providedBy,
  withFile,
  withRow,
} from './nodes.ts';
import { redact } from './redact.ts';
import {
  asArray,
  asRecord,
  asString,
  byName,
  displayPath,
  frontmatter,
  isDir,
  isRecord,
  listDir,
  mtimeMs,
  readJson,
} from './util.ts';

const SYSTEM = 'System';

/**
 * What ships with Claude Code or arrives with the account. It applies in every
 * directory.
 */
export function systemSection(
  env: Env,
  builtin: Map<string, PluginEntry>,
): TreeNode {
  const children: TreeNode[] = [];
  const builtinPlugins = [...builtin.entries()]
    .sort(([left], [right]) => byName(left, right))
    .map(([pluginId, entry]) => {
      const shortName = pluginId.split('@')[0];
      return withRow(
        node('plugin', shortName, entry.enabled ? 'active' : 'inactive', {
          facts: { config: redact(entry), scope: asString(entry.scope) },
        }),
        SYSTEM,
        'builtin',
        shortName,
        'plugin',
        shortName,
      );
    });
  children.push(providedBy(group('Builtin plugins', builtinPlugins), 'binary'));

  const account: TreeNode[] = [];
  const syncedSkills = join(env.claudeDir, 'skills', 'synced');
  const lastSync = (bucket: string) =>
    mtimeMs(join(bucket, '.last-complete-round'));
  const buckets = listDir(syncedSkills)
    .map((name) => join(syncedSkills, name))
    .filter((path) => isDir(path))
    .sort((left, right) => lastSync(right) - lastSync(left));
  buckets.forEach((bucket, index) => {
    const bucketId = bucket.split('/').at(-1)!;
    const inUse = index === 0;
    const skills = listDir(bucket)
      .filter((name) => isDir(join(bucket, name)))
      .map((skill) =>
        withFile(
          withRow(
            node(
              'skill',
              `anthropic-skills:${skill}`,
              inUse ? 'active' : 'inactive',
              {
                facts: {
                  description:
                    frontmatter(join(bucket, skill, 'SKILL.md')).description ??
                    '',
                },
              },
            ),
            SYSTEM,
            'claude.ai',
            'anthropic-skills',
            'skill',
            skill,
          ),
          join(bucket, skill, 'SKILL.md'),
        ),
      );
    // The bucket with the latest completed sync is the one sessions use
    // (inferred from .last-complete-round).
    const bucketNode = group(
      `Synced skills · ${bucketId.slice(0, 8)}`,
      skills,
      {
        facts: { bucket: bucketId, inUse },
        status: inUse ? 'active' : 'inactive',
      },
    );
    account.push(
      inUse ? providedBy(bucketNode, 'account') : asRecordNode(bucketNode),
    );
  });
  const syncedPlugins = join(pluginsDir(env), 'synced');
  for (const folder of listDir(syncedPlugins)
    .map((name) => join(syncedPlugins, name))
    .filter((path) => isDir(path))) {
    for (const plugin of asArray(
      asRecord(readJson(join(folder, 'manifest.json'))).plugins,
    )) {
      if (!isRecord(plugin)) continue;
      const name = asString(plugin.name, '?');
      // Offered, not installed: nothing loads it.
      const offeredOnly = plugin.installationPreference === 'available';
      const pluginNode = withRow(
        node('plugin', name, offeredOnly ? 'inactive' : 'active', {
          facts: { config: redact(plugin) },
        }),
        SYSTEM,
        'claude.ai',
        name,
        'plugin',
        name,
      );
      account.push(offeredOnly ? asRecordNode(pluginNode) : pluginNode);
    }
  }
  children.push(group('Account', account));

  const managed: TreeNode[] = [];
  for (const [label, path, purpose] of [
    [
      'managed-settings.json',
      join(env.managedDir, 'managed-settings.json'),
      'machine-settings',
    ],
    [
      'managed-mcp.json',
      join(env.managedDir, 'managed-mcp.json'),
      'machine-mcp',
    ],
    [
      'remote-settings.json',
      join(env.claudeDir, 'remote-settings.json'),
      'org-settings',
    ],
    [
      'policy-limits.json',
      join(env.claudeDir, 'policy-limits.json'),
      'org-limits',
    ],
  ] as const) {
    const settings = readJson(path);
    const missing = settings === null;
    const settingsNode = withFile(
      withRow(
        node(
          'settings',
          `${label} · ${displayPath(env.home, path)}`,
          missing ? 'inactive' : 'active',
          {
            facts: missing
              ? { purpose }
              : { config: redact(settings), purpose },
            issues: missing ? [{ code: 'missing-file' }] : undefined,
          },
        ),
        SYSTEM,
        'managed',
        '',
        'settings',
        label,
      ),
      path,
    );
    managed.push(missing ? asRecordNode(settingsNode) : settingsNode);
  }
  children.push(providedBy(group('Managed', managed), 'account'));

  const blocked = asArray(
    asRecord(readJson(join(pluginsDir(env), 'blocklist.json'))).plugins,
  ).filter(isRecord);
  if (blocked.length) {
    const blockedPlugins = blocked.map((entry) => {
      const name = asString(entry.plugin, '?');
      return withRow(
        node('plugin', name, 'inactive', { facts: { config: redact(entry) } }),
        SYSTEM,
        'blocklist',
        '',
        'plugin',
        name,
      );
    });
    children.push(
      asRecordNode(providedBy(group('Blocklist', blockedPlugins), 'account')),
    );
  }
  return node('section', SYSTEM, 'group', { children });
}
