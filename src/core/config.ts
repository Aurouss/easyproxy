import { randomBytes } from 'node:crypto';
import { deepMerge, isPlainObject } from './yaml.js';

export interface TunOptions {
  enable: boolean;
  stack: 'system' | 'gvisor' | 'mixed';
  autoRoute?: boolean;
  autoDetectInterface?: boolean;
  dnsHijack?: string[];
}

export interface ControllerOptions {
  /** HTTP 控制端口，0 表示不开放 */
  port: number;
  secret: string;
  unix: string;
  corsOrigins?: string[];
}

export interface RuntimeConfigOptions {
  mixedPort: number;
  controller: ControllerOptions;
  tun: TunOptions;
  mode?: 'rule' | 'global' | 'direct';
  /** 保留订阅里的 dns 段或提供默认 dns */
  dns?: Record<string, unknown>;
  logLevel?: 'silent' | 'error' | 'warning' | 'info' | 'debug';
  allowLan?: boolean;
  ipv6?: boolean;
  unifiedDelay?: boolean;
}

/** 生成随机 API secret（24 字节 url-safe，约 32 字符）。 */
export function generateSecret(): string {
  return randomBytes(18).toString('base64url');
}

/**
 * 把合并后的配置补成可交给 mihomo 运行的完整配置。
 * 关键补丁（来自本机踩坑记录）：
 * - tun.stack 在 Linux 必须为 system（不能用 mips）
 * - external-controller 绑 127.0.0.1，带 secret
 * - external-controller-unix 指向系统 socket
 * - 端口策略统一由调用方决定
 */
export function buildRuntimeConfig(
  merged: Record<string, unknown>,
  opts: RuntimeConfigOptions,
): Record<string, unknown> {
  const base: Record<string, unknown> = isPlainObject(merged) ? { ...merged } : {};

  // 端口策略：以显式 opts 为准
  base['mixed-port'] = opts.mixedPort;
  if (opts.allowLan !== undefined) base['allow-lan'] = opts.allowLan;
  if (opts.ipv6 !== undefined) base['ipv6'] = opts.ipv6;
  if (opts.unifiedDelay !== undefined) base['unified-delay'] = opts.unifiedDelay;
  base['mode'] = opts.mode ?? (typeof base['mode'] === 'string' ? base['mode'] : 'rule');
  base['log-level'] = opts.logLevel ?? (typeof base['log-level'] === 'string' ? base['log-level'] : 'info');

  // 控制接口
  if (opts.controller.port > 0) {
    base['external-controller'] = `127.0.0.1:${opts.controller.port}`;
  } else {
    delete base['external-controller'];
  }
  base['secret'] = opts.controller.secret;
  if (opts.controller.unix) base['external-controller-unix'] = opts.controller.unix;
  if (opts.controller.corsOrigins && opts.controller.corsOrigins.length > 0) {
    base['external-controller-cors'] = {
      'allow-origins': opts.controller.corsOrigins,
      'allow-private-network': true,
    };
  }

  // TUN
  const tun: Record<string, unknown> = {
    enable: opts.tun.enable,
    stack: opts.tun.stack,
    'auto-route': opts.tun.autoRoute ?? true,
    'auto-detect-interface': opts.tun.autoDetectInterface ?? true,
    'dns-hijack': opts.tun.dnsHijack ?? ['any:53'],
  };
  // 合并订阅里可能已有的 tun 其它字段（但保留我们强制设置的 key）
  const existingTun = isPlainObject(base['tun']) ? (base['tun'] as Record<string, unknown>) : {};
  base['tun'] = deepMerge(existingTun, tun);

  // DNS：若订阅/调用方没给且启用 TUN，给一个可用默认（fake-ip）
  if (!base['dns'] && opts.dns) {
    base['dns'] = opts.dns;
  }

  // 持久化选择
  base['profile'] = deepMerge(
    isPlainObject(base['profile']) ? base['profile'] : {},
    { 'store-selected': true, 'store-fake-ip': true },
  );

  return base;
}

/** 默认 DNS 段（fake-ip 模式，适合 TUN 透明代理）。 */
export function defaultDnsConfig(): Record<string, unknown> {
  return {
    enable: true,
    ipv6: false,
    'enhanced-mode': 'fake-ip',
    'fake-ip-range': '198.18.0.1/16',
    'default-nameserver': ['223.5.5.5', '119.29.29.29'],
    nameserver: ['https://doh.pub/dns-query', 'https://dns.alidns.com/dns-query'],
  };
}

export type GeoTarget = 'Country.mmdb' | 'ASN.mmdb' | 'geoip.dat' | 'geosite.dat';

export const GEO_FILES: GeoTarget[] = ['Country.mmdb', 'ASN.mmdb', 'geoip.dat', 'geosite.dat'];
