import http from 'node:http';
import https from 'node:https';
import { URL } from 'node:url';

export interface Transport {
  request<T>(method: string, path: string, body?: unknown, timeoutMs?: number): Promise<T>;
  requestText(method: string, path: string, body?: unknown, timeoutMs?: number): Promise<string>;
  /** 建立只读流（SSE/WebSocket 之外的 chunked 流） */
  stream?(path: string): AsyncIterable<unknown>;
}

export interface HttpTransportOptions {
  baseUrl: string;
  secret?: string;
  timeoutMs?: number;
}

function buildHeaders(secret: string | undefined, body: unknown): Record<string, string | number> {
  const headers: Record<string, string | number> = {};
  if (secret) headers['Authorization'] = `Bearer ${secret}`;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    const json = JSON.stringify(body);
    headers['Content-Length'] = Buffer.byteLength(json);
  }
  return headers;
}

export class HttpTransport implements Transport {
  private readonly baseUrl: string;
  private readonly secret?: string;
  private readonly defaultTimeout: number;

  constructor(opts: HttpTransportOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.secret = opts.secret;
    this.defaultTimeout = opts.timeoutMs ?? 5000;
  }

  request<T>(method: string, path: string, body?: unknown, timeoutMs?: number): Promise<T> {
    return this.requestText(method, path, body, timeoutMs).then((text) => {
      if (!text) return undefined as T;
      try {
        return JSON.parse(text) as T;
      } catch {
        throw new Error(`mihomo 返回了非 JSON 内容: ${text.slice(0, 120)}`);
      }
    });
  }

  requestText(method: string, path: string, body?: unknown, timeoutMs?: number): Promise<string> {
    return new Promise((resolve, reject) => {
      const url = new URL(this.baseUrl + path);
      const isHttps = url.protocol === 'https:';
      const lib = isHttps ? https : http;
      const req = lib.request(
        {
          hostname: url.hostname,
          port: url.port || (isHttps ? 443 : 80),
          path: url.pathname + url.search,
          method,
          headers: buildHeaders(this.secret, body),
          timeout: timeoutMs ?? this.defaultTimeout,
        },
        (res) => {
          let data = '';
          res.setEncoding('utf8');
          res.on('data', (c: string) => (data += c));
          res.on('end', () => {
            const status = res.statusCode ?? 0;
            if (status >= 400) {
              const ms = data.slice(0, 200);
              reject(new Error(`mihomo API ${method} ${path} 失败 (${status}): ${ms}`));
              return;
            }
            resolve(data);
          });
        },
      );
      req.on('timeout', () => {
        req.destroy(new Error(`mihomo API ${method} ${path} 超时`));
      });
      req.on('error', (err) => reject(err));
      if (body !== undefined) req.write(JSON.stringify(body));
      req.end();
    });
  }
}

export interface UnixTransportOptions {
  socketPath: string;
  secret?: string;
  timeoutMs?: number;
}

export class UnixTransport implements Transport {
  private readonly socketPath: string;
  private readonly secret?: string;
  private readonly defaultTimeout: number;

  constructor(opts: UnixTransportOptions) {
    this.socketPath = opts.socketPath;
    this.secret = opts.secret;
    this.defaultTimeout = opts.timeoutMs ?? 5000;
  }

  request<T>(method: string, path: string, body?: unknown, timeoutMs?: number): Promise<T> {
    return this.requestText(method, path, body, timeoutMs).then((text) => {
      if (!text) return undefined as T;
      try {
        return JSON.parse(text) as T;
      } catch {
        throw new Error(`mihomo 返回了非 JSON 内容: ${text.slice(0, 120)}`);
      }
    });
  }

  requestText(method: string, path: string, body?: unknown, timeoutMs?: number): Promise<string> {
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          socketPath: this.socketPath,
          path,
          method,
          headers: buildHeaders(this.secret, body),
          timeout: timeoutMs ?? this.defaultTimeout,
        },
        (res) => {
          let data = '';
          res.setEncoding('utf8');
          res.on('data', (c: string) => (data += c));
          res.on('end', () => {
            const status = res.statusCode ?? 0;
            if (status >= 400) {
              reject(new Error(`mihomo API ${method} ${path} 失败 (${status}): ${data.slice(0, 200)}`));
              return;
            }
            resolve(data);
          });
        },
      );
      req.on('timeout', () => req.destroy(new Error(`mihomo API ${method} ${path} 超时`)));
      req.on('error', (err) => reject(err));
      if (body !== undefined) req.write(JSON.stringify(body));
      req.end();
    });
  }
}
