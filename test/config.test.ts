import { describe, it, expect } from 'vitest';
import http from 'node:http';
import { mergeConfig } from '../src/core/profiles/merge.js';
import {
  normalizeSubscriptionContent,
  parseSubscriptionUserinfo,
  isProfileDue,
  formatBytes,
  formatExpire,
  fetchSubscription,
  resolveSubscriptionProxy,
} from '../src/core/profiles/subscription.js';
import { buildRuntimeConfig, generateSecret, defaultDnsConfig } from '../src/core/config.js';
import type { OverrideLayers, ProfileItem } from '../src/core/profiles/types.js';

const baseConfig = () => ({
  'mixed-port': 7890,
  mode: 'rule',
  proxies: [
    { name: 'hk-1', type: 'vless', server: 'a.com', port: 443 },
    { name: 'jp-1', type: 'trojan', server: 'b.com', port: 443 },
  ],
  'proxy-groups': [
    { name: '自动选择', type: 'url-test', proxies: ['hk-1', 'jp-1'] },
    { name: '直连', type: 'select', proxies: ['DIRECT'] },
  ],
  rules: [
    'DOMAIN-SUFFIX,google.com,自动选择',
    'DOMAIN-KEYWORD,github,自动选择',
    'MATCH,直连',
  ],
});

describe('mergeConfig — 覆盖项语义', () => {
  it('无覆盖层时原样返回', () => {
    const { config } = mergeConfig(baseConfig(), {});
    expect(config['proxies']).toHaveLength(2);
    expect(config['rules']).toHaveLength(3);
  });

  it('Merge 深合并覆盖顶层字段', () => {
    const layers: OverrideLayers = { merge: { 'mixed-port': 7900, 'allow-lan': true } };
    const { config } = mergeConfig(baseConfig(), layers);
    expect(config['mixed-port']).toBe(7900);
    expect(config['allow-lan']).toBe(true);
    expect(config['proxies']).toHaveLength(2); // 未受影响
  });

  it('rules prepend 放在最前面', () => {
    const layers: OverrideLayers = { rules: { prepend: ['DOMAIN-SUFFIX,openai.com,自动选择'] } };
    const { config, stats } = mergeConfig(baseConfig(), layers);
    expect((config['rules'] as string[])[0]).toBe('DOMAIN-SUFFIX,openai.com,自动选择');
    expect(stats.rules.prepend).toBe(1);
    expect(config['rules']).toHaveLength(4);
  });

  it('rules append 追加在末尾', () => {
    const layers: OverrideLayers = { rules: { append: ['DOMAIN,local.test,直连'] } };
    const { config } = mergeConfig(baseConfig(), layers);
    const rules = config['rules'] as string[];
    expect(rules[rules.length - 1]).toBe('DOMAIN,local.test,直连');
  });

  it('rules delete 按类型+值删除', () => {
    const layers: OverrideLayers = { rules: { delete: ['DOMAIN-SUFFIX,google.com'] } };
    const { config, stats } = mergeConfig(baseConfig(), layers);
    const rules = config['rules'] as string[];
    expect(rules).not.toContain('DOMAIN-SUFFIX,google.com,自动选择');
    expect(stats.rules.deleted).toBe(1);
    expect(rules).toHaveLength(2);
  });

  it('同时 prepend/append/delete 时按 delete→prepend→append 顺序', () => {
    const layers: OverrideLayers = {
      rules: {
        delete: ['DOMAIN-SUFFIX,google.com'],
        prepend: ['DOMAIN-SUFFIX,openai.com,自动选择'],
        append: ['MATCH,直连'],
      },
    };
    const { config } = mergeConfig(baseConfig(), layers);
    const rules = config['rules'] as string[];
    expect(rules[0]).toBe('DOMAIN-SUFFIX,openai.com,自动选择');
    expect(rules).not.toContain('DOMAIN-SUFFIX,google.com,自动选择');
    expect(rules.filter((r) => r === 'MATCH,直连')).toHaveLength(2);
    expect(rules[rules.length - 1]).toBe('MATCH,直连');
  });

  it('proxies/groups 同样支持 prepend/append/delete', () => {
    const layers: OverrideLayers = {
      proxies: {
        delete: ['jp-1'],
        append: [{ name: 'sg-1', type: 'vless', server: 'c.com', port: 443 }],
      },
      groups: {
        prepend: [{ name: '自定', type: 'select', proxies: ['DIRECT'] }],
      },
    };
    const { config } = mergeConfig(baseConfig(), layers);
    const proxies = config['proxies'] as Array<{ name: string }>;
    expect(proxies.map((p) => p.name)).toEqual(['hk-1', 'sg-1']);
    const groups = config['proxy-groups'] as Array<{ name: string }>;
    expect(groups[0]!.name).toBe('自定');
  });

  it('不存在的 delete 不报错', () => {
    const layers: OverrideLayers = { rules: { delete: ['DOMAIN,nope'] } };
    expect(() => mergeConfig(baseConfig(), layers)).not.toThrow();
  });

  it('空覆盖层不影响结果', () => {
    const layers: OverrideLayers = { rules: { prepend: [], append: [], delete: [] } };
    const { config } = mergeConfig(baseConfig(), layers);
    expect(config['rules']).toHaveLength(3);
  });
});

