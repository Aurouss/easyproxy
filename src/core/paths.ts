import os from 'node:os';
import path from 'node:path';

/** 应用数据根目录：~/.local/share/easyProxy（可通过 EASYPROXY_HOME 覆盖，便于测试）。 */
export function appDataDir(): string {
  const override = process.env.EASYPROXY_HOME;
  if (override && override.trim()) return path.resolve(override.trim());
  return path.join(os.homedir(), '.local', 'share', 'easyProxy');
}

export function profilesDir(): string {
  return path.join(appDataDir(), 'profiles');
}

export function cacheDir(): string {
  return path.join(appDataDir(), 'cache');
}

export function logsDir(): string {
  return path.join(appDataDir(), 'logs');
}

export function profilesManifestPath(): string {
  return path.join(appDataDir(), 'profiles.yaml');
}

/** 系统运行目录（headless）。可被 EASYPROXY_SYSTEM_DIR 覆盖。 */
export function systemDir(): string {
  const override = process.env.EASYPROXY_SYSTEM_DIR;
  if (override && override.trim()) return path.resolve(override.trim());
  return '/etc/mihomo';
}
