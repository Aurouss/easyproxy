import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildRuntimeConfig, defaultDnsConfig } from './config.js';
import { validateConfig, type ValidateResult } from './validate.js';
import { systemDir } from './paths.js';
import { dumpYaml, isPlainObject, parseYaml, writeFileAtomic } from './yaml.js';
import type { EasyProxySettings } from './apply.js';

/** Clash Verge 数据目录候选（新版 / 旧版 / 扁平目录名）。 */
export const VERGE_DATA_DIR_CANDIDATES = [
  'io.github.clash-verge-rev.clash-verge-rev',
  'io.github.clash-verge-rev.clash-verge',
  'clash-verge',
];

const LOCAL_SERVER_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '0.0.0.0']);

/** 找一个可读的 Clash Verge 运行配置（clash-verge.yaml）。 */
export function findVergeConfig(opts: { explicit?: string; home?: string } = {}): string | null {
  const candidates: string[] = [];
  if (opts.explicit) candidates.push(opts.explicit);
  const env = process.env.EASYPROXY_VERGE_CONFIG;
  if (env && env.trim()) candidates.push(env.trim());
  const base = opts.home ?? os.homedir();
  for (const dir of VERGE_DATA_DIR_CANDIDATES) {
    candidates.push(path.join(base, '.local', 'share', dir, 'clash-verge.yaml'));
  }
  for (const c of candidates) {
    try {
      fs.accessSync(c, fs.constants.R_OK);
      return c;
    } catch {
      /* continue */
    }
  }
  return null;
}

/** 判断某节点是否是指向本机回环的占位/广告节点。 */
export function isPlaceholderProxy(proxy: unknown): boolean {
  if (!isPlainObject(proxy)) return false;
  const server = String(proxy.server ?? '').trim().toLowerCase();
  return LOCAL_SERVER_HOSTS.has(server) || server.startsWith('127.');
}

/**
 * 剔除占位节点及其在所有策略组中的引用。
 * 返回被剔除的节点名列表（便于调用方报告）。
 */
export function stripPlaceholderProxies(doc: Record<string, unknown>): string[] {
  const proxies = Array.isArray(doc.proxies) ? doc.proxies : [];
  const removed = proxies.filter(isPlaceholderProxy).map((p) => String((p as Record<string, unknown>).name ?? ''));
  const removedSet = new Set(removed);
  doc.proxies = proxies.filter((p) => !isPlaceholderProxy(p));
  const groups = Array.isArray(doc['proxy-groups']) ? doc['proxy-groups'] : [];
  for (const g of groups) {
    if (!isPlainObject(g) || !Array.isArray(g.proxies)) continue;
    g.proxies = (g.proxies as unknown[]).filter((name) => !removedSet.has(String(name)));
  }
  return removed;
}

export interface VergeSyncOptions {
  /** Verge 的 clash-verge.yaml 路径（默认自动探测） */
  vergeConfig?: string;
  /** 用户 home（测试用） */
  home?: string;
  /** 写到哪里（默认 <systemDir>/config.yaml） */
  outputPath?: string;
  /** 系统目录（默认 /etc/mihomo） */
  systemDir?: string;
  /** 是否真正写盘（false = 只转换+校验） */
  dryRun?: boolean;
  /** 校验函数注入（测试用） */
  validateFn?: typeof validateConfig;
  /** 内核二进制路径 */
  kernelBinary?: string;
  /** 生成的配置中使用的设置（端口/controller/tun 等） */
  settings: EasyProxySettings;
}

export interface VergeSyncResult {
  ok: boolean;
  /** 读取到的 Verge 配置路径 */
  sourcePath: string | null;
  /** 被剔除的占位节点名 */
  removedPlaceholders: string[];
  /** 结果 yaml */
  yaml: string;
  validation: ValidateResult;
  writtenPath: string | null;
  backupPath: string | null;
  error?: string;
}

/**
 * 把 Clash Verge 的 `clash-verge.yaml` 转成 headless 可用的运行配置并（可选）写盘。
 *
 * 关键点：
 * - 端口/controller/tun/secret 以 easyProxy settings 为准（复用 buildRuntimeConfig）
 * - 剔除 server 指向 127.0.0.1/localhost 的占位节点，避免 url-test 误选
 * - 校验失败绝不写盘；写盘前保留 .bak
 */
export async function syncFromVerge(opts: VergeSyncOptions): Promise<VergeSyncResult> {
  const sourcePath = findVergeConfig({ explicit: opts.vergeConfig, home: opts.home });
  const base: VergeSyncResult = {
    ok: false,
    sourcePath,
    removedPlaceholders: [],
    yaml: '',
    validation: { ok: false, output: '' },
    writtenPath: null,
    backupPath: null,
  };
  if (!sourcePath) {
    return { ...base, error: '找不到 Clash Verge 的运行配置（clash-verge.yaml）' };
  }

  let vergeDoc: Record<string, unknown>;
  try {
    const parsed = parseYaml(fs.readFileSync(sourcePath, 'utf8'), sourcePath);
    if (!isPlainObject(parsed)) return { ...base, error: `${sourcePath} 不是对象结构` };
    vergeDoc = parsed;
  } catch (err) {
    return { ...base, error: err instanceof Error ? err.message : String(err) };
  }

  const removedPlaceholders = stripPlaceholderProxies(vergeDoc);

  const runtime = buildRuntimeConfig(vergeDoc, {
    mixedPort: opts.settings.mixedPort,
    controller: {
      port: opts.settings.controller.port,
      secret: opts.settings.controller.secret,
      unix: opts.settings.controller.unix,
    },
    tun: {
      enable: opts.settings.tun.enable,
      stack: opts.settings.tun.stack,
      autoRoute: opts.settings.tun.autoRoute,
      autoDetectInterface: opts.settings.tun.autoDetectInterface,
      dnsHijack: opts.settings.tun.dnsHijack,
    },
    mode: opts.settings.mode,
    logLevel: opts.settings.logLevel,
    allowLan: opts.settings.allowLan,
    ipv6: opts.settings.ipv6,
    unifiedDelay: opts.settings.unifiedDelay,
    dns: defaultDnsConfig(),
  });
  const yaml = dumpYaml(runtime);

  const validateFn = opts.validateFn ?? validateConfig;
  const validation = await validateFn(yaml, {
    kernelBinary: opts.kernelBinary,
    dataDir: opts.systemDir ?? systemDir(),
  });

  if (opts.dryRun || !validation.ok) {
    return {
      ...base,
      removedPlaceholders,
      yaml,
      validation,
      ok: validation.ok,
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
    return {
      ...base,
      removedPlaceholders,
      yaml,
      validation,
      backupPath,
      error: `写入 ${outPath} 失败: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  return { ...base, ok: true, removedPlaceholders, yaml, validation, writtenPath: outPath, backupPath };
}
