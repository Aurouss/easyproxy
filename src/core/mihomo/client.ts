import { HttpTransport, UnixTransport, type Transport } from './transport.js';
import {
  WebSocketStream,
  httpWsOptions,
  unixWsOptions,
  type WsConnection,
  type WsStream,
} from './ws.js';
import type {
  ConfigPatch,
  Configs,
  Connection,
  LogLine,
  MemorySample,
  MihomoClient as MihomoClientInterface,
  MihomoVersion,
  ProxyDetail,
  ProxyInfo,
  Rule,
  TrafficSample,
} from '../types.js';

export interface MihomoClientOptions {
  /** http://127.0.0.1:9090 或 unix:///path/to.sock */
  endpoint: string;
  secret?: string;
  timeoutMs?: number;
}

interface EndpointParts {
  kind: 'http' | 'unix';
  httpBase?: string;
  socketPath?: string;
}

export function parseEndpoint(endpoint: string): EndpointParts {
  if (endpoint.startsWith('unix://')) {
    return { kind: 'unix', socketPath: endpoint.slice('unix://'.length) };
  }
  if (endpoint.startsWith('http://') || endpoint.startsWith('https://')) {
    return { kind: 'http', httpBase: endpoint.replace(/\/+$/, '') };
  }
  throw new Error(`不支持的 endpoint: ${endpoint}`);
}

export class MihomoClient {
  private readonly transport: Transport;
  private readonly endpoint: string;
  private readonly secret?: string;

  constructor(opts: MihomoClientOptions) {
    this.endpoint = opts.endpoint;
    this.secret = opts.secret;
    const parts = parseEndpoint(opts.endpoint);
    if (parts.kind === 'unix') {
      this.transport = new UnixTransport({ socketPath: parts.socketPath!, secret: opts.secret, timeoutMs: opts.timeoutMs });
    } else {
      this.transport = new HttpTransport({ baseUrl: parts.httpBase!, secret: opts.secret, timeoutMs: opts.timeoutMs });
    }
  }

  private wsStream(path: string, onError?: (err: Error) => void): WsStream {
    const parts = parseEndpoint(this.endpoint);
    if (parts.kind === 'unix') {
      return new WebSocketStream(unixWsOptions(parts.socketPath!, this.secret), path, onError);
    }
    return new WebSocketStream(httpWsOptions(parts.httpBase!, this.secret), path, onError);
  }

  version(): Promise<MihomoVersion> {
    return this.transport.request<MihomoVersion>('GET', '/version');
  }

  configs(): Promise<Configs> {
    return this.transport.request<Configs>('GET', '/configs');
  }

  patchConfigs(patch: ConfigPatch): Promise<void> {
    return this.transport.request<void>('PATCH', '/configs', patch);
  }

  reloadConfig(path: string, force = false): Promise<void> {
    return this.transport.request<void>('PUT', '/configs', { path, force });
  }

  proxies(): Promise<Record<string, ProxyInfo>> {
    return this.transport
      .request<{ proxies: Record<string, ProxyInfo> }>('GET', '/proxies')
      .then((r) => r.proxies);
  }

  proxy(name: string): Promise<ProxyDetail> {
    return this.transport.request<ProxyDetail>('GET', `/proxies/${encodeURIComponent(name)}`);
  }

  select(group: string, node: string): Promise<void> {
    return this.transport.request<void>('PUT', `/proxies/${encodeURIComponent(group)}`, { name: node });
  }

  delay(name: string, url: string, timeout = 3000): Promise<number> {
    if (!url) throw new Error('delay 需要提供测试 URL');
    const path = `/proxies/${encodeURIComponent(name)}/delay?timeout=${timeout}&url=${encodeURIComponent(url)}`;
    return this.transport
      .request<{ delay: number }>('GET', path)
      .then((r) => r.delay)
      .catch((err: Error) => {
        if (/Timeout/i.test(err.message)) return 0;
        throw err;
      });
  }

  rules(): Promise<Rule[]> {
    return this.transport.request<{ rules: Rule[] }>('GET', '/rules').then((r) => r.rules);
  }

  connections(): Promise<Connection[]> {
    return this.transport.request<{ connections: Connection[] }>('GET', '/connections').then((r) => r.connections ?? []);
  }

  closeConnection(id: string): Promise<void> {
    return this.transport.request<void>('DELETE', `/connections/${encodeURIComponent(id)}`);
  }

  closeAllConnections(): Promise<void> {
    return this.transport.request<void>('DELETE', '/connections');
  }

  memory(): Promise<MemorySample> {
    return this.transport.request<MemorySample>('GET', '/memory');
  }

  /** 订阅日志流；返回关闭函数 */
  logs(onLine: (line: LogLine) => void, onError?: (err: Error) => void, onClose?: () => void): () => void {
    const conn: WsConnection = this.wsStream('/logs', onError).subscribe((raw) => {
      try {
        onLine(JSON.parse(raw) as LogLine);
      } catch {
        /* 忽略无法解析的行 */
      }
    }, onClose);
    return () => conn.close();
  }

  /** 订阅流量采样；返回关闭函数 */
  traffic(onSample: (sample: TrafficSample) => void, onError?: (err: Error) => void): () => void {
    const conn: WsConnection = this.wsStream('/traffic', onError).subscribe((raw) => {
      try {
        onSample(JSON.parse(raw) as TrafficSample);
      } catch {
        /* ignore */
      }
    });
    return () => conn.close();
  }
}

export type { MihomoClientInterface };
