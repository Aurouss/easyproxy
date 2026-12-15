import { connectMihomo, type EndpointCandidate } from '../core/mihomo/connect.js';
import type { MihomoClient } from '../core/mihomo/client.js';
import { loadSettings } from '../core/apply.js';
import { appDataDir } from '../core/paths.js';

export interface GlobalOpts {
  endpoint?: string;
  secret?: string;
  home?: string;
}

export function jsonOut(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

export function fail(message: string): void {
  console.error(message);
  process.exitCode = 1;
}

export interface ConnectResult {
  client: MihomoClient | null;
  endpoint: string | null;
  tried: string[];
}

/** 统一连接：显式 endpoint > settings 的 unix socket > settings 的 controller 端口。 */
export async function connectFromOpts(opts: GlobalOpts): Promise<ConnectResult> {
  const dataRoot = opts.home ?? process.env.EASYPROXY_HOME ?? appDataDir();
  const settings = loadSettings(dataRoot);
  const candidates: EndpointCandidate[] = [];
  if (opts.endpoint) {
    candidates.push({ endpoint: opts.endpoint, secret: opts.secret ?? settings.controller.secret, label: 'explicit' });
  } else {
    if (settings.controller.unix) {
      candidates.push({ endpoint: `unix://${settings.controller.unix}`, secret: opts.secret ?? settings.controller.secret, label: 'unix' });
    }
    if (settings.controller.port > 0) {
      candidates.push({
        endpoint: `http://127.0.0.1:${settings.controller.port}`,
        secret: opts.secret ?? settings.controller.secret,
        label: 'http',
      });
    }
  }
  const tried = candidates.map((c) => c.endpoint);
  const conn = await connectMihomo(candidates, 1500);
  if (!conn) return { client: null, endpoint: null, tried };
  return { client: conn.client, endpoint: conn.endpoint, tried };
}

/** 拿到 client 或直接给出可操作错误。 */
export async function requireClient(opts: GlobalOpts): Promise<MihomoClient | null> {
  const r = await connectFromOpts(opts);
  if (!r.client) {
    fail('✗ 连不上 mihomo 控制接口，已尝试: ' + (r.tried.join(', ') || '（无候选）'));
    return null;
  }
  return r.client;
}
