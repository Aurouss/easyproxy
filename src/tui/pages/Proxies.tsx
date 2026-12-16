import React, { useEffect, useMemo, useState } from 'react';
import { Box, Text } from 'ink';
import type { AppContext } from '../data.js';
import type { Theme } from '../theme.js';
import { delayLevel, formatDelay, levelColor } from '../theme.js';
import { Panel } from '../components/Shell.js';
import { useKey, editTextAction } from '../hooks/useKey.js';
import { windowRows } from '../window.js';
import type { ProxyInfo } from '../../core/types.js';

export interface ProxiesProps {
  ctx: AppContext;
  theme: Theme;
  focused: boolean;
}

interface GroupView {
  name: string;
  type: string;
  now?: string;
  nodes: string[];
}

function buildGroups(proxies: Record<string, ProxyInfo>): GroupView[] {
  return Object.values(proxies)
    .filter((p) => Array.isArray(p.all) && p.all!.length > 0 && p.type !== 'Direct' && p.type !== 'Reject')
    .map((p) => ({ name: p.name, type: p.type, now: p.now, nodes: p.all ?? [] }));
}

export function Proxies({ ctx, theme, focused }: ProxiesProps): React.ReactElement {
  const [proxies, setProxies] = useState<Record<string, ProxyInfo>>({});
  const [groupIdx, setGroupIdx] = useState(0);
  const [nodeIdx, setNodeIdx] = useState(0);
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [delays, setDelays] = useState<Record<string, number>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);

  const reload = (): void => {
    if (!ctx.client) return;
    void ctx.client
      .proxies()
      .then(setProxies)
      .catch((err: unknown) => setMessage(err instanceof Error ? err.message : String(err)));
  };

  useEffect(reload, [ctx]);

  const groups = useMemo(() => buildGroups(proxies), [proxies]);
  const group = groups[Math.min(groupIdx, Math.max(0, groups.length - 1))];
  const nodesAll = group?.nodes ?? [];
  const nodes = query
    ? nodesAll.filter((n) => n.toLowerCase().includes(query.toLowerCase()))
    : nodesAll;
  const activeNodeIdx = Math.min(nodeIdx, Math.max(0, nodes.length - 1));
  const node = nodes[activeNodeIdx];

  const selectNode = (name: string): void => {
    if (!group) return;
    void ctx
      .selectProxy(group.name, name)
      .then(() => {
        setMessage(`已切换到 ${name}`);
        reload();
      })
      .catch((err: unknown) => setMessage(err instanceof Error ? err.message : String(err)));
  };

  const testCurrent = async (): Promise<void> => {
    if (!group || testing) return;
    setTesting(true);
    try {
      const m = await ctx.testGroupDelays(group.name);
      const next: Record<string, number> = { ...delays };
      for (const [k, v] of m) next[k] = v;
      setDelays(next);
      setMessage(`已测速 ${group.name}`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setTesting(false);
    }
  };

  useKey(
    (input, key) => {
      if (searching) {
        if (key.escape) {
          setSearching(false);
          return;
        }
        if (key.return) {
          setSearching(false);
          return;
        }
        const action = editTextAction(input, key);
        if (action?.kind === 'backspace') {
          setQuery((q) => q.slice(0, -action.count));
          setNodeIdx(0);
        } else if (action?.kind === 'append') {
          setQuery((q) => q + action.text);
          setNodeIdx(0);
        }
        return;
      }
      if (key.upArrow) {
        setNodeIdx((i) => Math.max(0, i - 1));
      } else if (key.downArrow) {
        setNodeIdx((i) => Math.min(nodes.length - 1, i + 1));
      } else if (key.leftArrow) {
        setGroupIdx((i) => Math.max(0, i - 1));
        setNodeIdx(0);
      } else if (key.rightArrow) {
        setGroupIdx((i) => Math.min(groups.length - 1, i + 1));
        setNodeIdx(0);
      } else if (key.return && node) {
        selectNode(node);
      } else if (input === '/') {
        setSearching(true);
        setQuery('');
      } else if (input === 't') {
        void testCurrent();
      } else if (input === 'r') {
        reload();
        setMessage('已刷新');
      } else if (input === 'Escape') {
        setQuery('');
      }
    },
    focused,
  );

  return (
    <Box flexDirection="column" flexGrow={1}>
      <Box paddingX={1}>
        <Text bold color={focused ? theme.primary : theme.text}>代理</Text>
        <Text color={theme.dim}> 策略组 → 节点 · 支持搜索、测速、切换</Text>
      </Box>
      <Box flexGrow={1} paddingX={1}>
        <Panel theme={theme} title="策略组" subtitle={`${groups.length} 个`} focused={focused}>
          {groups.length === 0 && <Text color={theme.dim}>未连接内核或无策略组</Text>}
          {groups.map((g, i) => {
            const active = i === groupIdx;
            return (
              <Box key={g.name}>
                <Text color={active ? theme.primary : theme.dim}>{active ? '● ' : '  '}</Text>
                <Text bold={active}>{g.name}</Text>
                <Text color={theme.dim}> {g.type}</Text>
              </Box>
            );
          })}
        </Panel>

        <Panel theme={theme} title={group ? group.name : '节点'} subtitle={group ? `当前 ${group.now ?? '—'}` : ''} focused={focused}>
          <Box>
            <Text color={theme.accent}>{searching ? '搜索: ' : '搜索节点... '}</Text>
            {searching && <Text color={theme.text}>{query}</Text>}
            {searching && <Text color={theme.dim}>_</Text>}
          </Box>
          <Box>
            <Text bold color={theme.dim}>{'  '}节点{'                     '}类型{'        '}延迟{'          '}状态</Text>
          </Box>
          {nodes.length === 0 && <Text color={theme.dim}>{nodesAll.length === 0 ? '（无节点）' : '无匹配节点'}</Text>}
          {windowRows(nodes, activeNodeIdx, 14).map(({ item: name, active }) => {
            const p = proxies[name];
            const d = delays[name] ?? p?.history?.[p.history.length - 1]?.delay;
            const lv = delayLevel(d);
            const isNow = name === group?.now;
            return (
              <Box key={name}>
                <Text color={active ? theme.primary : theme.dim}>{active ? '❯ ' : '  '}</Text>
                <Text bold={active} color={active ? theme.primary : theme.text}>{name}</Text>
                <Text color={theme.dim}> {p?.type ?? ''}</Text>
                <Text color={levelColor(theme, lv)}> {formatDelay(d)}</Text>
                {isNow && <Text color={theme.good}> 当前</Text>}
                {!isNow && p && p.alive === false && <Text color={theme.bad}> 不可用</Text>}
              </Box>
            );
          })}
          {message && <Text color={theme.good}>✓ {message}</Text>}
          {testing && <Text color={theme.warn}>测速中...</Text>}
        </Panel>
      </Box>
    </Box>
  );
}
