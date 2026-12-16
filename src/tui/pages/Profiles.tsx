import React, { useEffect, useState } from 'react';
import { Box, Text, type Key } from 'ink';
import fs from 'node:fs';
import path from 'node:path';
import type { AppContext } from '../data.js';
import type { Theme } from '../theme.js';
import type { ProfileItem } from '../../core/profiles/types.js';
import { formatBytes, formatExpire } from '../../core/profiles/subscription.js';
import { useKey, editTextAction } from '../hooks/useKey.js';
import { windowRows } from '../window.js';

export interface ProfilesProps {
  ctx: AppContext;
  theme: Theme;
  focused: boolean;
  /** 返回键的回调（TSX 中由外界处理） */
}

type AddStage = { kind: 'idle' } | { kind: 'source' } | { kind: 'name' };

/** 从 URL 或文件路径推导默认名称。 */
function deriveName(source: string): string {
  if (/^https?:\/\//i.test(source)) {
    try {
      return new URL(source).hostname;
    } catch {
      return 'remote';
    }
  }
  return path.basename(source).replace(/\.[^.]+$/, '');
}

export function ProfilesView({ ctx, theme, focused }: ProfilesProps): React.ReactElement {
  const [items, setItems] = useState<ProfileItem[]>(() => ctx.store.list());
  const [cur, setCur] = useState<string | undefined>(() => ctx.store.load().current);
  const [idx, setIdx] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<AddStage>({ kind: 'idle' });
  const [buffer, setBuffer] = useState('');
  const [source, setSource] = useState('');

  const reload = (): void => {
    const m = ctx.store.load();
    setItems(m.items);
    setCur(m.current);
  };

  useEffect(reload, [ctx]);

  const beginAdd = (): void => {
    setStage({ kind: 'source' });
    setSource('');
    setBuffer('');
    setMessage('输入订阅 URL 或本地 YAML 路径（Esc 取消）');
  };

  const commitSource = (): void => {
    const s = buffer.trim();
    if (!s) {
      setStage({ kind: 'idle' });
      setMessage(null);
      return;
    }
    setSource(s);
    setBuffer('');
    setStage({ kind: 'name' });
    setMessage(`来源: ${s} — 输入名称（回车用默认「${deriveName(s)}」，Esc 取消）`);
  };

  const commitName = async (): Promise<void> => {
    const name = buffer.trim() || deriveName(source);
    setStage({ kind: 'idle' });
    setBuffer('');
    setBusy(true);
    setMessage(`正在导入 ${name}...`);
    try {
      let res: { ok: boolean; item?: ProfileItem; error?: string };
      if (/^https?:\/\//i.test(source)) {
        res = await ctx.importRemote(name, source);
      } else {
        if (!fs.existsSync(source)) {
          res = { ok: false, error: `文件不存在: ${source}` };
        } else {
          res = await ctx.importManual(name, fs.readFileSync(source, 'utf8'));
        }
      }
      reload();
      if (res.ok) {
        setMessage(`✓ 已导入并设为当前: ${name}`);
      } else {
        setMessage(`✗ 导入失败: ${res.error}`);
      }
    } catch (err) {
      setMessage(`✗ ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  // 订阅页：上下选择，Enter 设为当前，u 刷新，d 删除，a 添加
  useKey(
    (input: string, key: Key) => {
      // 添加流程中的输入处理优先
      if (stage.kind !== 'idle') {
        if (key.escape) {
          setStage({ kind: 'idle' });
          setBuffer('');
          setMessage(null);
          return;
        }
        if (key.return) {
          if (stage.kind === 'source') commitSource();
          else void commitName();
          return;
        }
        const action = editTextAction(input, key);
        if (action?.kind === 'backspace') setBuffer((t) => t.slice(0, -action.count));
        else if (action?.kind === 'append') setBuffer((t) => t + action.text);
        return;
      }

      if (busy) return;
      const curItems = ctx.store.list();
      if (key.upArrow) setIdx((i) => Math.max(0, i - 1));
      else if (key.downArrow) setIdx((i) => Math.min(curItems.length - 1, i + 1));
      else if (key.return) {
        const item = curItems[Math.min(idx, curItems.length - 1)];
        if (item) {
          try {
            ctx.store.setCurrent(item.uid);
            reload();
            setMessage(`已设为当前: ${item.name}`);
          } catch (err) {
            setMessage(err instanceof Error ? err.message : String(err));
          }
        }
      } else if (input === 'a') {
        beginAdd();
      } else if (input === 'u') {
        const item = curItems[Math.min(idx, curItems.length - 1)];
        if (item) {
          setMessage('刷新中...');
          void ctx.refreshProfile(item).then((r) => {
            reload();
            setMessage(r.ok ? `已刷新 ${item.name}` : `刷新失败: ${r.error}`);
          });
        }
      } else if (input === 'd') {
        const item = curItems[Math.min(idx, curItems.length - 1)];
        if (item) {
          ctx.store.remove(item.uid);
          reload();
          setMessage(`已删除 ${item.name}`);
        }
      }
    },
    focused,
  );

  const adding = stage.kind !== 'idle';

  return (
    <Box flexDirection="column" flexGrow={1}>
      <Box paddingX={1}>
        <Text bold color={focused ? theme.primary : theme.text}>订阅</Text>
        <Text color={theme.dim}> 远程订阅 URL 导入 + 手动配置</Text>
      </Box>
      <Box paddingX={1} flexGrow={1}>
        <Box flexDirection="column" borderStyle="single" borderColor={theme.border} paddingX={1} width={56}>
          <Text bold>已导入配置</Text>
          <Text color={theme.dim}>{items.length} 个</Text>
          {items.length === 0 && <Text color={theme.dim}>暂无配置</Text>}
          {windowRows(items, Math.min(idx, Math.max(0, items.length - 1)), 8).map(({ item: it, active }) => {
            const isCur = it.uid === cur;
            return (
              <Box key={it.uid} flexDirection="column" marginTop={1}>
                <Box>
                  <Text color={active ? theme.primary : theme.dim}>{active ? '❯ ' : '  '}</Text>
                  <Text bold={active}>{it.name}</Text>
                  <Text color={theme.accent}> {it.type}</Text>
                  {isCur && <Text color={theme.good}> 当前</Text>}
                </Box>
                {it.type === 'remote' && (
                  <Text color={theme.dim}>
                    {'     '}
                    {it.extra?.total
                      ? `${formatBytes(it.extra.download ?? 0)} / ${formatBytes(it.extra.total)}`
                      : '流量 —'}
                    {' · '}
                    {formatExpire(it.extra?.expire)}
                    {it.option?.updateInterval ? ` · 自动更新 ${it.option.updateInterval}m` : ''}
                  </Text>
                )}
              </Box>
            );
          })}
        </Box>
        <Box flexDirection="column" borderStyle="single" borderColor={theme.border} paddingX={1} flexGrow={1}>
          <Text bold>导入订阅 / 新建配置</Text>
          {stage.kind === 'source' && (
            <>
              <Text color={theme.dim}>订阅 URL 或本地 YAML 路径:</Text>
              <Text color={theme.accent}>{buffer}_</Text>
            </>
          )}
          {stage.kind === 'name' && (
            <>
              <Text color={theme.dim}>来源: {source}</Text>
              <Text color={theme.dim}>名称（回车用默认「{deriveName(source)}」）:</Text>
              <Text color={theme.accent}>{buffer}_</Text>
            </>
          )}
          {stage.kind === 'idle' && (
            <>
              <Text color={theme.dim}>按 a 添加订阅或本地配置</Text>
              <Text color={theme.text}>  订阅 URL 会立即拉取并设为当前</Text>
              <Text color={theme.text}>  本地路径读取 YAML 后导入</Text>
              <Text> </Text>
            </>
          )}
          <Text color={theme.dim}>快捷键: ↑↓ 选择 · Enter 设为当前 · u 刷新 · d 删除 · a 添加</Text>
          {busy && <Text color={theme.warn}>处理中...</Text>}
          {message && <Text color={theme.good}>{message}</Text>}
        </Box>
      </Box>
    </Box>
  );
}

export const Profiles = ProfilesView;
