import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { MihomoClient } from '../src/core/mihomo/client.js';
import { findKernelBinary } from '../src/core/validate.js';

const KERNEL = findKernelBinary();

/** 找一个空闲端口（避免与 GUI 内核的 7897/9090 冲突）。 */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function waitFor(check: () => Promise<boolean>, timeoutMs = 8000): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      if (await check()) return true;
    } catch {
      /* retry */
    }
    await sleep(200);
  }
  return false;
}

interface Instance {
  dir: string;
  child: ChildProcess;
  httpPort: number;
  mixedPort: number;
  socketPath: string;
  secret: string;
  client: MihomoClient;
}

describe.skipIf(!KERNEL)('集成：真实 mihomo 实例全链路', () => {
  let inst: Instance;

  beforeAll(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'easyproxy-it-'));
    const httpPort = await freePort();
    const mixedPort = await freePort();
    const socketPath = path.join(dir, 'mihomo.sock');
    const secret = 'it-secret-' + Math.random().toString(36).slice(2);
    // dummy 节点指向不可达地址：测速会超时返回 0，但不影响 select/列表
    const config = [
      `mixed-port: ${mixedPort}`,
      'socks-port: 0',
      'allow-lan: false',
      'mode: rule',
      'log-level: info',
      `external-controller: 127.0.0.1:${httpPort}`,
      `secret: ${secret}`,
      `external-controller-unix: ${socketPath}`,
      'proxies:',
      '  - name: dummy-a',
      '    type: socks5',
      '    server: 127.0.0.1',
      '    port: 1',
      '  - name: dummy-b',
      '    type: socks5',
      '    server: 127.0.0.1',
      '    port: 2',
      'proxy-groups:',
      '  - name: 测试组',
      '    type: select',
      '    proxies: [dummy-a, dummy-b, DIRECT]',
      'rules:',
      '  - DOMAIN-SUFFIX,example.com,测试组',
      '  - MATCH,测试组',
      '',
    ].join('\n');
    fs.writeFileSync(path.join(dir, 'config.yaml'), config, 'utf8');
    const child = spawn(KERNEL!, ['-d', dir, '-f', path.join(dir, 'config.yaml')], { stdio: ['ignore', 'pipe', 'pipe'] });
    const client = new MihomoClient({ endpoint: `http://127.0.0.1:${httpPort}`, secret, timeoutMs: 2000 });
    const ready = await waitFor(async () => (await client.version()).version.length > 0, 10000);
    if (!ready) {
      child.kill();
      throw new Error('临时 mihomo 实例未能在 10s 内就绪');
    }
    inst = { dir, child, httpPort, mixedPort, socketPath, secret, client };
  }, 20000);

  afterAll(() => {
    try {
      inst?.child.kill('SIGTERM');
    } catch {
      /* ignore */
    }
    try {
      if (inst) fs.rmSync(inst.dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  it('HTTP 传输：version / configs / proxies / rules', async () => {
    const v = await inst.client.version();
    expect(v.version).toMatch(/^v?\d+\.\d+\.\d+$/);
    const cfg = await inst.client.configs();
    expect(cfg['mixed-port']).toBe(inst.mixedPort);
    expect(cfg.mode).toBe('rule');
    const proxies = await inst.client.proxies();
    expect(proxies['测试组']!.all).toContain('dummy-a');
    const rules = await inst.client.rules();
    expect(rules.some((r) => r.type === 'DomainSuffix' && r.payload === 'example.com')).toBe(true);
  });

  it('unix socket 传输同源可用', async () => {
    const unixClient = new MihomoClient({ endpoint: `unix://${inst.socketPath}`, secret: inst.secret, timeoutMs: 2000 });
    const v = await unixClient.version();
    expect(v.version).toBe((await inst.client.version()).version);
    const proxies = await unixClient.proxies();
    expect(Object.keys(proxies)).toContain('测试组');
  });

  it('错误 secret 返回 401', async () => {
    const bad = new MihomoClient({ endpoint: `http://127.0.0.1:${inst.httpPort}`, secret: 'wrong', timeoutMs: 2000 });
    await expect(bad.version()).rejects.toThrow(/401/);
  });

  it('select 切换节点 → proxy 反映当前选择', async () => {
    await inst.client.select('测试组', 'dummy-b');
    const detail = await inst.client.proxy('测试组');
    expect(detail.now).toBe('dummy-b');
    await inst.client.select('测试组', 'DIRECT');
    expect((await inst.client.proxy('测试组')).now).toBe('DIRECT');
  });

  it('patchConfigs 切模式', async () => {
    await inst.client.patchConfigs({ mode: 'global' });
    expect((await inst.client.configs()).mode).toBe('global');
    await inst.client.patchConfigs({ mode: 'rule' });
    expect((await inst.client.configs()).mode).toBe('rule');
  });

  it('delay 对不可达节点返回 0（超时语义）', async () => {
    const d = await inst.client.delay('dummy-a', 'http://example.com', 400);
    expect(d).toBe(0);
  });

  it('reloadConfig 重载同一配置成功', async () => {
    await expect(inst.client.reloadConfig(path.join(inst.dir, 'config.yaml'), true)).resolves.toBeUndefined();
    // 重载后仍可读取
    expect((await inst.client.version()).version).toMatch(/\d+\.\d+\.\d+/);
  });

  it('connections 列表可读（可能为空）且 closeAllConnections 不报错', async () => {
    const conns = await inst.client.connections();
    expect(Array.isArray(conns)).toBe(true);
    await expect(inst.client.closeAllConnections()).resolves.toBeUndefined();
  });

  it('CLI 真实子进程：status / proxy groups / mode / profile / config（隔离 home）', () => {
    // 用 tsx 跑 CLI，走真实 HTTP 临时实例
    const root = path.join(inst.dir, 'home');
    fs.mkdirSync(root, { recursive: true });
    const cli = path.resolve(import.meta.dirname, '..', 'src', 'cli.ts');
    const tsx = path.resolve(import.meta.dirname, '..', 'node_modules', '.bin', 'tsx');
    const run = (args: string[]) =>
      spawnSync(tsx, [cli, ...args, '--home', root, '--endpoint', `http://127.0.0.1:${inst.httpPort}`, '--secret', inst.secret], {
        encoding: 'utf8',
        timeout: 15000,
      });

    const status = run(['status', '--json']);
    expect(status.status).toBe(0);
    const statusJson = JSON.parse(status.stdout);
    expect(statusJson.connected).toBe(true);
    expect(statusJson.version).toMatch(/\d+\.\d+\.\d+/);

    const groups = run(['proxy', 'groups', '--json']);
    expect(groups.status).toBe(0);
    expect(JSON.parse(groups.stdout).some((g: { group: string }) => g.group === '测试组')).toBe(true);

    const ls = run(['proxy', 'ls', '--json', '--group', '测试组']);
    expect(ls.status).toBe(0);
    expect(JSON.parse(ls.stdout).some((i: { node: string }) => i.node === 'dummy-a')).toBe(true);

    const use = run(['proxy', 'use', '测试组', 'dummy-a', '--json']);
    expect(use.status).toBe(0);
    expect(JSON.parse(use.stdout)).toMatchObject({ ok: true, node: 'dummy-a' });

    const mode = run(['mode', 'direct', '--json']);
    expect(mode.status).toBe(0);
    expect(JSON.parse(mode.stdout)).toEqual({ mode: 'direct' });
    run(['mode', 'rule']);

    // 本地 profile + config validate（真实 mihomo -t）
    const localYaml = path.join(inst.dir, 'local-profile.yaml');
    fs.writeFileSync(localYaml, 'proxies:\n  - name: x\n    type: socks5\n    server: 127.0.0.1\n    port: 1\nproxy-groups:\n  - name: 测试组\n    type: select\n    proxies: [x, DIRECT]\nrules:\n  - MATCH,测试组\n', 'utf8');
    const add = run(['profile', 'add', localYaml, '--name', '本地订阅', '--use', '--json']);
    expect(add.status).toBe(0);
    expect(JSON.parse(add.stdout)).toMatchObject({ ok: true, name: '本地订阅', type: 'local' });

    const pls = run(['profile', 'ls', '--json']);
    expect(pls.status).toBe(0);
    expect(JSON.parse(pls.stdout)[0]).toMatchObject({ name: '本地订阅', current: true });

    const validate = run(['config', 'validate', '--json']);
    expect(validate.status).toBe(0);
    expect(JSON.parse(validate.stdout).ok).toBe(true);

    // config apply 写到临时 output（不碰 /etc/mihomo），并热重载到临时实例
    const out = path.join(inst.dir, 'applied-config.yaml');
    const apply = run(['config', 'apply', '--output', out, '--json']);
    expect(apply.status).toBe(0);
    const applyJson = JSON.parse(apply.stdout);
    expect(applyJson.ok).toBe(true);
    expect(applyJson.writtenPath).toBe(out);
    expect(fs.existsSync(out)).toBe(true);
    expect(fs.readFileSync(out, 'utf8')).toContain('mixed-port: 7897');
  }, 60000);
});
