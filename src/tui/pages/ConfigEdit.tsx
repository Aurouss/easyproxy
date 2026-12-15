import React, { useEffect, useState } from 'react';
import { Box, Text } from 'ink';
import fs from 'node:fs';
import path from 'node:path';
import type { AppContext } from '../data.js';
import type { Theme } from '../theme.js';
import { Panel } from '../components/Shell.js';
import { useKey } from '../hooks/useKey.js';
import { parseYaml } from '../../core/yaml.js';
import { OVERRIDE_FILE_NAMES, type OverrideRefs } from '../../core/profiles/types.js';

export interface ConfigEditProps {
  ctx: AppContext;
  theme: Theme;
  focused: boolean;
  /** 外部编辑器（默认 $EDITOR / vi）；测试中可注入 noop */
  openEditor?: (filePath: string) => Promise<void>;
}

type LayerKey = keyof OverrideRefs;
const LAYERS: Array<{ key: LayerKey; label: string }> = [
  { key: 'merge', label: '合并 Merge' },
  { key: 'rules', label: '规则 Rules' },
  { key: 'proxies', label: '节点 Proxies' },
  { key: 'groups', label: '分组 Groups' },
];

function overrideFilePath(ctx: AppContext, key: LayerKey): string {
  return path.join(ctx.store.profilesDir, OVERRIDE_FILE_NAMES[key]);
}

function readLayerFile(ctx: AppContext, key: LayerKey): string {
  const file = overrideFilePath(ctx, key);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

/** 统计覆盖层中 prepend/append/delete 的条数（用于侧栏摘要）。 */
export function summarizeLayer(text: string): string {
  try {
    const doc = parseYaml(text, 'override');
    if (doc === null || typeof doc !== 'object') return '空';
    const d = doc as Record<string, unknown>;
    const prepend = Array.isArray(d.prepend) ? d.prepend.length : 0;
    const append = Array.isArray(d.append) ? d.append.length : 0;
    const del = Array.isArray(d.delete) ? d.delete.length : 0;
    return `prepend ${prepend} · append ${append} · delete ${del}`;
  } catch {
    return 'YAML 语法错误';
  }
}

export function ConfigEdit({ ctx, theme, focused, openEditor }: ConfigEditProps): React.ReactElement {
  const [layerIdx, setLayerIdx] = useState(0);
  const [content, setContent] = useState<string>('');
  const [valid, setValid] = useState<boolean | null>(null);
  const [validMsg, setValidMsg] = useState<string>('');
  const [message, setMessage] = useState<string | null>(null);

  const layer = LAYERS[layerIdx]!.key;

  useEffect(() => {
    setContent(readLayerFile(ctx, LAYERS[layerIdx]!.key));
    setValid(null);
    setValidMsg('');
  }, [ctx, layerIdx]);

  const validate = (text: string): boolean => {
    try {
      parseYaml(text, layer);
      setValid(true);
      setValidMsg('语法正确');
      return true;
    } catch (err) {
      setValid(false);
      setValidMsg(err instanceof Error ? err.message : String(err));
      return false;
    }
  };

  const saveAndApply = async (): Promise<void> => {
    try {
      ctx.store.writeOverride(layer, content);
      setMessage('已保存覆盖层，正在校验...');
      const res = await ctx.applyConfiguration({ dryRun: true });
      if (res.validation.ok) {
        setMessage(`✓ 已保存并校验通过：规则 +${res.stats.rules.prepend} / +${res.stats.rules.append} / -${res.stats.rules.deleted}`);
      } else {
        setMessage(`✗ 校验失败: ${res.error ?? res.validation.output}`);
      }
    } catch (err) {
      setMessage(`✗ ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  useKey(
    (input, key) => {
      if (key.leftArrow) {
        setLayerIdx((i) => Math.max(0, i - 1));
      } else if (key.rightArrow) {
        setLayerIdx((i) => Math.min(LAYERS.length - 1, i + 1));
      } else if (input === 'v') {
        validate(content);
        setMessage('已校验 YAML');
      } else if (input === 's') {
        void saveAndApply();
      } else if (input === 'a') {
        ctx.store.writeOverride(layer, content);
        setMessage('已保存（未应用）');
      } else if (input === 'e') {
        const file = overrideFilePath(ctx, layer);
        const editor = openEditor ?? defaultOpenEditor();
        setMessage('打开编辑器...');
        void editor(file).then(() => {
          setContent(readLayerFile(ctx, layer));
          setValid(null);
          setMessage('编辑器已关闭，已重新读取');
        });
      }
    },
    focused,
  );

  const lines = content.split('\n');

  return (
    <Box flexDirection="column" flexGrow={1}>
      <Box paddingX={1}>
        <Text bold color={focused ? theme.primary : theme.text}>配置编辑</Text>
        <Text color={theme.dim}> 覆盖层分层 · YAML 校验 · 热重载</Text>
      </Box>
      <Box paddingX={1}>
        {LAYERS.map((l, i) => (
          <Text key={l.key} color={i === layerIdx ? theme.primary : theme.dim}>
            {i === layerIdx ? `● ${l.label}` : ` ${l.label}`}  {' '}
          </Text>
        ))}
      </Box>
      <Box flexGrow={1} paddingX={1}>
        <Panel theme={theme} title="覆盖层" focused={focused}>
          <Text color={theme.dim}>文件: {OVERRIDE_FILE_NAMES[layer]}</Text>
          <Text color={theme.dim}>摘要: {summarizeLayer(content)}</Text>
          <Text> </Text>
          <Text color={theme.dim}>顺序: 订阅原文 → Merge → Rules → Proxies → Groups</Text>
          <Text> </Text>
          <Text color={valid === false ? theme.bad : valid === true ? theme.good : theme.dim}>
            {valid === null ? '尚未校验' : valid ? `✓ ${validMsg}` : `✗ ${validMsg}`}
          </Text>
          {message && <Text color={theme.good}>{message}</Text>}
        </Panel>
        <Panel theme={theme} title={OVERRIDE_FILE_NAMES[layer]} subtitle={`${lines.length} 行`}>
          {lines.slice(0, 18).map((line, i) => (
            <Box key={i}>
              <Text color={theme.dim}>{String(i + 1).padStart(3, ' ')} </Text>
              <Text color={theme.text}>{line}</Text>
            </Box>
          ))}
          {content.trim() === '' && <Text color={theme.dim}>（空）</Text>}
        </Panel>
      </Box>
      <Box paddingX={1}>
        <Text color={theme.dim}>←→ 切换层 · v 校验 YAML · s 保存并校验 · a 仅保存 · e 外部编辑器</Text>
      </Box>
    </Box>
  );
}

function defaultOpenEditor(): (filePath: string) => Promise<void> {
  return async (filePath: string) => {
    const { spawnSync } = await import('node:child_process');
    const editor = process.env.EDITOR || process.env.VISUAL || 'vi';
    spawnSync(editor, [filePath], { stdio: 'inherit' });
  };
}
