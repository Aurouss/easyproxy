import React, { useEffect, useMemo, useState } from 'react';
import { Box, Text } from 'ink';
import type { AppContext } from '../data.js';
import type { Theme } from '../theme.js';
import { Panel } from '../components/Shell.js';
import { useKey, editTextAction } from '../hooks/useKey.js';
import { windowRows } from '../window.js';
import type { Rule } from '../../core/types.js';

export interface RulesProps {
  ctx: AppContext;
  theme: Theme;
  focused: boolean;
}

const STAT_KEYS = ['DomainSuffix', 'DomainKeyword', 'IPCIDR', 'Domain'];

export function ruleTypeStats(rules: Rule[]): Record<string, number> {
  const stats: Record<string, number> = {};
  for (const r of rules) stats[r.type] = (stats[r.type] ?? 0) + 1;
  return stats;
}

export function filterRules(rules: Rule[], query: string, typeFilter?: string): Rule[] {
  const q = query.trim().toLowerCase();
  return rules.filter((r) => {
    if (typeFilter && r.type !== typeFilter) return false;
    if (!q) return true;
    return (
      r.type.toLowerCase().includes(q) ||
      String(r.payload).toLowerCase().includes(q) ||
      String(r.proxy).toLowerCase().includes(q)
    );
  });
}

/** IPv4 是否落在 CIDR 网段内（不含 IPv6，够用即可）。 */
export function ipv4InCidr(ip: string, cidr: string): boolean {
  const [net, bitsRaw] = cidr.split('/');
  if (!net || !/^\d{1,3}(\.\d{1,3}){3}$/.test(ip) || !/^\d{1,3}(\.\d{1,3}){3}$/.test(net)) return false;
  const bits = Number.parseInt(bitsRaw ?? '32', 10);
  if (!Number.isFinite(bits) || bits < 0 || bits > 32) return false;
  const toNum = (s: string): number => s.split('.').reduce((acc, o) => (acc << 8) + Number(o), 0) >>> 0;
  const ipNum = toNum(ip);
  const netNum = toNum(net);
  if (bits === 0) return true;
  const mask = (0xffffffff << (32 - bits)) >>> 0;
  return (ipNum & mask) === (netNum & mask);
}

/** 简单测试匹配：根据规则类型与 payload 判断是否命中（不引入完整内核规则引擎）。 */
export function matchRule(rule: Rule, target: string): boolean {
  const p = String(rule.payload);
  const t = target.trim().toLowerCase();
  switch (rule.type) {
    case 'Domain':
      return t === p.toLowerCase();
    case 'DomainSuffix':
      return t === p.toLowerCase() || t.endsWith('.' + p.toLowerCase());
    case 'DomainKeyword':
      return t.includes(p.toLowerCase());
    case 'IPCIDR':
      return ipv4InCidr(t, p);
    case 'Match':
      return true;
    default:
      return t.includes(p.toLowerCase());
  }
}

