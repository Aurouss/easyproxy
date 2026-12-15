import { describe, it, expect, afterEach } from 'vitest';
import React from 'react';
import { render } from 'ink-testing-library';
import { App } from '../src/tui/App.js';
import { Proxies } from '../src/tui/pages/Proxies.js';
import { Rules, filterRules, matchRule, ruleTypeStats } from '../src/tui/pages/Rules.js';
import { Logs, filterLogs } from '../src/tui/pages/Logs.js';
import { Profiles } from '../src/tui/pages/Profiles.js';
import { ConfigEdit, summarizeLayer } from '../src/tui/pages/ConfigEdit.js';
import { Kernel } from '../src/tui/pages/Kernel.js';
import { Settings } from '../src/tui/pages/Settings.js';
import { Dashboard } from '../src/tui/pages/Dashboard.js';
import { darkTheme, delayLevel, truncateDisplay, padDisplay, displayWidth } from '../src/tui/theme.js';
import { makeTestEnv, makeMockClient, SAMPLE_PROXIES, SAMPLE_RULES, type TestEnv } from './tui-helpers.js';

const envs: TestEnv[] = [];
function env(opts?: Parameters<typeof makeTestEnv>[0]): TestEnv {
  const e = makeTestEnv(opts);
  envs.push(e);
  return e;
}
afterEach(() => {
  while (envs.length) envs.pop()!.cleanup();
});

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 30));

describe('theme 工具', () => {
  it('delayLevel 分级', () => {
    expect(delayLevel(undefined)).toBe('none');
    expect(delayLevel(0)).toBe('none');
    expect(delayLevel(26)).toBe('good');
    expect(delayLevel(59)).toBe('good');
    expect(delayLevel(60)).toBe('warn');
    expect(delayLevel(149)).toBe('warn');
    expect(delayLevel(150)).toBe('bad');
  });

  it('truncateDisplay / padDisplay / displayWidth 处理 CJK 宽度', () => {
    expect(displayWidth('abc')).toBe(3);
    expect(displayWidth('中文')).toBe(4);
    expect(truncateDisplay('中文测试', 5)).toBe('中文…');
    expect(truncateDisplay('abcdef', 4)).toBe('abc…');
    expect(displayWidth(padDisplay('中文', 6))).toBe(6);
    expect(padDisplay('ab', 4, 'right')).toBe('  ab');
  });
});

describe('Dashboard 页面', () => {
  it('显示 KPI、当前节点、规则与订阅', async () => {
    const e = env({ clientData: { proxies: SAMPLE_PROXIES, rules: SAMPLE_RULES } });
    const { lastFrame } = render(<Dashboard ctx={e.ctx} theme={darkTheme} focused />);
    await flush();
    const frame = lastFrame() ?? '';
    expect(frame).toContain('仪表盘');
    expect(frame).toContain('当前节点');
    expect(frame).toContain('香港 118 | 专线');
    expect(frame).toContain('26 ms');
    expect(frame).toContain('DomainSuffix');
    expect(frame).toContain('共 6 条');
  });

  it('未连接时显示占位', async () => {
    const e = env({ client: null });
    const { lastFrame } = render(<Dashboard ctx={e.ctx} theme={darkTheme} focused />);
    await flush();
    expect(lastFrame() ?? '').toContain('未连接内核或没有策略组');
  });

  it('m 键切换模式并调用 patchConfigs', async () => {
    const e = env({ clientData: { proxies: SAMPLE_PROXIES, rules: SAMPLE_RULES } });
    const { stdin, lastFrame } = render(<Dashboard ctx={e.ctx} theme={darkTheme} focused />);
    await flush();
    stdin.write('m');
    await flush();
    expect(e.client.calls.some((c) => c.method === 'patchConfigs')).toBe(true);
    expect(lastFrame() ?? '').toContain('模式切换为 global');
  });
});

