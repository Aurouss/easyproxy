import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import type { ProfileItem } from './types.js';

export interface SubscriptionInfo {
  upload?: number;
  download?: number;
  total?: number;
  expire?: number;
}

export interface FetchResult {
  content: string;
  info: SubscriptionInfo;
  format: 'yaml' | 'base64' | 'unknown';
}

const SUBSCRIPTION_USERINFO_RE = /upload=(\d+);\s*download=(\d+);\s*total=(\d+);\s*expire=(\d+)/i;

export function parseSubscriptionUserinfo(header: string | null | undefined): SubscriptionInfo {
  if (!header) return {};
  const m = SUBSCRIPTION_USERINFO_RE.exec(header);
  if (!m) return {};
  return {
    upload: Number(m[1]),
    download: Number(m[2]),
    total: Number(m[3]),
    expire: Number(m[4]),
  };
}

/** 尝试把订阅响应文本还原为 YAML：若为 base64（机场常见格式）则解码。 */
export function normalizeSubscriptionContent(text: string): { content: string; format: FetchResult['format'] } {
  const trimmed = text.trim();
  if (!trimmed) return { content: text, format: 'unknown' };

  // 已经是 YAML：包含顶层 key 或明显 YAML 结构
  if (/^\s*(mixed-port|port|proxies|proxy-groups|rules)\s*:/m.test(trimmed) || trimmed.startsWith('proxies:')) {
    return { content: text, format: 'yaml' };
  }

  // 尝试 base64 解码
  const compact = trimmed.replace(/\s+/g, '');
  if (/^[A-Za-z0-9+/=_-]+$/.test(compact) && compact.length % 4 === 0) {
    try {
      const decoded = Buffer.from(compact, 'base64').toString('utf8');
      if (/^\s*(mixed-port|port|proxies|proxy-groups|rules)\s*:/m.test(decoded) || /proxies:/.test(decoded)) {
        return { content: decoded, format: 'base64' };
      }
    } catch {
      /* ignore */
    }
  }

  return { content: text, format: 'unknown' };
}

export interface FetchOptions {
  timeoutMs?: number;
  /** 请求头，例如机场要求的 User-Agent */
  headers?: Record<string, string>;
  /** node fetch 实现，便于测试注入 */
  fetchImpl?: typeof fetch;
  /** HTTP 代理地址（如 http://127.0.0.1:7897）；设置后订阅请求走该代理 */
  proxy?: string;
}

interface ProxyResponse {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: string;
}

/**
 * 通过 HTTP 代理发起 GET 请求（明文 http 用绝对 URI，https 用 CONNECT 隧道）。
 * Node 内置 fetch 默认不读 http_proxy/https_proxy，也不支持按请求指定代理，故自行实现。
 */