export function Rules({ ctx, theme, focused }: RulesProps): React.ReactElement {
  const [rules, setRules] = useState<Rule[]>([]);
  const [idx, setIdx] = useState(0);
  const [query, setQuery] = useState('');
  const [typing, setTyping] = useState(false);
  const [typeFilter, setTypeFilter] = useState<string | undefined>();
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!ctx.client) return;
    void ctx.client.rules().then(setRules).catch((err: unknown) => setMessage(err instanceof Error ? err.message : String(err)));
  }, [ctx]);

  const stats = useMemo(() => ruleTypeStats(rules), [rules]);
  const others = Object.entries(stats)
    .filter(([k]) => !STAT_KEYS.includes(k))
    .reduce((s, [, v]) => s + v, 0);
  const filtered = useMemo(() => filterRules(rules, query, typeFilter), [rules, query, typeFilter]);
  const activeIdx = Math.min(idx, Math.max(0, filtered.length - 1));

  useKey(
    (input, key) => {
      if (typing) {
        if (key.escape || key.return) {
          setTyping(false);
          return;
        }
        const action = editTextAction(input, key);
        if (action?.kind === 'backspace') {
          setQuery((q) => q.slice(0, -action.count));
          setIdx(0);
        } else if (action?.kind === 'append') {
          setQuery((q) => q + action.text);
          setIdx(0);
        }
        return;
      }
      if (key.upArrow) setIdx((i) => Math.max(0, i - 1));
      else if (key.downArrow) setIdx((i) => Math.min(filtered.length - 1, i + 1));
      else if (input === '/') {
        setTyping(true);
        setQuery('');
      } else if (input === 'a') {
        setTypeFilter(undefined);
        setIdx(0);
      } else if (input === 'd') {
        setTypeFilter(typeFilter === 'DomainSuffix' ? undefined : 'DomainSuffix');
        setIdx(0);
      } else if (input === 'i') {
        setTypeFilter(typeFilter === 'IPCIDR' ? undefined : 'IPCIDR');
        setIdx(0);
      } else if (input === 't') {
        const r = filtered[Math.min(idx, filtered.length - 1)];
        if (r) setMessage(`测试匹配: ${r.type},${r.payload},${r.proxy}`);
      } else if (key.escape) {
        setQuery('');
        setTypeFilter(undefined);
      }
    },
    focused,
  );

  return (
    <Box flexDirection="column" flexGrow={1}>
      <Box paddingX={1}>
        <Text bold color={focused ? theme.primary : theme.text}>规则</Text>
        <Text color={theme.dim}> {rules.length} 条 · 支持搜索、命中统计、跳转到代理组</Text>
      </Box>
      <Box paddingX={1}>
        {STAT_KEYS.map((k) => (
          <Box key={k} borderStyle="single" borderColor={theme.border} paddingX={1} flexGrow={1}>
            <Text color={theme.dim}>{k} </Text>
            <Text bold color={theme.primary}>{stats[k] ?? 0}</Text>
          </Box>
        ))}
        <Box borderStyle="single" borderColor={theme.border} paddingX={1} flexGrow={1}>
          <Text color={theme.dim}>其他 </Text>
          <Text bold color={theme.primary}>{others}</Text>
        </Box>
      </Box>
      <Panel theme={theme} title="规则列表" subtitle={typeFilter ? `筛选: ${typeFilter}` : undefined} focused={focused}>
        <Box>
          <Text color={theme.accent}>{typing ? '搜索: ' : '搜索规则值 / 目标 '}</Text>
          {typing && <Text>{query}</Text>}
          {typing && <Text color={theme.dim}>_</Text>}
        </Box>
        <Box>
          <Text bold color={theme.dim}> {'#'} {'类型'.padEnd(14)} {'规则值'.padEnd(28)} {'目标'.padEnd(14)} 命中</Text>
        </Box>
        {windowRows(filtered, activeIdx, 16).map(({ item: r, index, active }) => {
          return (
            <Box key={`${r.type}-${r.payload}-${index}`}>
              <Text color={active ? theme.primary : theme.dim}>{active ? '❯' : ' '} </Text>
              <Text color={theme.dim}>{String(index + 1).padStart(3, ' ')} </Text>
              <Text color={theme.accent}>{String(r.type).padEnd(14, ' ')}</Text>
              <Text color={theme.text}>{String(r.payload).padEnd(28, ' ').slice(0, 28)}</Text>
              <Text color={theme.primary}>{String(r.proxy).padEnd(14, ' ').slice(0, 14)}</Text>
              <Text color={theme.dim}>{typeof r.size === 'number' ? r.size : ''}</Text>
            </Box>
          );
        })}
        {filtered.length === 0 && <Text color={theme.dim}>无匹配规则</Text>}
        {message && <Text color={theme.good}>✓ {message}</Text>}
      </Panel>
    </Box>
  );
}
