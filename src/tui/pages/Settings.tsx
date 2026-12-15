import React, { useState } from 'react';
import { Box, Text } from 'ink';
import type { AppContext } from '../data.js';
import type { Theme } from '../theme.js';
import { Panel } from '../components/Shell.js';
import { useKey, editTextAction } from '../hooks/useKey.js';
import type { EasyProxySettings } from '../../core/apply.js';
import { detectPortConflicts, type ServiceStatus } from '../../core/service.js';

export interface SettingsProps {
  ctx: AppContext;
  theme: Theme;
  focused: boolean;
}

type RowId =
  | 'mixedPort'
  | 'allowLan'
  | 'unifiedDelay'
  | 'tunEnable'
  | 'tunStack'
  | 'tunAutoRoute'
  | 'tunDnsHijack'
  | 'autostart'
  | 'controllerPort'
  | 'secret'
  | 'unixSocket'
  | 'theme'
  | 'delayUrl'
  | 'defaultView';

const ROWS: RowId[] = [
  'mixedPort', 'allowLan', 'unifiedDelay',
  'tunEnable', 'tunStack', 'tunAutoRoute', 'tunDnsHijack',
  'autostart', 'controllerPort', 'secret', 'unixSocket',
  'theme', 'delayUrl', 'defaultView',
];

const TUN_STACKS: Array<EasyProxySettings['tun']['stack']> = ['system', 'gvisor', 'mixed'];
const THEMES: Array<EasyProxySettings['theme']> = ['dark', 'light', 'auto'];
const VIEWS = ['dashboard', 'proxies', 'rules', 'logs', 'profiles', 'config', 'kernel', 'settings'];

