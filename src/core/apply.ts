import fs from 'node:fs';
import path from 'node:path';
import { ProfileStore } from './profiles/store.js';
import { mergeConfig } from './profiles/merge.js';
import { buildRuntimeConfig, defaultDnsConfig, generateSecret, type RuntimeConfigOptions } from './config.js';
import { validateConfig } from './validate.js';
import { systemDir, appDataDir } from './paths.js';
import { dumpYaml, parseYaml, readYamlFile, writeFileAtomic, writeYamlFile } from './yaml.js';

export interface EasyProxySettings {
  mixedPort: number;
  controller: { port: number; secret: string; unix: string };
  tun: {
    enable: boolean;
    stack: 'system' | 'gvisor' | 'mixed';
    autoRoute: boolean;
    autoDetectInterface: boolean;
    dnsHijack: string[];
  };
  mode: 'rule' | 'global' | 'direct';
  logLevel: 'silent' | 'error' | 'warning' | 'info' | 'debug';
  allowLan: boolean;
  ipv6: boolean;
  unifiedDelay: boolean;
  /** 延迟测试 URL */
  delayUrl: string;
  /**
   * 订阅拉取使用的 HTTP 代理：
   * - 'auto'（默认）：自动走本机 mihomo 的 mixedPort（127.0.0.1:<mixedPort>）
   * - 'off'：直连，不走代理
   * - 'http://host:port'：显式指定代理
   */
  subscriptionProxy: string;
  /** 内核自动更新（仅偏好记录，调度由外层 cron/systemd timer 负责） */
  kernelAutoUpdate: boolean;
  /** 界面偏好 */
  theme: 'dark' | 'light' | 'auto';
  defaultView: string;
}

/** 默认设置（与原型/文档对齐：7897、7890 controller + unix socket、TUN system）。 */
export function defaultSettings(): EasyProxySettings {
  return {
    mixedPort: 7897,
    controller: { port: 9090, secret: generateSecret(), unix: '/etc/mihomo/mihomo.sock' },
    tun: {
      enable: true,
      stack: 'system',
      autoRoute: true,
      autoDetectInterface: true,
      dnsHijack: ['any:53'],
    },
    mode: 'rule',
    logLevel: 'info',
    allowLan: false,
    ipv6: false,
    unifiedDelay: true,
    delayUrl: 'https://www.gstatic.com/generate_204',
    subscriptionProxy: 'auto',
    kernelAutoUpdate: false,
    theme: 'dark',
    defaultView: 'dashboard',
  };
}

export function settingsPath(dataRoot?: string): string {
  return path.join(dataRoot ?? appDataDir(), 'settings.yaml');
}

function deepFill<T>(base: T, raw: unknown): T {
  if (raw === undefined || raw === null) return base;
  if (typeof base !== 'object' || base === null || Array.isArray(base)) return raw as T;
  if (typeof raw !== 'object' || Array.isArray(raw)) return base;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    out[k] = k in out ? deepFill(out[k], v) : v;
  }
  return out as T;
}

/** 读取设置（缺失则生成默认并落盘；secret 保留原值）。 */
export function loadSettings(dataRoot?: string): EasyProxySettings {
  const file = settingsPath(dataRoot);
  if (!fs.existsSync(file)) {
    const def = defaultSettings();
    writeYamlFile(file, def, 0o600);
    return def;
  }
  const res = readYamlFile(file);
  return deepFill(defaultSettings(), res?.doc);
}

export function saveSettings(s: EasyProxySettings, dataRoot?: string): void {
  writeYamlFile(settingsPath(dataRoot), s, 0o600);
}

export interface ApplyOptions {
  /** 数据根目录（profile 存储与 settings） */
  dataRoot?: string;
  /** 系统配置目录（默认 /etc/mihomo，可用 EASYPROXY_SYSTEM_DIR 覆盖） */
  systemDir?: string;
  /** 内核二进制路径 */
  kernelBinary?: string;
  /** 仅生成+校验，不写系统配置、不热重载 */
  dryRun?: boolean;
  /** 合并结果写到哪里（默认 <systemDir>/config.yaml），供调用方指定写权限受限时的路径 */
  outputPath?: string;
  /** 校验函数注入（测试用） */
  validateFn?: typeof validateConfig;
}

export interface ApplyResult {
  ok: boolean;
  /** 合并后（含补丁）的配置对象 */
  config: Record<string, unknown>;
  /** YAML 文本 */
  yaml: string;
  /** 合并统计 */
  stats: ReturnType<typeof mergeConfig>['stats'];
  /** 校验输出 */
  validation: { ok: boolean; output: string };
  /** 实际写入路径（dryRun 或失败时为 null） */
  writtenPath: string | null;
  /** 备份路径（旧配置 .bak） */
  backupPath: string | null;
  /** 是否已热重载（由调用方负责时由外层设置） */
  reloaded?: boolean;
  /** 失败原因 */
  error?: string;
}