function httpGetViaProxy(url: string, proxyUrl: string, headers: Record<string, string>, timeoutMs: number): Promise<ProxyResponse> {
  return new Promise<ProxyResponse>((resolve, reject) => {
    let target: URL;
    let proxy: URL;
    try {
      target = new URL(url);
      proxy = new URL(proxyUrl);
    } catch (err) {
      reject(new Error(`无效的代理或订阅地址: ${proxyUrl}`));
      return;
    }
    const timeout = setTimeout(() => {
      reject(new Error(`订阅拉取超时: ${url}`));
    }, timeoutMs);

    const done = (err: Error | null, res?: ProxyResponse): void => {
      clearTimeout(timeout);
      if (err) reject(err);
      else if (res) resolve(res);
    };

    const onError = (err: unknown): void => {
      const e = err instanceof Error ? err : new Error(String(err));
      done(new Error(`订阅拉取失败: ${e.message}`));
    };

    const finish = (res: http.IncomingMessage): void => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const hdrs: Record<string, string> = {};
        for (const [k, v] of Object.entries(res.headers)) {
          if (v !== undefined) hdrs[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v;
        }
        done(null, {
          status: res.statusCode ?? 0,
          statusText: res.statusMessage ?? '',
          headers: hdrs,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
      res.on('error', onError);
    };

    const proxyHost = proxy.hostname;
    const proxyPort = Number(proxy.port || (proxy.protocol === 'https:' ? 443 : 80));
    const proxyAuth = proxy.username
      ? `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')}`
      : undefined;

    if (target.protocol === 'https:') {
      const connectReq = http.request({
        host: proxyHost,
        port: proxyPort,
        method: 'CONNECT',
        path: `${target.hostname}:${target.port || 443}`,
        headers: {
          Host: `${target.hostname}:${target.port || 443}`,
          ...(proxyAuth ? { 'Proxy-Authorization': proxyAuth } : {}),
        },
      });
      connectReq.on('connect', (res, socket) => {
        if (res.statusCode !== 200) {
          socket.destroy();
          done(new Error(`代理 CONNECT 失败: HTTP ${res.statusCode} ${res.statusMessage ?? ''}`));
          return;
        }
        const tlsSocket = tls.connect({
          socket,
          servername: target.hostname,
        });
        const req = https.request(
          {
            host: target.hostname,
            port: Number(target.port || 443),
            path: target.pathname + target.search,
            method: 'GET',
            headers: { ...headers, Host: target.hostname },
            createConnection: () => tlsSocket,
          },
          finish,
        );
        req.on('error', onError);
        req.end();
      });
      connectReq.on('error', onError);
      connectReq.end();
    } else {
      const req = http.request(
        {
          host: proxyHost,
          port: proxyPort,
          method: 'GET',
          path: target.href,
          headers: {
            ...headers,
            Host: target.host,
            ...(proxyAuth ? { 'Proxy-Authorization': proxyAuth } : {}),
          },
        },
        finish,
      );
      req.on('error', onError);
      req.end();
    }
  });
}

/** 把 fetch 的底层 cause 展开成可读信息（避免只剩笼统的 "fetch failed"）。 */
function describeFetchError(err: unknown): string {
  const e = err instanceof Error ? err : new Error(String(err));
  const cause = (e as { cause?: unknown }).cause;
  if (cause instanceof Error) {
    const code = (cause as { code?: string }).code;
    return `${e.message}: ${code ?? cause.message}`;
  }
  return e.message;
}

/** 拉取远程订阅。返回原始内容与流量信息。 */
export async function fetchSubscription(url: string, opts: FetchOptions = {}): Promise<FetchResult> {
  const timeoutMs = opts.timeoutMs ?? 15000;
  const headers = {
    'User-Agent': 'clash-verge/v2.0.0',
    ...(opts.headers ?? {}),
  };

  if (opts.proxy) {
    const res = await httpGetViaProxy(url, opts.proxy, headers, timeoutMs);
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`订阅拉取失败: HTTP ${res.status} ${res.statusText}`.trim());
    }
    const info = parseSubscriptionUserinfo(res.headers['subscription-userinfo']);
    const { content, format } = normalizeSubscriptionContent(res.body);
    return { content, info, format };
  }

  const fetchFn = opts.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, {
      method: 'GET',
      signal: controller.signal,
      headers,
    });
    if (!res.ok) {
      throw new Error(`订阅拉取失败: HTTP ${res.status} ${res.statusText}`);
    }
    const text = await res.text();
    const info = parseSubscriptionUserinfo(res.headers.get('subscription-userinfo'));
    const { content, format } = normalizeSubscriptionContent(text);
    return { content, info, format };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(`订阅拉取超时: ${url}`);
    }
    throw new Error(describeFetchError(err));
  } finally {
    clearTimeout(timeout);
  }
}

/** 解析订阅拉取应使用的代理。优先级：显式传参 > 环境变量 > 设置 > mihomo mixed-port 自动兜底 > 无代理。 */
export function resolveSubscriptionProxy(opts: {
  explicit?: string;
  setting?: string;
  mixedPort?: number;
}): string | undefined {
  const normalize = (v: string | undefined): string | undefined => {
    const s = v?.trim();
    if (!s) return undefined;
    return s;
  };
  const explicit = normalize(opts.explicit);
  if (explicit) {
    if (explicit === 'off' || explicit === 'none' || explicit === 'direct') return undefined;
    if (explicit !== 'auto') return explicit;
  }
  const env = normalize(process.env.EASYPROXY_SUBSCRIPTION_PROXY);
  if (env) {
    if (env === 'off' || env === 'none' || env === 'direct') return undefined;
    if (env !== 'auto') return env;
  }
  const setting = normalize(opts.setting);
  if (setting) {
    if (setting === 'off' || setting === 'none' || setting === 'direct') return undefined;
    if (setting !== 'auto') return setting;
  }
  if (opts.mixedPort && opts.mixedPort > 0) return `http://127.0.0.1:${opts.mixedPort}`;
  return undefined;
}

/** 判断某个 profile 是否到了自动更新时间。 */
export function isProfileDue(item: ProfileItem, now = Date.now()): boolean {
  if (item.type !== 'remote') return false;
  const intervalMin = item.option?.updateInterval ?? 0;
  if (!intervalMin || intervalMin <= 0) return false;
  if (item.option?.allowAutoUpdate === false) return false;
  if (!item.updated) return true;
  return now - item.updated >= intervalMin * 60_000;
}

export function formatBytes(n: number | undefined): string {
  if (n === undefined || n === null || Number.isNaN(n)) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
}

export function formatExpire(expire: number | undefined, now = Date.now()): string {
  if (!expire) return '—';
  const ms = expire * 1000;
  const diff = ms - now;
  if (diff <= 0) return '已过期';
  const days = Math.floor(diff / 86400000);
  if (days >= 1) return `剩余 ${days} 天`;
  const hours = Math.floor(diff / 3600000);
  return hours >= 1 ? `剩余 ${hours} 小时` : '不足 1 小时';
}
