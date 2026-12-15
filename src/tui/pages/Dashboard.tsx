import React, { useEffect, useState } from 'react';
import { Box, Text } from 'ink';
import type { AppContext } from '../data.js';
import type { Theme } from '../theme.js';
import { delayLevel, formatDelay, levelColor } from '../theme.js';
import { Panel } from '../components/Shell.js';
import { useKey } from '../hooks/useKey.js';
import type { Connection, ProxyInfo, Rule, TrafficSample } from '../../core/types.js';
import { formatBytes, formatExpire } from '../../core/profiles/subscription.js';

export interface DashboardProps {
  ctx: AppContext;
  theme: Theme;
  focused: boolean;
  onNavigate?: (page: 'proxies' | 'rules' | 'logs' | 'profiles' | 'settings') => void;
}

interface DashData {
  proxies: Record<string, ProxyInfo> | null;
  rules: Rule[] | null;
  connections: Connection[] | null;
  mode?: string;
  port?: number;
  tun?: boolean;
}

const MODES: Array<'rule' | 'global' | 'direct'> = ['rule', 'global', 'direct'];

export function Dashboard({ ctx, theme, focused, onNavigate }: DashboardProps): React.ReactElement {
  const [data, setData] = useState<DashData>({ proxies: null, rules: null, connections: null });
  const [traffic, setTraffic] = useState<TrafficSample>({ up: 0, down: 0 });
  const [modeIdx, setModeIdx] = useState(0);
  const [service, setService] = useState<string>('—');
  const [kernel, setKernel] = useState<string>('—');
  const [message, setMessage] = useState<string | null>(null);

  const refresh = (): void => {
    void ctx.loadDashboard().then(async (r) => {
      setData({
        proxies: r.proxies,
        rules: r.rules,
        connections: r.connections ?? null,
        mode: r.configs?.mode,
        port: r.configs?.['mixed-port'],
        tun: r.configs?.tun?.enable,
      });
      const m = r.configs?.mode;
      if (m) setModeIdx(MODES.indexOf(m));
    });
    void ctx.serviceStatus().then((s) => {
      if (s) setService(s.activeState);
    });
    void ctx.kernelInfo().then((k) => {
      if (k) setKernel(`v${k.version}${k.meta ? ' Meta' : ''}`);
    });
  };

  useEffect(() => {
    refresh();
    const off = ctx.onTraffic((s) => setTraffic(s));
    return () => off();
  }, [ctx]);

  useKey(
    (input) => {
      if (input === 'r') {
        refresh();
        setMessage('已刷新');
      } else if (input === 'm') {
        const next = MODES[(modeIdx + 1) % MODES.length]!;
        setModeIdx(MODES.indexOf(next));
        void ctx.setMode(next).then(() => setMessage(`模式切换为 ${next}`));
      } else if (input === '1') onNavigate?.('proxies');
      else if (input === '2') onNavigate?.('rules');
      else if (input === '3') onNavigate?.('logs');
      else if (input === '4') onNavigate?.('profiles');
      else if (input === '5') onNavigate?.('settings');
    },
    focused,
  );

  const proxyList = data.proxies ? Object.values(data.proxies) : [];
  const groups = proxyList.filter((p) => Array.isArray(p.all) && p.all!.length > 0 && p.type !== 'Direct' && p.type !== 'Reject');
  const currentGroup = (data.mode === 'global' ? proxyList.find((p) => p.name.toUpperCase() === 'GLOBAL') : null) ?? groups[0];
  const nowNode = currentGroup?.now;
  const nowDelay = nowNode ? delayOf(proxyList.find((p) => p.name === nowNode)) : undefined;
  const ruleCount = data.rules?.length ?? 0;
  const conns = data.connections ?? [];
  const topRules = data.rules?.slice(0, 5) ?? [];
  const profiles = ctx.store.load().items;
  const curProfile = ctx.store.current();

  const modeNow = MODES[modeIdx] ?? 'rule';

  return (
    <Box flexDirection="column" flexGrow={1}>
      <Box justifyContent="space-between" paddingX={1}>
        <Box>
          <Text bold color={focused ? theme.primary : theme.text}>仪表盘</Text>
          <Text color={theme.dim}> 一眼看清当前代理状态</Text>
        </Box>
        <Box>
          {MODES.map((m, i) => (
            <Text key={m} color={m === modeNow ? theme.accent : theme.dim}>
              {m === modeNow ? `●${m}` : m} {i < 2 ? ' ' : ''}
            </Text>
          ))}
        </Box>
      </Box>

      <Box paddingX={1}>
        <Box borderStyle="single" borderColor={theme.border} paddingX={1} flexGrow={1}>
          <Text color={theme.dim}>服务状态 </Text>
          <Text color={service === 'active' ? theme.good : theme.warn}>{service}</Text>
        </Box>
        <Box borderStyle="single" borderColor={theme.border} paddingX={1} flexGrow={1}>
          <Text color={theme.dim}>当前节点 </Text>
          <Text bold color={theme.primary}>{nowNode ?? '—'}</Text>
          {nowDelay !== undefined && (
            <Text color={levelColor(theme, delayLevel(nowDelay))}>
              {' '}
              {formatDelay(nowDelay)}
            </Text>
          )}
        </Box>
        <Box borderStyle="single" borderColor={theme.border} paddingX={1} flexGrow={1}>
          <Text color={theme.dim}>流量 </Text>
          <Text color={theme.primary}>↓ {formatBytes(traffic.down)}</Text>
          <Text color={theme.accent}> ↑ {formatBytes(traffic.up)}</Text>
        </Box>
        <Box borderStyle="single" borderColor={theme.border} paddingX={1} flexGrow={1}>
          <Text color={theme.dim}>内核 </Text>
          <Text color={theme.good}>{kernel}</Text>
        </Box>
      </Box>

      <Box paddingX={1} flexGrow={1} flexDirection="column">
        <Box flexGrow={1}>
          <Panel theme={theme} title="当前代理" subtitle={currentGroup ? `${currentGroup.name} · ${currentGroup.all?.length ?? 0} 个节点` : '未连接'} focused={focused}>
            {groups.length === 0 && <Text color={theme.dim}>未连接内核或没有策略组</Text>}
            {groups.slice(0, 4).map((g) => {
              const isNow = g.name === currentGroup?.name;
              const nodeName = g.now ?? '';
              const node = data.proxies?.[nodeName];
              const d = delayOf(node);
              const lv = delayLevel(d);
              return (
                <Box key={g.name} justifyContent="space-between">
                  <Box>
                    <Text color={isNow ? theme.primary : theme.dim}>{isNow ? '● ' : '  '}</Text>
                    <Text bold={isNow}>{g.name}</Text>
                    <Text color={theme.dim}> → {nodeName}</Text>
                  </Box>
                  {nodeName && (
                    <Text color={lv === 'good' ? theme.good : lv === 'warn' ? theme.warn : lv === 'bad' ? theme.bad : theme.dim}>
                      {node ? formatDelay(d) : ''}
                    </Text>
                  )}
                </Box>
              );
            })}
          </Panel>
          <Panel theme={theme} title="最近命中规则" subtitle={`共 ${ruleCount} 条`}>
            {topRules.map((r, i) => (
              <Box key={i} justifyContent="space-between">
                <Text color={theme.accent}>{r.type}</Text>
                <Text color={theme.text}> {String(r.payload).slice(0, 32)}</Text>
                <Text color={theme.dim}> → {String(r.proxy)}</Text>
              </Box>
            ))}
            {topRules.length === 0 && <Text color={theme.dim}>暂无规则</Text>}
          </Panel>
        </Box>

        <Box flexGrow={1}>
          <Panel theme={theme} title="订阅" subtitle={curProfile ? curProfile.name : '未选择'}>
            {curProfile ? (
              <>
                <Text color={theme.dim}>{curProfile.name}</Text>
                <Text>
                  {' '}
                  {curProfile.extra?.total
                    ? `${formatBytes((curProfile.extra.download ?? 0) + (curProfile.extra.upload ?? 0))} / ${formatBytes(curProfile.extra.total)}`
                    : '流量 —'}
                  {' · '}
                  {formatExpire(curProfile.extra?.expire)}
                </Text>
              </>
            ) : (
              <Text color={theme.dim}>暂无订阅，去「订阅」页导入</Text>
            )}
            <Text color={theme.dim}> 共 {profiles.length} 个配置 · 连接 {conns.length}</Text>
          </Panel>
          <Panel theme={theme} title="快捷操作">
            <Text color={theme.dim}>r 刷新 · m 切换模式 · 1 代理 · 2 规则 · 3 日志 · 4 订阅 · 5 设置</Text>
            {message && <Text color={theme.good}>✓ {message}</Text>}
          </Panel>
        </Box>
      </Box>
    </Box>
  );
}

function delayOf(p: ProxyInfo | undefined): number | undefined {
  if (!p) return undefined;
  const hist = p.history?.[p.history.length - 1];
  if (hist && typeof hist.delay === 'number') return hist.delay;
  const d = (p as { delay?: number }).delay;
  return typeof d === 'number' ? d : undefined;
}
