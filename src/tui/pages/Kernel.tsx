import React, { useEffect, useState } from 'react';
import { Box, Text } from 'ink';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { AppContext } from '../data.js';
import type { Theme } from '../theme.js';
import { Panel } from '../components/Shell.js';
import { useKey } from '../hooks/useKey.js';
import { KernelManager, type KernelInfo } from '../../core/kernel.js';
import { cacheDir } from '../../core/paths.js';

export interface KernelProps {
  ctx: AppContext;
  theme: Theme;
  focused: boolean;
}

type UpdateState =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'available'; latest: string; current: string | null; url: string; sha256?: string; hasUpdate: boolean }
  | { kind: 'error'; message: string };

export function Kernel({ ctx, theme, focused }: KernelProps): React.ReactElement {
  const [info, setInfo] = useState<KernelInfo | null>(null);
  const [update, setUpdate] = useState<UpdateState>({ kind: 'idle' });
  const [autoupdate, setAutoUpdate] = useState<boolean>(ctx.settings.kernelAutoUpdate);
  const [log, setLog] = useState<string[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = (): void => {
    void ctx.kernelInfo().then(setInfo);
  };

  useEffect(refresh, [ctx]);

  const addLog = (line: string): void => setLog((l) => [...l.slice(-8), line]);

  const check = async (): Promise<void> => {
    setUpdate({ kind: 'checking' });
    const r = await ctx.checkKernelUpdate();
    if ('error' in r) {
      setUpdate({ kind: 'error', message: r.error });
      addLog(`检查更新失败: ${r.error}`);
    } else {
      setUpdate({ kind: 'available', latest: r.latest, current: r.current, url: r.url, sha256: r.sha256, hasUpdate: r.hasUpdate });
      addLog(`检查更新: 当前 ${r.current ?? '未安装'}, 远端 v${r.latest}`);
    }
  };

  const install = async (): Promise<void> => {
    if (busy) return;
    if (update.kind !== 'available' && !info) {
      setMessage('请先检查更新');
      return;
    }
    setBusy(true);
    try {
      const r = await ctx.checkKernelUpdate();
      if ('error' in r) throw new Error(r.error);
      if (!r.hasUpdate) {
        setMessage(`已是最新: v${r.latest}`);
        return;
      }
      addLog(`下载 ${r.url}`);
      const tmpDir = ctx.dataRoot ? path.join(ctx.dataRoot, 'cache') : cacheDir();
      mkdirSync(tmpDir, { recursive: true });
      const gz = path.join(tmpDir, 'kernel-download.gz');
      const bin = path.join(tmpDir, 'kernel-download');
      await ctx.kernel.download(r.url, gz);
      if (r.sha256) {
        const ok = await ctx.kernel.verify(gz, r.sha256);
        if (!ok) throw new Error('SHA256 校验失败');
        addLog('✓ SHA256 校验通过');
      }
      await KernelManager.gunzipFile(gz, bin);
      await ctx.kernel.install(bin);
      addLog(`✓ 已安装 v${r.latest}`);
      setMessage(`已更新到 v${r.latest}`);
      rmSync(gz, { force: true });
      rmSync(bin, { force: true });
      refresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setMessage(`✗ ${msg}`);
      addLog(`更新失败: ${msg}`);
    } finally {
      setBusy(false);
    }
  };

  const rollback = async (): Promise<void> => {
    if (!ctx.kernel.hasBackup()) {
      setMessage('没有可回滚的备份（.bak 不存在）');
      return;
    }
    try {
      const r = await ctx.kernel.rollback();
      setMessage(`已回滚到 v${r.version}`);
      addLog(`✓ 已回滚到 v${r.version}`);
      refresh();
    } catch (err) {
      setMessage(`✗ ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const toggleAutoUpdate = (): void => {
    const next = !autoupdate;
    setAutoUpdate(next);
    ctx.settings.kernelAutoUpdate = next;
    ctx.saveSettings();
    setMessage(`自动更新: ${next ? '开' : '关'}（24h 调度需配合 cron/timer）`);
  };

  useKey(
    (input) => {
      if (input === 'c') void check();
      else if (input === 'u') void install();
      else if (input === 'r') void rollback();
      else if (input === 'a') toggleAutoUpdate();
      else if (input === 'f') {
        refresh();
        setMessage('已刷新');
      }
    },
    focused,
  );

  return (
    <Box flexDirection="column" flexGrow={1}>
      <Box paddingX={1}>
        <Text bold color={focused ? theme.primary : theme.text}>内核</Text>
        <Text color={theme.dim}> mihomo 二进制来源 · 版本管理 · 更新与回滚</Text>
      </Box>
      <Box flexGrow={1} paddingX={1}>
        <Box flexDirection="column" flexGrow={2}>
          <Panel theme={theme} title="当前内核" subtitle="本机运行中的 mihomo" focused={focused}>
            {info ? (
              <>
                <Text bold color={theme.primary}>v{info.version}</Text>
                <Text color={theme.dim}> {info.meta ? 'Meta' : ''} {info.managed ? '· 自维护' : '· 系统复用'}</Text>
                <Text color={theme.dim}>路径: {info.path}</Text>
                {info.size && <Text color={theme.dim}>大小: {(info.size / 1024 / 1024).toFixed(1)} MB</Text>}
                {info.sha256 && <Text color={theme.dim}>sha: {info.sha256.slice(0, 24)}…</Text>}
                {info.backupVersion && <Text color={theme.warn}>备份: v{info.backupVersion} (.bak)</Text>}
              </>
            ) : (
              <Text color={theme.warn}>未找到 mihomo 内核二进制</Text>
            )}
          </Panel>
          <Panel theme={theme} title="检查更新" subtitle="GitHub Releases">
            {update.kind === 'idle' && <Text color={theme.dim}>按 c 检查最新版本</Text>}
            {update.kind === 'checking' && <Text color={theme.warn}>检查中...</Text>}
            {update.kind === 'error' && <Text color={theme.bad}>检查失败: {update.message}</Text>}
            {update.kind === 'available' && (
              <>
                <Text color={theme.dim}>当前: {update.current ?? '未安装'} · 最新: v{update.latest}</Text>
                <Text color={update.hasUpdate ? theme.good : theme.dim}>{update.hasUpdate ? '↑ 有更新' : '● 已是最新'}</Text>
                {update.sha256 && <Text color={theme.dim}>sha256: {update.sha256.slice(0, 24)}…</Text>}
              </>
            )}
            {busy && <Text color={theme.warn}>下载/安装中...</Text>}
          </Panel>
        </Box>
        <Box flexDirection="column" flexGrow={1}>
          <Panel theme={theme} title="自动更新">
            <Text color={autoupdate ? theme.good : theme.dim}>{autoupdate ? '● 开' : '○ 关'}</Text>
            <Text color={theme.dim}> 发现新版本自动下载并替换</Text>
            <Text color={theme.dim}>替换前会校验 SHA256 并保留 .bak</Text>
          </Panel>
          <Panel theme={theme} title="维护操作">
            <Text>c 检查更新</Text>
            <Text>u 下载并安装最新版</Text>
            <Text>r 回滚到上一版 (.bak)</Text>
            <Text>a 切换自动更新</Text>
            <Text>f 刷新内核信息</Text>
          </Panel>
          <Panel theme={theme} title="更新日志">
            {log.length === 0 && <Text color={theme.dim}>（暂无）</Text>}
            {log.map((l, i) => (
              <Text key={i} color={theme.dim}>{l}</Text>
            ))}
            {message && <Text color={theme.good}>{message}</Text>}
          </Panel>
        </Box>
      </Box>
    </Box>
  );
}