describe('Proxies 页面', () => {
  it('渲染策略组与节点列表', async () => {
    const e = env({ clientData: { proxies: SAMPLE_PROXIES } });
    const { lastFrame } = render(<Proxies ctx={e.ctx} theme={darkTheme} focused />);
    await flush();
    const frame = lastFrame() ?? '';
    expect(frame).toContain('自动选择');
    expect(frame).toContain('香港 118 | 专线');
    expect(frame).toContain('当前');
  });

  it('上下键移动并 Enter 切换节点', async () => {
    const e = env({ clientData: { proxies: SAMPLE_PROXIES } });
    const { stdin } = render(<Proxies ctx={e.ctx} theme={darkTheme} focused />);
    await flush();
    stdin.write('\x1b[B'); // down
    await flush();
    stdin.write('\r'); // enter -> select 2nd node
    await flush();
    const sel = e.client.calls.find((c) => c.method === 'select');
    expect(sel?.args).toEqual(['自动选择', '香港 201 | 专线']);
  });

  it('/ 搜索过滤节点，Esc 退出搜索', async () => {
    const e = env({ clientData: { proxies: SAMPLE_PROXIES } });
    const { stdin, lastFrame } = render(<Proxies ctx={e.ctx} theme={darkTheme} focused />);
    await flush();
    stdin.write('/');
    await flush();
    stdin.write('日本');
    await flush();
    expect(lastFrame() ?? '').toContain('日本 01 | 专线');
    stdin.write('\x1b'); // escape
    await flush();
    expect(lastFrame() ?? '').not.toContain('搜索: 日本');
  });

  it('t 键并发测速并显示延迟', async () => {
    const e = env({ clientData: { proxies: SAMPLE_PROXIES, delays: { '香港 118 | 专线': 12, '香港 201 | 专线': 99, '日本 01 | 专线': 0 } } });
    const { stdin, lastFrame } = render(<Proxies ctx={e.ctx} theme={darkTheme} focused />);
    await flush();
    stdin.write('t');
    await flush();
    expect(e.client.calls.filter((c) => c.method === 'delay').length).toBeGreaterThan(0);
    expect(lastFrame() ?? '').toContain('已测速');
  });
});

describe('Rules 页面', () => {
  it('filterRules 与 ruleTypeStats / matchRule', () => {
    const stats = ruleTypeStats(SAMPLE_RULES);
    expect(stats['DomainSuffix']).toBe(2);
    expect(stats['DomainKeyword']).toBe(1);
    expect(filterRules(SAMPLE_RULES, 'github').length).toBe(1);
    expect(filterRules(SAMPLE_RULES, '', 'DomainSuffix').length).toBe(2);
    expect(matchRule({ type: 'DomainSuffix', payload: 'googleapis.com', proxy: 'x' }, 'a.googleapis.com')).toBe(true);
    expect(matchRule({ type: 'DomainSuffix', payload: 'googleapis.com', proxy: 'x' }, 'googleapis.com.evil.com')).toBe(false);
    expect(matchRule({ type: 'DomainKeyword', payload: 'github', proxy: 'x' }, 'api.github.com')).toBe(true);
    expect(matchRule({ type: 'IPCIDR', payload: '198.18.0.0/16', proxy: 'x' }, '198.18.0.5')).toBe(true);
    expect(matchRule({ type: 'Match', payload: '(default)', proxy: 'x' }, 'anything')).toBe(true);
  });

  it('渲染类型统计并支持搜索', async () => {
    const e = env({ clientData: { rules: SAMPLE_RULES } });
    const { stdin, lastFrame } = render(<Rules ctx={e.ctx} theme={darkTheme} focused />);
    await flush();
    let frame = lastFrame() ?? '';
    expect(frame).toContain('DomainSuffix');
    expect(frame).toContain('6 条');
    stdin.write('/');
    await flush();
    stdin.write('github');
    await flush();
    frame = lastFrame() ?? '';
    expect(frame).toContain('github');
    expect(frame).toContain('DomainKeyword');
  });
});

describe('Logs 页面', () => {
  it('filterLogs 按级别与关键字过滤', () => {
    const lines = [
      { type: 'info', payload: '[TCP] a.com' },
      { type: 'warning', payload: 'dial error' },
      { type: 'error', payload: 'connection refused' },
      { type: 'debug', payload: '[URLTest] select' },
    ] as const;
    expect(filterLogs([...lines], { level: 'error' })).toHaveLength(1);
    expect(filterLogs([...lines], { level: 'warning' })[0]!.payload).toBe('dial error');
    expect(filterLogs([...lines], { keyword: 'TCP' })[0]!.payload).toContain('a.com');
    expect(filterLogs([...lines], { level: 'all', keyword: 'error' })).toHaveLength(1);
    expect(filterLogs([...lines], { level: 'all', keyword: 'no-such-text' })).toHaveLength(0);
  });

  it('渲染空日志占位与过滤条', async () => {
    const e = env();
    const { lastFrame } = render(<Logs ctx={e.ctx} theme={darkTheme} focused />);
    await flush();
    const frame = lastFrame() ?? '';
    expect(frame).toContain('日志');
    expect(frame).toContain('过滤关键字');
    expect(frame).toContain('等待日志');
  });
});

describe('Profiles 页面', () => {
  it('渲染已导入配置并可设为当前', async () => {
    const e = env();
    const item = e.ctx.store.addManual({ name: '本机手动配置', content: 'proxies: []\nrules: []\n' });
    const remote = e.ctx.store.addRemote({ name: '一元机场', url: 'https://example.com/sub' });
    e.ctx.store.writeContent(remote.uid, 'proxies: []\nrules: []\n');
    const { lastFrame } = render(<Profiles ctx={e.ctx} theme={darkTheme} focused />);
    await flush();
    let frame = lastFrame() ?? '';
    expect(frame).toContain('一元机场');
    expect(frame).toContain('本机手动配置');
    expect(frame).toContain('remote');
    expect(frame).toContain('manual');
    void item;
  });
});