export function Settings({ ctx, theme, focused }: SettingsProps): React.ReactElement {
  const [settings, setSettings] = useState<EasyProxySettings>(ctx.settings);
  const [rowIdx, setRowIdx] = useState(0);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const [service, setService] = useState<ServiceStatus | null>(null);
  const [portNote, setPortNote] = useState<string>('');
  const [message, setMessage] = useState<string | null>(null);

  const commit = (next: EasyProxySettings): void => {
    setSettings(next);
    ctx.settings = next;
    ctx.saveSettings();
  };

  const toggle = (row: RowId): void => {
    switch (row) {
      case 'allowLan':
        commit({ ...settings, allowLan: !settings.allowLan });
        break;
      case 'unifiedDelay':
        commit({ ...settings, unifiedDelay: !settings.unifiedDelay });
        break;
      case 'tunEnable':
        commit({ ...settings, tun: { ...settings.tun, enable: !settings.tun.enable } });
        break;
      case 'tunAutoRoute':
        commit({ ...settings, tun: { ...settings.tun, autoRoute: !settings.tun.autoRoute } });
        break;
      case 'tunDnsHijack': {
        const dnsHijack = settings.tun.dnsHijack.includes('any:53') ? [] : ['any:53'];
        commit({ ...settings, tun: { ...settings.tun, dnsHijack } });
        break;
      }
      case 'tunStack': {
        const i = TUN_STACKS.indexOf(settings.tun.stack);
        commit({ ...settings, tun: { ...settings.tun, stack: TUN_STACKS[(i + 1) % TUN_STACKS.length]! } });
        break;
      }
      case 'theme': {
        const i = THEMES.indexOf(settings.theme);
        commit({ ...settings, theme: THEMES[(i + 1) % THEMES.length]! });
        break;
      }
      case 'defaultView': {
        const i = VIEWS.indexOf(settings.defaultView);
        commit({ ...settings, defaultView: VIEWS[(i + 1) % VIEWS.length]! });
        break;
      }
      case 'autostart':
        void ctx.service
          .status()
          .then(async (st) => {
            if (st.enabled) await ctx.service.disable();
            else await ctx.service.enable();
            setService(await ctx.service.status());
            setMessage(`开机自启: ${st.enabled ? '已关闭' : '已启用'}`);
          })
          .catch((err: unknown) => setMessage(`✗ ${err instanceof Error ? err.message : String(err)}`));
        break;
      case 'secret':
        setMessage('secret 为随机生成，如需更换请重置 settings.yaml');
        break;
      case 'unixSocket':
        commit({ ...settings, controller: { ...settings.controller, unix: settings.controller.unix ? '' : '/etc/mihomo/mihomo.sock' } });
        break;
      default:
        break;
    }
  };

  const startEdit = (row: RowId): void => {
    if (row === 'mixedPort') {
      setEditing(true);
      setText(String(settings.mixedPort));
    } else if (row === 'controllerPort') {
      setEditing(true);
      setText(String(settings.controller.port));
    } else if (row === 'delayUrl') {
      setEditing(true);
      setText(settings.delayUrl);
    } else {
      toggle(row);
    }
  };

  const finishEdit = (value: string): void => {
    const row = ROWS[rowIdx]!;
    if (row === 'mixedPort') {
      const n = Number(value);
      if (!Number.isFinite(n) || n < 1 || n > 65535) {
        setMessage('端口必须是 1-65535 的整数');
        setEditing(false);
        return;
      }
      commit({ ...settings, mixedPort: n });
      void detectPortConflicts([n]).then((c) => {
        setPortNote(c.length > 0 ? `端口 ${n} 已被占用（${c[0]?.occupiedBy}）` : `端口 ${n} 可用`);
      });
    } else if (row === 'controllerPort') {
      const n = Number(value);
      if (!Number.isFinite(n) || n < 0 || n > 65535) {
        setMessage('控制端口必须是 0-65535 的整数');
        setEditing(false);
        return;
      }
      commit({ ...settings, controller: { ...settings.controller, port: n } });
    } else if (row === 'delayUrl') {
      if (!/^https?:\/\//.test(value)) {
        setMessage('延迟测试地址必须以 http:// 或 https:// 开头');
        setEditing(false);
        return;
      }
      commit({ ...settings, delayUrl: value });
    }
    setEditing(false);
  };

  useKey(
    (input, key) => {
      if (editing) {
        if (key.escape) {
          setEditing(false);
          return;
        }
        if (key.return) {
          finishEdit(text);
          return;
        }
        const action = editTextAction(input, key);
        if (action?.kind === 'backspace') setText((t) => t.slice(0, -action.count));
        else if (action?.kind === 'append') setText((t) => t + action.text);
        return;
      }
      const row = ROWS[rowIdx]!;
      if (key.upArrow) setRowIdx((i) => Math.max(0, i - 1));
      else if (key.downArrow) setRowIdx((i) => Math.min(ROWS.length - 1, i + 1));
      else if (key.return || input === ' ') startEdit(row);
      else if (input === 's') {
        ctx.saveSettings();
        setMessage('设置已保存');
      } else if (input === 't') {
        void ctx.service.status().then(setService).catch(() => setService(null));
        setMessage('已刷新系统集成状态');
      }
    },
    focused,
  );

  const Row = ({ id, label, desc, right }: { id: RowId; label: string; desc?: string; right: React.ReactNode }): React.ReactElement => {
    const active = ROWS[rowIdx] === id;
    return (
      <Box>
        <Text color={active ? theme.primary : theme.dim}>{active ? '❯ ' : '  '}</Text>
        <Text bold={active} color={active ? theme.primary : theme.text}>{label}</Text>
        {desc && <Text color={theme.dim}> {desc}</Text>}
        <Box flexGrow={1} />
        {right}
      </Box>
    );
  };

  const onOff = (b: boolean): React.ReactElement => (
    <Text color={b ? theme.good : theme.dim}>{b ? '● 开' : '○ 关'}</Text>
  );

  const editingThis = (id: RowId): boolean => editing && ROWS[rowIdx] === id;
  const editText = (id: RowId): React.ReactElement | null =>
    editingThis(id) ? <Text color={theme.accent}>{text}_</Text> : null;

  return (
    <Box flexDirection="column" flexGrow={1}>
      <Box paddingX={1}>
        <Text bold color={focused ? theme.primary : theme.text}>设置</Text>
        <Text color={theme.dim}> 内核 · 代理端口 · TUN · 系统集成</Text>
      </Box>
      <Box flexGrow={1} paddingX={1}>
        <Box flexDirection="column" flexGrow={1}>
          <Panel theme={theme} title="代理端口" subtitle="mixed-port" focused={focused}>
            <Row id="mixedPort" label="混合端口" desc="HTTP/SOCKS5 共用，默认 7897" right={editingThis('mixedPort') ? editText('mixedPort') : <Text color={theme.accent}>{settings.mixedPort}</Text>} />
            <Row id="allowLan" label="允许局域网" desc="allow-lan" right={onOff(settings.allowLan)} />
            <Row id="unifiedDelay" label="统一延迟" desc="unified-delay" right={onOff(settings.unifiedDelay)} />
            {portNote && <Text color={theme.warn}>{portNote}</Text>}
          </Panel>
          <Panel theme={theme} title="TUN 模式" subtitle="透明代理 · 全局生效">
            <Row id="tunEnable" label="启用 TUN" desc="无图形界面下需要 root 常驻" right={onOff(settings.tun.enable)} />
            <Row id="tunStack" label="协议栈" desc="Linux 必须 system" right={<Text color={theme.accent}>{settings.tun.stack}</Text>} />
            <Row id="tunAutoRoute" label="自动路由" desc="auto-route" right={onOff(settings.tun.autoRoute)} />
            <Row id="tunDnsHijack" label="DNS 劫持" desc="dns-hijack any:53" right={onOff(settings.tun.dnsHijack.includes('any:53'))} />
          </Panel>
        </Box>
        <Box flexDirection="column" flexGrow={1}>
          <Panel theme={theme} title="系统集成">
            <Row id="autostart" label="开机自启" desc="systemctl enable/disable" right={<Text color={service?.enabled ? theme.good : theme.dim}>{service ? (service.enabled ? '已启用' : '未启用') : '—'}</Text>} />
            <Row id="controllerPort" label="控制接口" desc="external-controller" right={editingThis('controllerPort') ? editText('controllerPort') : <Text color={theme.accent}>127.0.0.1:{settings.controller.port}</Text>} />
            <Row id="secret" label="API Secret" desc="随机生成 · 600 权限" right={<Text color={theme.dim}>{'•'.repeat(10)}</Text>} />
            <Row id="unixSocket" label="Unix Socket" desc={settings.controller.unix || '（关闭）'} right={<Text color={settings.controller.unix ? theme.good : theme.dim}>{settings.controller.unix ? '● 开' : '○ 关'}</Text>} />
          </Panel>
          <Panel theme={theme} title="界面与偏好">
            <Row id="theme" label="主题" desc="深色 / 浅色 / 跟随终端" right={<Text color={theme.accent}>{settings.theme}</Text>} />
            <Row id="delayUrl" label="延迟测试地址" desc="URLTest 探测目标" right={editingThis('delayUrl') ? editText('delayUrl') : <Text color={theme.dim}>{settings.delayUrl.slice(0, 28)}</Text>} />
            <Row id="defaultView" label="默认视图" desc="启动时打开页面" right={<Text color={theme.accent}>{settings.defaultView}</Text>} />
          </Panel>
        </Box>
      </Box>
      <Box paddingX={1}>
        <Text color={theme.dim}>↑↓ 选择 · Enter/空格 切换或编辑 · s 保存 · t 刷新系统状态</Text>
        {message && <Text color={theme.good}> ✓ {message}</Text>}
      </Box>
    </Box>
  );
}
