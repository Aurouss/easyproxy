import React from 'react';
import { Box, Text } from 'ink';
import { NAV_ITEMS, type PageId } from '../nav.js';
import type { Theme } from '../theme.js';

export interface StatusBarProps {
  theme: Theme;
  connected: boolean;
  version?: string;
  meta?: boolean;
  mode?: string;
  tun?: boolean;
  port?: number;
  upRate?: number;
  downRate?: number;
}

export function StatusBar({ theme, connected, version, meta, mode, tun, port, upRate, downRate }: StatusBarProps): React.ReactElement {
  // Ink 6 无 useWindowSize；直接从 stdout 取列数（测试环境为 undefined → 默认 80）
  const width = process.stdout.columns ?? 80;
  const compact = width < 110;
  return (
    <Box borderStyle="single" borderColor={theme.border} paddingX={1} justifyContent="space-between">
      <Box>
        <Text bold color={theme.primary}>EasyProxy</Text>
        {!compact && <Text color={theme.dim}> headless</Text>}
      </Box>
      <Box>
        {connected ? (
          <Text color={theme.good}>● {version ? `v${version}${meta ? ' Meta' : ''}` : '已连接'}</Text>
        ) : (
          <Text color={theme.warn}>○ 未连接</Text>
        )}
      </Box>
      <Box>
        {tun !== undefined && <Text color={tun ? theme.good : theme.dim}>TUN{tun ? '开' : '关'} </Text>}
        {mode && <Text color={theme.accent}>{mode} </Text>}
        {port !== undefined && <Text color={theme.primary}>:{port}</Text>}
        {(upRate !== undefined || downRate !== undefined) && !compact && (
          <Text color={theme.dim}>
            {' '}
            ↑{formatRate(upRate)} ↓{formatRate(downRate)}
          </Text>
        )}
      </Box>
    </Box>
  );
}

function formatRate(n: number | undefined): string {
  if (n === undefined || n === null || Number.isNaN(n)) return '—';
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB/s`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)} KB/s`;
  return `${n} B/s`;
}

export interface SidebarProps {
  theme: Theme;
  current: PageId;
  focused?: boolean;
  footer?: string;
}

export function Sidebar({ theme, current, focused, footer }: SidebarProps): React.ReactElement {
  const main = NAV_ITEMS.filter((n) => n.group === 'main');
  const cfg = NAV_ITEMS.filter((n) => n.group === 'config');
  const row = (id: PageId, label: string, icon: string): React.ReactElement => {
    const active = id === current;
    return (
      <Box key={id}>
        <Text color={active ? theme.primary : theme.dim}>{icon} </Text>
        <Text bold={active} color={active ? theme.primary : theme.text}>
          {label}
        </Text>
      </Box>
    );
  };
  return (
    <Box flexDirection="column" borderStyle="single" borderColor={focused ? theme.primary : theme.border} paddingX={1} width={14}>
      <Text color={theme.dim}>导航{focused ? ' ●' : ''}</Text>
      <Text> </Text>
      {main.map((n) => row(n.id, n.label, n.icon))}
      <Text> </Text>
      <Text color={theme.dim}>配置</Text>
      {cfg.map((n) => row(n.id, n.label, n.icon))}
      <Box flexGrow={1} />
      {footer && <Text color={theme.dim}>{footer}</Text>}
    </Box>
  );
}

export interface FooterProps {
  theme: Theme;
  hints: string;
}

export function Footer({ theme, hints }: FooterProps): React.ReactElement {
  return (
    <Box paddingX={1}>
      <Text color={theme.dim}>{hints}</Text>
    </Box>
  );
}

export interface PanelProps {
  theme: Theme;
  title?: string;
  subtitle?: string;
  focused?: boolean;
  children?: React.ReactNode;
}

export function Panel({ theme, title, subtitle, focused, children }: PanelProps): React.ReactElement {
  return (
    <Box flexDirection="column" borderStyle="single" borderColor={focused ? theme.primary : theme.border} paddingX={1} flexGrow={1}>
      {title && (
        <Box>
          <Text bold color={focused ? theme.primary : theme.text}>
            {title}
          </Text>
          {subtitle && <Text color={theme.dim}> {subtitle}</Text>}
        </Box>
      )}
      {children}
    </Box>
  );
}

export interface BadgeProps {
  theme: Theme;
  label: string;
  tone?: 'good' | 'warn' | 'bad' | 'dim' | 'accent' | 'primary';
}

export function Badge({ theme, label, tone = 'dim' }: BadgeProps): React.ReactElement {
  const color = tone === 'good' ? theme.good : tone === 'warn' ? theme.warn : tone === 'bad' ? theme.bad : tone === 'accent' ? theme.accent : tone === 'primary' ? theme.primary : theme.dim;
  return (
    <Text color={color}>[{label}]</Text>
  );
}

export interface ToggleProps {
  theme: Theme;
  on: boolean;
  label?: string;
}

export function Toggle({ theme, on, label }: ToggleProps): React.ReactElement {
  return (
    <Text>
      {label ? `${label} ` : ''}
      <Text color={on ? theme.good : theme.dim}>{on ? '● 开' : '○ 关'}</Text>
    </Text>
  );
}
