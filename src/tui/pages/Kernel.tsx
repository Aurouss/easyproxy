import React, { useEffect, useState } from 'react';
import { Box, Text } from 'ink';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { AppContext } from '../data.js';
import type { Theme } from '../theme.js';
import { Panel } from '../components/Shell.js';
import { useKey } from '../hooks/useKey.js';
import { KernelManager, managedKernelPath, type KernelInfo } from '../../core/kernel.js';
import { cacheDir } from '../../core/paths.js';
import { ServiceManager } from '../../core/service.js';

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

type InstallPhase =
  | { kind: 'idle' }
  | { kind: 'starting' }
  | { kind: 'downloading' }
  | { kind: 'verifying' }
  | { kind: 'installing' }
  | { kind: 'done'; version: string; backupVersion?: string }
  | { kind: 'error'; message: string };

export function Kernel({ ctx, theme, focused }: KernelProps): React.ReactElement {
  const [info, setInfo] = useState<KernelInfo | null>(null);
  const [update, setUpdate] = useState<UpdateState>({ kind: 'idle' });
  const [autoupdate, setAutoUpdate] = useState<boolean>(ctx.settings.kernelAutoUpdate);
  const [log, setLog] = useState<string[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState<InstallPhase>({ kind: 'idle' });
  const [restart, setRestart] = useState<{ kind: 'idle' } | { kind: 'restarting' } | { kind: 'done' } | { kind: 'error'; message: string }>({ kind: 'idle' });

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
    setPhase({ kind: 'starting' });
    try {
      const r = await ctx.checkKernelUpdate();
      if ('error' in r) throw new Error(r.error);
      if (!r.hasUpdate) {
        setPhase({ kind: 'idle' });
        setMessage(`已是最新: v${r.latest}`);
        return;
      }
      addLog(`下载 ${r.url}`);
      const tmpDir = ctx.dataRoot ? path.join(ctx.dataRoot, 'cache') : cacheDir();
      mkdirSync(tmpDir, { recursive: true });
      const gz = path.join(tmpDir, 'kernel-download.gz');
      const bin = path.join(tmpDir, 'kernel-download');
      setPhase({ kind: 'downloading' });
      await ctx.kernel.download(r.url, gz);
      if (r.sha256) {
        setPhase({ kind: 'verifying' });
        const ok = await ctx.kernel.verify(gz, r.sha256);
        if (!ok) throw new Error('SHA256 校验失败');
        addLog('✓ SHA256 校验通过');
      }
      await KernelManager.gunzipFile(gz, bin);
      setPhase({ kind: 'installing' });
      const installed = await ctx.kernel.install(bin);
      addLog(`✓ 已安装 v${installed.version}（旧版 ${installed.backupVersion ? `v${installed.backupVersion} ` : ''}已备份 .bak）`);
      setPhase({ kind: 'done', version: installed.version, backupVersion: installed.backupVersion });
      setUpdate({ kind: 'available', latest: installed.version, current: installed.version, url: r.url, sha256: r.sha256, hasUpdate: false });
      setMessage(`✓ 安装完成 v${installed.version}（替换磁盘二进制，需重启服务后生效）`);
      rmSync(gz, { force: true });
      rmSync(bin, { force: true });
      refresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setPhase({ kind: 'error', message: msg });
      setMessage(`✗ ${msg}`);
      addLog(`更新失败: ${msg}`);
    } finally {
      setBusy(false);
    }
  };

  const restartService = async (): Promise<void> => {
    if (restart.kind === 'restarting') return;
    setRestart({ kind: 'restarting' });
    try {
      // 若服务单元仍指向非自维护内核（如系统复用的 /usr/bin/verge-mihomo），先把 ExecStart 切到自维护内核
      const managed = managedKernelPath(ctx.dataRoot);
      const st = await ctx.service.status().catch(() => null);
      if (st && st.activeState !== 'unknown' && st.execStart && st.execStart !== managed && info?.managed) {
        const oldArgs = (st.execArgv ?? st.execStart.trim().split(/\s+/)).slice(1);
        try {
          await ctx.service.setExecBinary(managed, oldArgs);
        } catch {
          // 非 root：改用 sudo 重试
          await new ServiceManager({ sudo: true, serviceName: ctx.service.name }).setExecBinary(managed, oldArgs);
        }
        addLog(`✓ 已把服务 ExecStart 指向 ${managed}`);
      }
      try {
        await ctx.service.restart();
      } catch {
        await new ServiceManager({ sudo: true, serviceName: ctx.service.name }).restart();
      }
      setRestart({ kind: 'done' });
      setMessage('✓ 已重启 mihomo 服务，重启后将用新内核运行');
      addLog('✓ 已重启 mihomo 服务');
      refresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setRestart({ kind: 'error', message: msg });
      setMessage(`✗ 重启失败: ${msg}`);
      addLog(`重启服务失败: ${msg}`);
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
      else if (input === 's') void restartService();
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
                <Text color={theme.dim}> {info.meta ? 'Meta' : ''} {info.managed ? '· 自维护' : info.bundled ? '· 内置' : '· 系统复用'}</Text>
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
            {phase.kind === 'starting' && <Text color={theme.warn}>检查更新中...</Text>}
            {phase.kind === 'downloading' && <Text color={theme.warn}>下载中...</Text>}
            {phase.kind === 'verifying' && <Text color={theme.warn}>校验 SHA256...</Text>}
            {phase.kind === 'installing' && <Text color={theme.warn}>安装中...</Text>}
            {phase.kind === 'done' && (
              <>
                <Text color={theme.good}>✓ 安装完成 v{phase.version}{phase.backupVersion ? `（旧版 v${phase.backupVersion} 备份 .bak）` : ''}</Text>
                <Text color={theme.warn}>磁盘二进制已替换；运行中的 mihomo 仍是旧版，需重启服务后生效（按 s 重启）</Text>
              </>
            )}
            {phase.kind === 'error' && <Text color={theme.bad}>✗ 安装失败: {phase.message}</Text>}
            {restart.kind === 'restarting' && <Text color={theme.warn}>正在重启 mihomo 服务...</Text>}
            {restart.kind === 'done' && <Text color={theme.good}>✓ 已重启 mihomo 服务，新内核已生效</Text>}
            {restart.kind === 'error' && <Text color={theme.bad}>✗ 重启失败: {restart.message}</Text>}
            {busy && phase.kind !== 'done' && <Text color={theme.warn}>下载/安装中...</Text>}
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
            <Text>s 重启 mihomo 服务（使新内核生效）</Text>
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
