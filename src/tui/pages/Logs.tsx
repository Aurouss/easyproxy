import React, { useEffect, useRef, useState } from 'react';
import { Box, Text } from 'ink';
import fs from 'node:fs';
import path from 'node:path';
import type { AppContext } from '../data.js';
import type { Theme } from '../theme.js';
import { Panel } from '../components/Shell.js';
import { useKey, editTextAction } from '../hooks/useKey.js';
import type { LogLine } from '../../core/types.js';
import { logsDir } from '../../core/paths.js';

export interface LogsProps {
  ctx: AppContext;
  theme: Theme;
  focused: boolean;
}

export type LogLevel = 'all' | 'info' | 'warning' | 'error' | 'debug';

export function filterLogs(
  lines: LogLine[],
  opts: { level?: LogLevel; keyword?: string },
): LogLine[] {
  const level = opts.level ?? 'all';
  const kw = (opts.keyword ?? '').trim().toLowerCase();
  return lines.filter((l) => {
    if (level !== 'all' && l.type !== level) return false;
    if (kw && !l.payload.toLowerCase().includes(kw)) return false;
    return true;
  });
}

const LEVELS: LogLevel[] = ['all', 'info', 'warning', 'error', 'debug'];
const MAX_BUFFER = 500;

export function Logs({ ctx, theme, focused }: LogsProps): React.ReactElement {
  const [lines, setLines] = useState<LogLine[]>([]);
  const [levelIdx, setLevelIdx] = useState(0);
  const [keyword, setKeyword] = useState('');
  const [typing, setTyping] = useState(false);
  const [paused, setPaused] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [logError, setLogError] = useState<string | null>(null);
  const bufferRef = useRef<LogLine[]>([]);
  const pausedRef = useRef(false);
  pausedRef.current = paused;

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let off: (() => void) | null = null;
    let attempt = 0;

    const connect = (): void => {
      off = ctx.onLogs(
        (line) => {
          attempt = 0;
          setLogError(null);
          bufferRef.current = [...bufferRef.current, line].slice(-MAX_BUFFER);
          if (!pausedRef.current) setLines(bufferRef.current);
        },
        (err) => setLogError(err.message),
        () => {
          if (!alive) return;
          const delay = Math.min(10000, 1000 * 2 ** attempt);
          attempt += 1;
          timer = setTimeout(() => {
            if (alive) connect();
          }, delay);
        },
      );
    };
    connect();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      off?.();
    };
  }, [ctx]);

  const level = LEVELS[levelIdx] ?? 'all';
  const filtered = filterLogs(lines, { level, keyword });

  useKey(
    (input, key) => {
      if (typing) {
        if (key.escape || key.return) {
          setTyping(false);
          return;
        }
        const action = editTextAction(input, key);
        if (action?.kind === 'backspace') setKeyword((k) => k.slice(0, -action.count));
        else if (action?.kind === 'append') setKeyword((k) => k + action.text);
        return;
      }
      if (input === '/') {
        setTyping(true);
        setKeyword('');
      } else if (input === 'w') {
        setLevelIdx((i) => LEVELS.indexOf('warning'));
      } else if (input === 'e') {
        setLevelIdx((i) => LEVELS.indexOf('error'));
      } else if (input === 'a') {
        setLevelIdx(0);
      } else if (input === 'l') {
        setLevelIdx((i) => (i + 1) % LEVELS.length);
      } else if (input === 'p') {
        setPaused((p) => {
          const next = !p;
          if (!next) setLines(bufferRef.current);
          return next;
        });
      } else if (input === 's') {
        try {
          const dir = logsDir();
          fs.mkdirSync(dir, { recursive: true });
          const file = path.join(dir, `logs-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`);
          fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n'), 'utf8');
          setMessage(`已保存 ${lines.length} 行到 ${file}`);
        } catch (err) {
          setMessage(err instanceof Error ? err.message : String(err));
        }
      } else if (input === 'g') {
        setLines(bufferRef.current);
        setMessage('已回到最新');
      }
    },
    focused,
  );

  const colorOf = (t: LogLine['type']): string =>
    t === 'error' ? theme.bad : t === 'warning' ? theme.warn : t === 'debug' ? theme.dim : theme.primary;

  return (
    <Box flexDirection="column" flexGrow={1}>
      <Box paddingX={1}>
        <Text bold color={focused ? theme.primary : theme.text}>日志</Text>
        <Text color={theme.dim}> 实时流 · 级别与关键字过滤</Text>
      </Box>
      <Panel theme={theme} title="日志流" subtitle={`${filtered.length} 行`} focused={focused}>
        <Box>
          <Text color={theme.accent}>{typing ? '过滤: ' : '过滤关键字 '}</Text>
          {keyword && <Text>{keyword}</Text>}
          {typing && <Text color={theme.dim}>_</Text>}
          <Text color={theme.dim}>  </Text>
          {LEVELS.map((lv) => (
            <Text key={lv} color={lv === level ? theme.primary : theme.dim}>
              {lv === level ? `●${lv}` : lv}{' '}
            </Text>
          ))}
        </Box>
        {filtered.slice(-14).map((l, i) => (
          <Box key={i}>
            <Text color={colorOf(l.type)}>{String(l.type).toUpperCase().padEnd(8, ' ')}</Text>
            <Text color={theme.text}> {String(l.payload).slice(0, 90)}</Text>
          </Box>
        ))}
        {filtered.length === 0 &&
          (logError ? (
            <Text color={theme.bad}>日志流连接失败：{logError}</Text>
          ) : !ctx.connected ? (
            <Text color={theme.dim}>未连接内核，无日志</Text>
          ) : lines.length > 0 ? (
            <Text color={theme.dim}>无匹配日志（当前过滤：{level}{keyword ? ` · 关键字「${keyword}」` : ''}）</Text>
          ) : (
            <Text color={theme.dim}>等待日志...</Text>
          ))}
        <Box justifyContent="space-between">
          <Text color={paused ? theme.warn : theme.good}>{paused ? '⏸ 已暂停' : '● 实时流'}</Text>
          <Text color={theme.dim}>/ 过滤 · w 仅警告 · e 仅错误 · a 全部 · l 级别 · p 暂停 · s 保存 · g 最新</Text>
        </Box>
        {message && <Text color={theme.good}>✓ {message}</Text>}
      </Panel>
    </Box>
  );
}
