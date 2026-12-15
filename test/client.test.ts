import http from 'node:http';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { HttpTransport } from '../src/core/mihomo/transport.js';
import { MihomoClient } from '../src/core/mihomo/client.js';

let server: http.Server;
let baseUrl: string;
let lastAuth: string | undefined;
let lastBody: unknown;

const fixtures = {
  version: { version: 'v1.19.33', meta: true },
  configs: { 'mixed-port': 7897, mode: 'rule', tun: { enable: true, stack: 'system', 'auto-route': true, 'auto-detect-interface': true, 'dns-hijack': ['any:53'] } },
  proxies: {
    proxies: {
      '自动选择': { name: '自动选择', type: 'URLTest', alive: true, now: '香港 118 | 专线', all: ['香港 118 | 专线'] },
    },
  },
  rules: { rules: [{ type: 'DomainSuffix', payload: 'googleapis.com', proxy: '自动选择' }] },
  memory: { inuse: 1234, oslimit: 0 },
  connections: { connections: [] },
};

beforeAll(async () => {
  server = http.createServer((req, res) => {
    lastAuth = req.headers['authorization'] as string | undefined;
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (body) {
        try {
          lastBody = JSON.parse(body);
        } catch {
          lastBody = body;
        }
      }
      const url = new URL(req.url ?? '/', 'http://localhost');
      const send = (obj: unknown) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(obj));
      };
      if (url.pathname === '/version') return send(fixtures.version);
      if (url.pathname === '/configs' && req.method === 'GET') return send(fixtures.configs);
      if (url.pathname === '/configs' && (req.method === 'PATCH' || req.method === 'PUT')) {
        res.writeHead(204);
        return res.end();
      }
      if (url.pathname === '/proxies') return send(fixtures.proxies);
      if (url.pathname.startsWith('/proxies/')) {
        const name = decodeURIComponent(url.pathname.slice('/proxies/'.length));
        if (url.pathname.endsWith('/delay')) {
          return send({ delay: 26 });
        }
        if (req.method === 'PUT') {
          res.writeHead(204);
          return res.end();
        }
        return send({ name, type: 'Selector', all: [], now: '香港 118 | 专线' });
      }
      if (url.pathname === '/rules') return send(fixtures.rules);
      if (url.pathname === '/memory') return send(fixtures.memory);
      if (url.pathname === '/connections') return send(fixtures.connections);
      res.writeHead(404);
      res.end(JSON.stringify({ message: 'not found' }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  if (typeof addr === 'object' && addr) baseUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('HttpTransport', () => {
  it('携带 Bearer 认证并解析 JSON', async () => {
    const t = new HttpTransport({ baseUrl, secret: 's3cret' });
    const v = await t.request<{ version: string }>('GET', '/version');
    expect(v.version).toBe('v1.19.33');
    expect(lastAuth).toBe('Bearer s3cret');
  });

  it('4xx 抛出错误', async () => {
    const t = new HttpTransport({ baseUrl });
    await expect(t.request('GET', '/nope')).rejects.toThrow(/404/);
  });
});

describe('MihomoClient', () => {
  const make = () => new MihomoClient({ endpoint: baseUrl, secret: 's3cret' });

  it('version / configs', async () => {
    const c = make();
    expect((await c.version()).meta).toBe(true);
    expect((await c.configs())['mixed-port']).toBe(7897);
  });

  it('proxies / proxy detail', async () => {
    const c = make();
    const proxies = await c.proxies();
    expect(proxies['自动选择']?.now).toBe('香港 118 | 专线');
    const detail = await c.proxy('自动选择');
    expect(detail.now).toBe('香港 118 | 专线');
  });

  it('select 发送 PUT {name}', async () => {
    const c = make();
    await c.select('自动选择', '香港 118 | 专线');
    expect(lastBody).toEqual({ name: '香港 118 | 专线' });
  });

  it('delay 返回毫秒数', async () => {
    const c = make();
    expect(await c.delay('香港 118 | 专线', 'http://www.gstatic.com/generate_204')).toBe(26);
  });

  it('rules / memory / connections', async () => {
    const c = make();
    expect((await c.rules())[0]?.type).toBe('DomainSuffix');
    expect((await c.memory()).inuse).toBe(1234);
    expect(await c.connections()).toEqual([]);
  });

  it('patchConfigs 发送 PATCH', async () => {
    const c = make();
    await c.patchConfigs({ mode: 'global' });
    expect(lastBody).toEqual({ mode: 'global' });
  });
});