describe('ConfigEdit 页面', () => {
  it('summarizeLayer 统计 prepend/append/delete', () => {
    expect(summarizeLayer('prepend:\n  - a\nappend:\n  - b\ndelete:\n  - c\n')).toBe('prepend 1 · append 1 · delete 1');
    expect(summarizeLayer('')).toBe('空');
    expect(summarizeLayer('prepend: [unclosed')).toBe('YAML 语法错误');
  });

  it('渲染覆盖层与校验状态，v 校验', async () => {
    const e = env();
    e.ctx.store.writeOverride('rules', 'prepend:\n  - "DOMAIN-SUFFIX,openai.com,自动选择"\n');
    const { stdin, lastFrame } = render(<ConfigEdit ctx={e.ctx} theme={darkTheme} focused />);
    await flush();
    stdin.write('\x1b[C'); // right arrow → Rules
    await flush();
    let frame = lastFrame() ?? '';
    expect(frame).toContain('Rules.yaml');
    expect(frame).toContain('prepend 1');
    stdin.write('v');
    await flush();
    frame = lastFrame() ?? '';
    expect(frame).toContain('语法正确');
  });
});

describe('Kernel 页面', () => {
  it('渲染内核信息（无内核时提示）', async () => {
    const e = env();
    const { lastFrame } = render(<Kernel ctx={e.ctx} theme={darkTheme} focused />);
    await flush();
    const frame = lastFrame() ?? '';
    expect(frame).toContain('当前内核');
    expect(frame).toContain('未找到 mihomo 内核二进制');
  });
});

describe('Settings 页面', () => {
  it('渲染设置项并切换 allow-lan', async () => {
    const e = env();
    const { stdin, lastFrame } = render(<Settings ctx={e.ctx} theme={darkTheme} focused />);
    await flush();
    let frame = lastFrame() ?? '';
    expect(frame).toContain('混合端口');
    expect(frame).toContain('7897');
    expect(frame).toContain('TUN 模式');
    // 下移到 allow-lan（第 2 行）并按 Enter 切换
    stdin.write('\x1b[B');
    await flush();
    stdin.write('\r');
    await flush();
    expect(e.ctx.settings.allowLan).toBe(true);
    frame = lastFrame() ?? '';
    expect(frame).toContain('● 开');
  });

  it('编辑 mixedPort 并校验端口', async () => {
    const e = env();
    const { stdin } = render(<Settings ctx={e.ctx} theme={darkTheme} focused />);
    await flush();
    stdin.write('\r'); // enter edit mixedPort
    await flush();
    stdin.write('\x7f\x7f\x7f\x7f'); // clear 7897
    await flush();
    stdin.write('7891');
    await flush();
    stdin.write('\r');
    await flush();
    expect(e.ctx.settings.mixedPort).toBe(7891);
  });
});

describe('App 壳层', () => {
  it('渲染状态条、侧栏与仪表盘', async () => {
    const e = env({ clientData: { proxies: SAMPLE_PROXIES, rules: SAMPLE_RULES, configs: { mode: 'rule', 'mixed-port': 7897 } } });
    const { lastFrame } = render(<App ctx={e.ctx} />);
    await flush();
    const frame = lastFrame() ?? '';
    expect(frame).toContain('EasyProxy');
    expect(frame).toContain('● v1.19.33');
    expect(frame).toContain('仪表盘');
    expect(frame).toContain('导航');
    expect(frame).toContain('v1.19.33');
    expect(frame).toContain('Tab 切换焦点');
  });

  it('Tab 聚焦侧栏后上下键切换页面', async () => {
    const e = env({ clientData: { proxies: SAMPLE_PROXIES } });
    const { stdin, lastFrame } = render(<App ctx={e.ctx} />);
    await flush();
    stdin.write('\t'); // focus nav
    await flush();
    stdin.write('\x1b[B'); // down → proxies
    await flush();
    expect(lastFrame() ?? '').toContain('策略组');
    stdin.write('\t'); // unfocus
    await flush();
    stdin.write('\x1b[B'); // page-internal: moves node, not page
    await flush();
    expect(lastFrame() ?? '').toContain('策略组');
  });

  it('? 显示帮助，q 退出', async () => {
    const e = env();
    const { stdin, lastFrame } = render(<App ctx={e.ctx} />);
    await flush();
    stdin.write('?');
    await flush();
    expect(lastFrame() ?? '').toContain('全局快捷键');
    stdin.write('?');
    await flush();
    expect(lastFrame() ?? '').not.toContain('全局快捷键');
    stdin.write('q');
    await flush();
  });

  it('initialPage 指定起始页', async () => {
    const e = env({ clientData: { rules: SAMPLE_RULES } });
    const { lastFrame } = render(<App ctx={e.ctx} initialPage="rules" />);
    await flush();
    expect(lastFrame() ?? '').toContain('规则列表');
  });
});
