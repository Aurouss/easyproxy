import type { MihomoClient } from './mihomo/client.js';
import type { ProxyInfo } from './types.js';

export interface GroupListing {
  group: string;
  type: string;
  now?: string;
  nodes: string[];
}

/** 列出可切换的策略组（排除内置的直接/拒绝组）。 */
export function listGroups(proxies: Record<string, ProxyInfo>): GroupListing[] {
  return Object.values(proxies)
    .filter((p) => Array.isArray(p.all) && p.all!.length > 0 && p.type !== 'Direct' && p.type !== 'Reject')
    .map((p) => ({ group: p.name, type: p.type, now: p.now, nodes: p.all ?? [] }));
}

export interface ProxyListingItem {
  group: string;
  node: string;
  type?: string;
  delay?: number;
  alive?: boolean;
  current: boolean;
}

/** 列出节点（可按组过滤）。延迟取自节点 history 最后一条。 */
export function listProxies(proxies: Record<string, ProxyInfo>, groupFilter?: string): ProxyListingItem[] {
  const groups = listGroups(proxies).filter((g) => !groupFilter || g.group === groupFilter);
  const items: ProxyListingItem[] = [];
  for (const g of groups) {
    for (const node of g.nodes) {
      const p = proxies[node];
      const delay = p?.history?.[p.history.length - 1]?.delay;
      items.push({
        group: g.group,
        node,
        type: p?.type,
        delay,
        alive: p?.alive,
        current: g.now === node,
      });
    }
  }
  return items;
}

export interface DelayResult {
  group: string;
  results: Array<{ node: string; delay: number }>;
}

/** 并发测速某个组下所有节点（delay=0 表示不可用/超时）。 */
export async function testGroup(
  client: MihomoClient,
  group: string,
  url: string,
  timeout = 3000,
): Promise<DelayResult> {
  const detail = await client.proxy(group);
  const nodes = (detail.all ?? []).filter(
    (n) => !['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE'].includes(n),
  );
  const results = await Promise.all(
    nodes.map(async (node) => {
      try {
        return { node, delay: await client.delay(node, url, timeout) };
      } catch {
        return { node, delay: 0 };
      }
    }),
  );
  return { group, results };
}

/** 测所有可测组。 */
export async function testAllGroups(
  client: MihomoClient,
  proxies: Record<string, ProxyInfo>,
  url: string,
  timeout = 3000,
): Promise<DelayResult[]> {
  const groups = listGroups(proxies);
  return Promise.all(groups.map((g) => testGroup(client, g.group, url, timeout)));
}

export interface SwitchResult {
  ok: boolean;
  group: string;
  node: string;
  error?: string;
}

/** 切换节点：验证 node 属于组内节点后调用 select。 */
export async function switchProxy(client: MihomoClient, group: string, node: string): Promise<SwitchResult> {
  const detail = await client.proxy(group).catch(() => null);
  if (!detail) return { ok: false, group, node, error: `找不到策略组: ${group}` };
  if (!Array.isArray(detail.all) || !detail.all.includes(node)) {
    return { ok: false, group, node, error: `节点 ${node} 不在策略组 ${group} 中` };
  }
  try {
    await client.select(group, node);
    return { ok: true, group, node };
  } catch (err) {
    return { ok: false, group, node, error: err instanceof Error ? err.message : String(err) };
  }
}
