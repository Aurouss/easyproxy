import http from 'node:http';
import { randomBytes } from 'node:crypto';

export interface WsConnection {
  close(): void;
}

export interface WsStream {
  subscribe(onMessage: (data: string) => void, onClose?: () => void): WsConnection;
}

/**
 * 通过 HTTP 建立 WebSocket 连接（Node 22 内置 WebSocket 不支持自定义 header，
 * 因此这里统一用 http.request 手写升级握手，HTTP 与 unix socket 共用一个实现）。
 */
class RawWsConnection implements WsConnection {
  private readonly onMessage: (data: string) => void;
  private sock: import('node:net').Socket | null = null;
  private req: http.ClientRequest | null = null;
  private buffered: Buffer = Buffer.alloc(0);
  private fragBuf: Buffer = Buffer.alloc(0);
  private closed = false;
  private explicitClose = false;
  private readonly onError?: (err: Error) => void;
  private readonly onClose?: () => void;

  constructor(onMessage: (data: string) => void, onError?: (err: Error) => void, onClose?: () => void) {
    this.onMessage = onMessage;
    this.onError = onError;
    this.onClose = onClose;
  }

  start(opts: http.RequestOptions): void {
    const key = randomBytes(16).toString('base64');
    const req = http.request({
      ...opts,
      method: 'GET',
      headers: {
        ...(opts.headers ?? {}),
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': key,
      },
    });
    this.req = req;
    req.on('upgrade', (_res, socket, head) => {
      this.sock = socket;
      socket.on('data', (buf: Buffer) => this.handleData(buf));
      socket.on('close', () => this.cleanup());
      socket.on('error', () => this.cleanup());
      if (head && head.length > 0) this.handleData(head);
    });
    req.on('response', (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        this.onError?.(new Error(`WS 升级失败 (${res.statusCode}): ${body.slice(0, 120)}`));
        this.cleanup();
      });
    });
    req.on('error', (err) => {
      this.onError?.(err);
      this.cleanup();
    });
    req.end();
  }

  private handleData(buf: Buffer): void {
    this.buffered = Buffer.concat([this.buffered, buf]);
    while (this.buffered.length >= 2) {
      const b0 = this.buffered[0]!;
      const b1 = this.buffered[1]!;
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (this.buffered.length < offset + 2) return;
        len = this.buffered.readUInt16BE(offset);
        offset += 2;
      } else if (len === 127) {
        if (this.buffered.length < offset + 8) return;
        const hi = this.buffered.readUInt32BE(offset);
        const lo = this.buffered.readUInt32BE(offset + 4);
        len = hi * 0x100000000 + lo;
        offset += 8;
      }
      const maskLen = masked ? 4 : 0;
      if (this.buffered.length < offset + maskLen + len) return;
      const mask = masked ? this.buffered.subarray(offset, offset + 4) : null;
      offset += maskLen;
      const payload = this.buffered.subarray(offset, offset + len);
      let data = payload;
      if (mask) {
        data = Buffer.alloc(len);
        for (let i = 0; i < len; i++) data[i] = payload[i]! ^ mask[i % 4]!;
      }
      this.buffered = this.buffered.subarray(offset + len);
      if (opcode === 0x8) {
        this.cleanup();
        return;
      }
      if (opcode === 0x9) {
        this.sendFrame(0xa, data);
        continue;
      }
      if (opcode === 0x1 || opcode === 0x0) {
        if (opcode === 0x1) this.fragBuf = Buffer.from(data);
        else this.fragBuf = Buffer.concat([this.fragBuf, data]);
        if (fin) {
          const text = this.fragBuf.toString('utf8');
          this.fragBuf = Buffer.alloc(0);
          this.onMessage(text);
        }
      }
    }
  }

  private sendFrame(opcode: number, payload: Buffer): void {
    if (!this.sock || this.sock.destroyed) return;
    const mask = randomBytes(4);
    const header = Buffer.alloc(2 + 4);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | (payload.length & 0x7f);
    mask.copy(header, 2);
    const masked = Buffer.alloc(payload.length);
    for (let i = 0; i < payload.length; i++) masked[i] = payload[i]! ^ mask[i % 4]!;
    try {
      this.sock.write(Buffer.concat([header, masked]));
    } catch {
      /* ignore */
    }
  }

  private cleanup(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.sock?.destroy();
    } catch {
      /* ignore */
    }
    try {
      this.req?.destroy();
    } catch {
      /* ignore */
    }
    if (!this.explicitClose) this.onClose?.();
  }

  close(): void {
    this.explicitClose = true;
    this.cleanup();
  }
}

export class WebSocketStream implements WsStream {
  private readonly opts: http.RequestOptions;
  private readonly path: string;
  private readonly onError?: (err: Error) => void;

  constructor(opts: http.RequestOptions, path: string, onError?: (err: Error) => void) {
    this.opts = opts;
    this.path = path;
    this.onError = onError;
  }

  subscribe(onMessage: (data: string) => void, onClose?: () => void): WsConnection {
    const conn = new RawWsConnection(onMessage, this.onError, onClose);
    conn.start({ ...this.opts, path: this.path, headers: this.opts.headers });
    return conn;
  }
}

export function httpWsOptions(baseUrl: string, secret?: string): http.RequestOptions {
  const u = new URL(baseUrl);
  const headers: Record<string, string> = {};
  if (secret) headers['Authorization'] = `Bearer ${secret}`;
  return {
    hostname: u.hostname,
    port: u.port || (u.protocol === 'https:' ? 443 : 80),
    headers,
  };
}

export function unixWsOptions(socketPath: string, secret?: string): http.RequestOptions {
  const headers: Record<string, string> = {};
  if (secret) headers['Authorization'] = `Bearer ${secret}`;
  return { socketPath, headers };
}