describe('subscription 解析', () => {
  it('parseSubscriptionUserinfo 解析 header', () => {
    const info = parseSubscriptionUserinfo('upload=100; download=200; total=107374182400; expire=1797819447');
    expect(info).toEqual({ upload: 100, download: 200, total: 107374182400, expire: 1797819447 });
  });

  it('normalizeSubscriptionContent 识别 YAML', () => {
    const yaml = 'proxies:\n  - name: a\n    type: vless\nrules:\n  - MATCH,DIRECT\n';
    expect(normalizeSubscriptionContent(yaml).format).toBe('yaml');
  });

  it('normalizeSubscriptionContent 解码 base64 订阅', () => {
    const yaml = 'proxies:\n  - name: a\n    type: vless\n';
    const b64 = Buffer.from(yaml, 'utf8').toString('base64');
    const res = normalizeSubscriptionContent(b64);
    expect(res.format).toBe('base64');
    expect(res.content).toContain('proxies:');
  });

  it('isProfileDue 按 updateInterval 判断', () => {
    const item: ProfileItem = {
      uid: 'u1', type: 'remote', name: 'x', file: 'u1.yaml', url: 'http://x',
      option: { updateInterval: 60, allowAutoUpdate: true },
      updated: 1000,
    };
    expect(isProfileDue(item, 1000 + 30 * 60_000)).toBe(false);
    expect(isProfileDue(item, 1000 + 61 * 60_000)).toBe(true);
    expect(isProfileDue({ ...item, option: { updateInterval: 0 } }, 1e15)).toBe(false);
    expect(isProfileDue({ ...item, type: 'manual' }, 1e15)).toBe(false);
  });

  it('formatBytes / formatExpire', () => {
    expect(formatBytes(107374182400)).toBe('100 GB');
    expect(formatBytes(undefined)).toBe('—');
    expect(formatExpire(undefined)).toBe('—');
    expect(formatExpire(Math.floor(Date.now() / 1000) - 100)).toBe('已过期');
  });

  it('fetchSubscription 使用注入的 fetchImpl 并解析流量头', async () => {
    const fetchImpl = (async () => {
      return new Response('proxies:\n  - name: a\n', {
        status: 200,
        headers: { 'subscription-userinfo': 'upload=1; download=2; total=3; expire=4' },
      });
    }) as unknown as typeof fetch;
    const res = await fetchSubscription('http://fake', { fetchImpl });
    expect(res.format).toBe('yaml');
    expect(res.info.total).toBe(3);
  });

  it('fetchSubscription 展开底层 cause（不再只剩 fetch failed）', async () => {
    const fetchImpl = (async () => {
      const err = new TypeError('fetch failed');
      (err as unknown as { cause: unknown }).cause = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
      throw err;
    }) as unknown as typeof fetch;
    await expect(fetchSubscription('http://fake', { fetchImpl })).rejects.toThrow(/fetch failed: ECONNRESET/);
  });

  it('resolveSubscriptionProxy 优先级：显式 > 环境变量 > 设置 > mixedPort 兜底', () => {
    expect(resolveSubscriptionProxy({ setting: 'auto', mixedPort: 7897 })).toBe('http://127.0.0.1:7897');
    expect(resolveSubscriptionProxy({ setting: 'off', mixedPort: 7897 })).toBeUndefined();
    expect(resolveSubscriptionProxy({ setting: 'http://127.0.0.1:8080', mixedPort: 7897 })).toBe('http://127.0.0.1:8080');
    expect(resolveSubscriptionProxy({ setting: 'off', mixedPort: 7897, explicit: 'http://127.0.0.1:1' })).toBe('http://127.0.0.1:1');
  });

  it('fetchSubscription 通过 HTTP 代理拉取（走代理转发并解析内容）', async () => {
    let hitByProxy = false;
    const server = http.createServer((req, res) => {
      hitByProxy = true;
      res.writeHead(200, {
        'content-type': 'text/plain',
        'subscription-userinfo': 'upload=10; download=20; total=30; expire=40',
      });
      res.end('proxies:\n  - name: proxied\n');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    try {
      const res = await fetchSubscription('http://example.invalid/sub', { proxy: `http://127.0.0.1:${port}` });
      expect(hitByProxy).toBe(true);
      expect(res.format).toBe('yaml');
      expect(res.content).toContain('proxied');
      expect(res.info.total).toBe(30);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('buildRuntimeConfig', () => {
  const base = { 'mixed-port': 7890, tun: { enable: false, stack: 'mips' }, dns: { enable: false } };

  it('强制 tun.stack=system（Linux 不能用 mips）', () => {
    const cfg = buildRuntimeConfig(base, {
      mixedPort: 7900,
      controller: { port: 9090, secret: 's', unix: '/etc/mihomo/mihomo.sock' },
      tun: { enable: true, stack: 'system' },
    });
    expect((cfg['tun'] as Record<string, unknown>)['stack']).toBe('system');
    expect((cfg['tun'] as Record<string, unknown>)['enable']).toBe(true);
  });

  it('设置 mixed-port / controller / secret / unix', () => {
    const cfg = buildRuntimeConfig(base, {
      mixedPort: 7897,
      controller: { port: 9090, secret: 'sec123', unix: '/etc/mihomo/mihomo.sock' },
      tun: { enable: true, stack: 'system' },
    });
    expect(cfg['mixed-port']).toBe(7897);
    expect(cfg['external-controller']).toBe('127.0.0.1:9090');
    expect(cfg['secret']).toBe('sec123');
    expect(cfg['external-controller-unix']).toBe('/etc/mihomo/mihomo.sock');
  });

  it('controller.port=0 时不写 external-controller', () => {
    const cfg = buildRuntimeConfig(base, {
      mixedPort: 7897,
      controller: { port: 0, secret: 's', unix: '/s.sock' },
      tun: { enable: false, stack: 'system' },
    });
    expect(cfg['external-controller']).toBeUndefined();
  });

  it('保留现有 tun 其他字段但强制覆盖核心', () => {
    const cfg = buildRuntimeConfig(
      { tun: { enable: false, stack: 'mips', 'auto-route': false, mtu: 9000 } },
      {
        mixedPort: 7897,
        controller: { port: 0, secret: 's', unix: '/s.sock' },
        tun: { enable: true, stack: 'system', autoRoute: true },
      },
    );
    const tun = cfg['tun'] as Record<string, unknown>;
    expect(tun['mtu']).toBe(9000);
    expect(tun['enable']).toBe(true);
    expect(tun['stack']).toBe('system');
    expect(tun['auto-route']).toBe(true);
  });

  it('保留订阅 dns，缺失时用默认 dns', () => {
    const cfg = buildRuntimeConfig({ 'mixed-port': 1 }, {
      mixedPort: 7897,
      controller: { port: 0, secret: 's', unix: '/s.sock' },
      tun: { enable: true, stack: 'system' },
      dns: defaultDnsConfig(),
    });
    expect((cfg['dns'] as Record<string, unknown>)['enable']).toBe(true);
  });

  it('generateSecret 长度 >= 20', () => {
    expect(generateSecret().length).toBeGreaterThanOrEqual(20);
  });
});
