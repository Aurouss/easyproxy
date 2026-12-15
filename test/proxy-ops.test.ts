import { describe, it, expect, vi } from 'vitest';
import { listGroups, listProxies, testGroup, testAllGroups, switchProxy } from '../src/core/proxy-ops.js';
import type { MihomoClient } from '../src/core/mihomo/client.js';
import type { ProxyInfo } from '../src/core/types.js';

const proxies: Record<string, ProxyInfo> = {
  '自动选择': {
    name: '自动选择',
    type: 'URLTest',
    alive: true,
    now: '香港 118',
    all: ['香港 118', '香港 201', 'DIRECT'],
  },
  '故障转移': { name: '故障转移', type: 'Fallback', alive: true, now: '香港 201', all: ['香港 201', '香港 118'] },
  '香港 118': { name: '香港 118', type: 'Vless', alive: true, history: [{ time: '', delay: 26 }] },
  '香港 201': { name: '香港 201', type: 'Vless', alive: true, history: [{ time: '', delay: 31 }] },
  DIRECT: { name: 'DIRECT', type: 'Direct', alive: true },
  REJECT: { name: 'REJECT', type: 'Reject', alive: true },
};

function mockClient(): MihomoClient & { select: ReturnType<typeof vi.fn> } {
  const select = vi.fn(async () => {});
  const delay = vi.fn(async (name: string) => {
    if (name === '香港 201') throw new Error('timeout');
    return name === '香港 118' ? 26 : 0;
  });
  const client = {
    proxies: async () => proxies,
    proxy: async (name: string) => {
      const p = proxies[name];
      if (!p) throw new Error(`proxy not found: ${name}`);
      return p;
    },
    select,
    delay,
  } as unknown as MihomoClient & { select: ReturnType<typeof vi.fn> };
  return client;
}

describe('listGroups / listProxies', () => {
  it('列出策略组，排除 Direct/Reject', () => {
    const groups = listGroups(proxies);
    expect(groups.map((g) => g.group)).toEqual(['自动选择', '故障转移']);
    expect(groups[0]).toMatchObject({ type: 'URLTest', now: '香港 118' });
    expect(groups[0]!.nodes).toEqual(['香港 118', '香港 201', 'DIRECT']);
  });

  it('列出节点带 delay/current 并按组过滤', () => {
    const items = listProxies(proxies, '故障转移');
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ group: '故障转移', node: '香港 201', delay: 31, current: true });
    expect(items[1]).toMatchObject({ node: '香港 118', delay: 26, current: false });
  });
});

describe('测速', () => {
  it('testGroup 过滤内置节点并吞掉超时', async () => {
    const c = mockClient();
    const r = await testGroup(c, '自动选择', 'https://x/204', 1000);
    expect(r.group).toBe('自动选择');
    expect(r.results.map((x) => x.node)).toEqual(['香港 118', '香港 201']);
    expect(r.results.find((x) => x.node === '香港 201')!.delay).toBe(0);
    expect(r.results.find((x) => x.node === '香港 118')!.delay).toBe(26);
  });

  it('testAllGroups 覆盖所有组', async () => {
    const c = mockClient();
    const all = await testAllGroups(c, proxies, 'https://x/204');
    expect(all.map((g) => g.group)).toEqual(['自动选择', '故障转移']);
  });
});

describe('switchProxy', () => {
  it('成功切换某个组内节点', async () => {
    const c = mockClient();
    const r = await switchProxy(c, '自动选择', '香港 201');
    expect(r).toEqual({ ok: true, group: '自动选择', node: '香港 201' });
    expect(c.select).toHaveBeenCalledWith('自动选择', '香港 201');
  });

  it('组不存在 / 节点不在组内 给明确错误', async () => {
    const c = mockClient();
    expect((await switchProxy(c, '不存在', 'x')).error).toContain('找不到策略组');
    expect((await switchProxy(c, '自动选择', '日本')).error).toContain('不在策略组');
    expect(c.select).not.toHaveBeenCalled();
  });

  it('select 抛错时返回错误信息', async () => {
    const c = mockClient();
    c.select.mockRejectedValueOnce(new Error('boom'));
    const r = await switchProxy(c, '自动选择', '香港 118');
    expect(r.ok).toBe(false);
    expect(r.error).toBe('boom');
  });
});
