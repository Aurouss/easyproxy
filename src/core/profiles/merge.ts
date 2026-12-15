import { deepMerge, isPlainObject } from '../yaml.js';
import type { OverrideLayers } from './types.js';

export interface MergeResult {
  config: Record<string, unknown>;
  /** 实际生效的变更统计，便于界面反馈 */
  stats: {
    rules: { prepend: number; append: number; deleted: number };
    proxies: { prepend: number; append: number; deleted: number };
    groups: { prepend: number; append: number; deleted: number };
  };
}

type ListKey = 'rules' | 'proxies' | 'groups';

function applyMerge(base: Record<string, unknown>, merge: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!merge) return base;
  // 顶层递归深合并即可（Verge 的 Merge 语义即用覆盖项覆盖/合并订阅配置）
  return deepMerge(base, merge);
}

function itemKey(section: ListKey, item: unknown): string {
  if (section === 'rules') {
    // 规则删除按「匹配规则值」：取规则字符串的前两段（TYPE,payload）
    const s = String(item);
    const parts = s.split(',').map((p) => p.trim());
    return parts.length >= 2 ? `${parts[0]},${parts[1]}` : s;
  }
  if (isPlainObject(item) && typeof item.name === 'string') return item.name;
  return String(item);
}

function applyListOverride(
  base: unknown[],
  override:
    | { prepend?: unknown[]; append?: unknown[]; delete?: unknown[] }
    | undefined,
  section: ListKey,
): { list: unknown[]; stats: { prepend: number; append: number; deleted: number } } {
  const stats = { prepend: 0, append: 0, deleted: 0 };
  let list = Array.isArray(base) ? [...base] : [];
  if (!override) return { list, stats };

  // 1) delete：先按 delete 列表删除
  const del = Array.isArray(override.delete) ? override.delete : [];
  if (del.length > 0) {
    const delKeys = new Set(del.map((d) => itemKey(section, d)));
    const before = list.length;
    list = list.filter((item) => !delKeys.has(itemKey(section, item)));
    stats.deleted = before - list.length;
  }

  // 2) prepend：前置（保持顺序）
  const pre = Array.isArray(override.prepend) ? override.prepend : [];
  if (pre.length > 0) {
    list = [...pre, ...list];
    stats.prepend = pre.length;
  }

  // 3) append：后置（保持顺序）
  const app = Array.isArray(override.append) ? override.append : [];
  if (app.length > 0) {
    list = [...list, ...app];
    stats.append = app.length;
  }

  return { list, stats };
}

/**
 * 合并订阅配置与覆盖层。
 * 顺序：订阅原始 → Merge（深合并）→ Rules → Proxies → Groups。
 */
export function mergeConfig(
  base: Record<string, unknown>,
  layers: OverrideLayers,
): MergeResult {
  let config: Record<string, unknown> = isPlainObject(base) ? { ...base } : {};

  if (layers.merge) {
    config = applyMerge(config, layers.merge);
  }

  const sections: ListKey[] = ['proxies', 'groups', 'rules'];
  const configKeys: Record<ListKey, string> = { proxies: 'proxies', groups: 'proxy-groups', rules: 'rules' };
  const stats: MergeResult['stats'] = {
    rules: { prepend: 0, append: 0, deleted: 0 },
    proxies: { prepend: 0, append: 0, deleted: 0 },
    groups: { prepend: 0, append: 0, deleted: 0 },
  };

  for (const section of sections) {
    const override = layers[section];
    if (!override) continue;
    const cfgKey = configKeys[section];
    const baseList = Array.isArray(config[cfgKey]) ? (config[cfgKey] as unknown[]) : [];
    const { list, stats: s } = applyListOverride(baseList, override, section);
    config[cfgKey] = list;
    stats[section] = s;
  }

  return { config, stats };
}
