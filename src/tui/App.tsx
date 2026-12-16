import React, { useEffect, useState } from 'react';
import { Box, Text, useApp } from 'ink';
import { AppContext } from './data.js';
import { themeByName } from './theme.js';
import { NAV_ITEMS, nextPage, type PageId } from './nav.js';
import { StatusBar, Sidebar, Footer } from './components/Shell.js';
import { useKey } from './hooks/useKey.js';
import { Dashboard } from './pages/Dashboard.js';
import { Proxies } from './pages/Proxies.js';
import { Rules } from './pages/Rules.js';
import { Logs } from './pages/Logs.js';
import { Profiles } from './pages/Profiles.js';
import { ConfigEdit } from './pages/ConfigEdit.js';
import { Kernel } from './pages/Kernel.js';
import { Settings } from './pages/Settings.js';
import type { Configs, TrafficSample } from '../core/types.js';

export interface AppProps {
  ctx: AppContext;
  /** 初始页面（默认 settings.defaultView 或 dashboard） */
  initialPage?: PageId;
  /** 外部编辑器注入（测试用） */
  openEditor?: (filePath: string) => Promise<void>;
}

const HELP_LINES = [
  '全局快捷键',
  '  ↑/↓         导航移动（侧栏聚焦时）或当前页选择',
  '  Tab         切换导航焦点',
  '  ←/→         页面内切换（策略组/覆盖层/规则筛选）',
  '  Enter       确认 / 切换 / 进入',
  '  r           刷新当前页数据',
  '  m           仪表盘切换模式',
  '  /           搜索 / 过滤',
  '  ?           显示本帮助',
  '  q / Esc     退出（Esc 在搜索时先退出搜索）',
  '',
  '页面数字键: 1 代理 · 2 规则 · 3 日志 · 4 订阅 · 5 设置',
];

export function App({ ctx, initialPage, openEditor }: AppProps): React.ReactElement {
  const { exit } = useApp();
  const theme = themeByName(ctx.settings.theme);
  const [page, setPage] = useState<PageId>(initialPage ?? (NAV_ITEMS.find((n) => n.id === ctx.settings.defaultView)?.id ?? 'dashboard'));
  const [navFocus, setNavFocus] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [version, setVersion] = useState<string | undefined>();
  const [meta, setMeta] = useState<boolean | undefined>();
  const [configs, setConfigs] = useState<Configs | null>(null);
  const [traffic, setTraffic] = useState<TrafficSample>({ up: 0, down: 0 });
  const [connected, setConnected] = useState(ctx.connected);

  useEffect(() => {
    if (!ctx.client) return;
    let alive = true;
    const refreshMeta = async (): Promise<void> => {
      try {
        const v = await ctx.client!.version();
        if (!alive) return;
        setVersion(v.version);
        setMeta(v.meta);
        setConnected(true);
      } catch {
        if (alive) setConnected(false);
      }
      try {
        const c = await ctx.client!.configs();
        if (alive) setConfigs(c);
      } catch {
        /* ignore */
      }
    };
    void refreshMeta();
    // 内核可能被外部命令（service restart / kernel update）重启为新版本，定时刷新版本号
    const timer = setInterval(() => void refreshMeta(), 5000);
    const off = ctx.onTraffic((s) => alive && setTraffic(s));
    return () => {
      alive = false;
      clearInterval(timer);
      off();
    };
  }, [ctx]);

  // 切换页面时立即刷新一次内核版本号，避免 restart 后仍显示旧版本
  useEffect(() => {
    if (!ctx.client) return;
    void ctx.client.version().then((v) => {
      setVersion(v.version);
      setMeta(v.meta);
      setConnected(true);
    }).catch(() => {});
  }, [ctx, page]);

  useKey((input, key) => {
    if (showHelp) {
      if (input === '?' || key.escape || input === 'q' || key.return) setShowHelp(false);
      return;
    }
    if (input === 'q' || (key.ctrl && input === 'c')) {
      exit();
      return;
    }
    if (input === '?') {
      setShowHelp(true);
      return;
    }
    if (key.tab) {
      setNavFocus((f) => !f);
      return;
    }
    if (navFocus) {
      if (key.upArrow) setPage((p) => nextPage(p, -1));
      else if (key.downArrow) setPage((p) => nextPage(p, 1));
      else if (key.return) setNavFocus(false);
      else if (key.escape) setNavFocus(false);
      return;
    }
    if (key.escape) {
      setNavFocus(false);
    }
  });

  const navigate = (p: PageId): void => setPage(p);

  const renderPage = (): React.ReactElement => {
    switch (page) {
      case 'dashboard':
        return <Dashboard ctx={ctx} theme={theme} focused={!navFocus} onNavigate={(p) => navigate(p)} />;
      case 'proxies':
        return <Proxies ctx={ctx} theme={theme} focused={!navFocus} />;
      case 'rules':
        return <Rules ctx={ctx} theme={theme} focused={!navFocus} />;
      case 'logs':
        return <Logs ctx={ctx} theme={theme} focused={!navFocus} />;
      case 'profiles':
        return <Profiles ctx={ctx} theme={theme} focused={!navFocus} />;
      case 'config':
        return <ConfigEdit ctx={ctx} theme={theme} focused={!navFocus} openEditor={openEditor} />;
      case 'kernel':
        return <Kernel ctx={ctx} theme={theme} focused={!navFocus} />;
      case 'settings':
        return <Settings ctx={ctx} theme={theme} focused={!navFocus} />;
      default:
        return <Dashboard ctx={ctx} theme={theme} focused={!navFocus} onNavigate={(p) => navigate(p)} />;
    }
  };

  return (
    <Box flexDirection="column">
      <StatusBar
        theme={theme}
        connected={connected}
        version={version}
        meta={meta}
        mode={configs?.mode}
        tun={configs?.tun?.enable ?? ctx.settings.tun.enable}
        port={configs?.['mixed-port'] ?? ctx.settings.mixedPort}
        upRate={traffic.up}
        downRate={traffic.down}
      />
      <Box flexGrow={1}>
        <Sidebar theme={theme} current={page} focused={navFocus} />
        <Box flexGrow={1} flexDirection="column">
          {showHelp ? (
            <Box flexDirection="column" borderStyle="single" borderColor={theme.primary} paddingX={1}>
              <Text bold color={theme.primary}>帮助</Text>
              {HELP_LINES.map((l, i) => (
                <Text key={i} color={theme.text}>
                  {l}
                </Text>
              ))}
              <Text color={theme.dim}>按任意键关闭</Text>
            </Box>
          ) : (
            renderPage()
          )}
        </Box>
      </Box>
      <Footer theme={theme} hints={'Tab 切换焦点 · ↑↓ 选择 · Enter 确认 · / 搜索 · r 刷新 · ? 帮助 · q 退出'} />
    </Box>
  );
}

export { renderStatusText };

function renderStatusText(connected: boolean, version?: string): string {
  return connected ? `已连接${version ? ` v${version}` : ''}` : '未连接';
}