export class ConfigPipelineError extends Error {
  constructor(
    message: string,
    readonly stage: 'load' | 'merge' | 'validate' | 'write',
    readonly detail?: string,
  ) {
    super(message);
    this.name = 'ConfigPipelineError';
  }
}

/** 读取当前 profile 原文并合并四个覆盖层，产出运行配置对象（不含最终补丁）。 */
export function buildMergedConfig(dataRoot?: string): { config: Record<string, unknown>; stats: ReturnType<typeof mergeConfig>['stats'] } {
  const store = new ProfileStore(dataRoot);
  const manifest = store.load();
  if (!manifest.current) {
    throw new ConfigPipelineError('尚未选择当前订阅（profiles.yaml 无 current）', 'load');
  }
  const item = store.current();
  if (!item) throw new ConfigPipelineError(`找不到当前 profile: ${manifest.current}`, 'load');
  const raw = store.readContent(item);
  if (raw === null) throw new ConfigPipelineError(`profile 原文不存在: ${item.name}`, 'load');
  let base: unknown;
  try {
    base = parseYaml(raw, item.name);
  } catch (err) {
    throw new ConfigPipelineError(err instanceof Error ? err.message : String(err), 'load');
  }
  const layers = store.readOverrides();
  const merged = mergeConfig(typeof base === 'object' && base !== null ? (base as Record<string, unknown>) : {}, layers);
  return { config: merged.config, stats: merged.stats };
}

/**
 * 配置流水线：合并 → 补运行时字段 → `mihomo -t` 校验 → 写配置（保留 .bak，权限 600）。
 * 校验失败绝不写盘。热重载由调用方通过 MihomoClient.reloadConfig 完成（需要连接）。
 */
export async function applyConfig(opts: ApplyOptions = {}): Promise<ApplyResult> {
  const dataRoot = opts.dataRoot;
  const settings = loadSettings(dataRoot);
  const store = new ProfileStore(dataRoot);

  let merged: Record<string, unknown>;
  let stats: ReturnType<typeof mergeConfig>['stats'];
  try {
    const r = buildMergedConfig(dataRoot);
    merged = r.config;
    stats = r.stats;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const yaml = '';
    return {
      ok: false,
      config: {},
      yaml,
      stats: { rules: { prepend: 0, append: 0, deleted: 0 }, proxies: { prepend: 0, append: 0, deleted: 0 }, groups: { prepend: 0, append: 0, deleted: 0 } },
      validation: { ok: false, output: msg },
      writtenPath: null,
      backupPath: null,
      error: msg,
    };
  }

  const runtimeOpts: RuntimeConfigOptions = {
    mixedPort: settings.mixedPort,
    controller: {
      port: settings.controller.port,
      secret: settings.controller.secret,
      unix: settings.controller.unix,
    },
    tun: {
      enable: settings.tun.enable,
      stack: settings.tun.stack,
      autoRoute: settings.tun.autoRoute,
      autoDetectInterface: settings.tun.autoDetectInterface,
      dnsHijack: settings.tun.dnsHijack,
    },
    mode: settings.mode,
    logLevel: settings.logLevel,
    allowLan: settings.allowLan,
    ipv6: settings.ipv6,
    unifiedDelay: settings.unifiedDelay,
    dns: defaultDnsConfig(),
  };
  const finalConfig = buildRuntimeConfig(merged, runtimeOpts);
  const yaml = dumpYaml(finalConfig);

  const validateFn = opts.validateFn ?? validateConfig;
  const validation = await validateFn(yaml, {
    kernelBinary: opts.kernelBinary,
    dataDir: opts.systemDir ?? systemDir(),
  });

  if (opts.dryRun || !validation.ok) {
    return {
      ok: false,
      config: finalConfig,
      yaml,
      stats,
      validation,
      writtenPath: null,
      backupPath: null,
      error: validation.ok ? undefined : validation.output || 'mihomo -t 校验失败',
    };
  }

  const outPath = opts.outputPath ?? path.join(opts.systemDir ?? systemDir(), 'config.yaml');
  let backupPath: string | null = null;
  try {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    if (fs.existsSync(outPath)) {
      backupPath = `${outPath}.bak`;
      fs.copyFileSync(outPath, backupPath);
    }
    writeFileAtomic(outPath, yaml, 0o600);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      config: finalConfig,
      yaml,
      stats,
      validation,
      writtenPath: null,
      backupPath,
      error: `写入 ${outPath} 失败: ${msg}`,
    };
  }
  void store;
  return { ok: true, config: finalConfig, yaml, stats, validation, writtenPath: outPath, backupPath };
}

/** 从 .bak 还原上一版运行配置。 */
export function rollbackConfig(systemDirPath?: string): { ok: boolean; restoredFrom?: string; path?: string; error?: string } {
  const dir = systemDirPath ?? systemDir();
  const target = path.join(dir, 'config.yaml');
  const bak = `${target}.bak`;
  if (!fs.existsSync(bak)) return { ok: false, error: '没有可回滚的配置备份（config.yaml.bak 不存在）' };
  try {
    fs.copyFileSync(bak, target);
    return { ok: true, restoredFrom: bak, path: target };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
