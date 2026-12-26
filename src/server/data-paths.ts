import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function atomicTempPath(file: string): string {
  return `${file}.agy-codex-swarms-${process.pid}-${randomUUID().slice(0, 8)}.tmp`;
}

function dataLocations(home: string) {
  const root = join(home, '.gemini', 'antigravity', 'plugin_data');
  return {
    plugin: join(root, 'agy-codex-swarms'),
    standalone: join(home, '.agy-codex-swarms'),
    legacy: join(root, 'oaiswarm'),
  };
}

export function configuredDataDir(env = process.env): string | undefined {
  return env.AGY_CODEX_SWARMS_DATA_DIR || env.OAISWARM_DATA_DIR;
}

export function defaultDataDir(home = homedir()): string {
  const { plugin, standalone } = dataLocations(home);
  return existsSync(plugin) || !existsSync(standalone) ? plugin : standalone;
}

export function controlPath(dataDir?: string, home = homedir()): string {
  if (dataDir) return join(dataDir, 'control.json');
  const { plugin, standalone, legacy } = dataLocations(home);
  // Never fall back on a parse, connection, or authentication failure.
  for (const dir of [plugin, standalone, legacy]) {
    const file = join(dir, 'control.json');
    if (lstatSync(file, { throwIfNoEntry: false })) return file;
  }
  return join(defaultDataDir(home), 'control.json');
}
