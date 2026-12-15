import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  applyConfig,
  loadSettings,
  saveSettings,
  defaultSettings,
  settingsPath,
  buildMergedConfig,
  rollbackConfig,
} from '../src/core/apply.js';
import { ProfileStore } from '../src/core/profiles/store.js';

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'easyproxy-apply-'));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const SUB = `proxies:
  - name: hk1
    type: ss
    server: 1.2.3.4
    port: 443
proxy-groups:
  - name: 自动选择
    type: url-test
    proxies: [hk1]
rules:
  - DOMAIN-SUFFIX,example.com,自动选择
  - MATCH,DIRECT
`;

function seedProfile(root: string): void {
  const store = new ProfileStore(root);
  const item = store.addManual({ name: '测试订阅', content: SUB });
  store.setCurrent(item.uid);
}

const okValidate = async () => ({ ok: true, output: 'test is successful' });
const failValidate = async () => ({ ok: false, output: 'config error at line 3' });

describe('settings 读写', () => {
  it('默认设置生成并在首次 load 时落盘（600 权限）', () => {
    const s = loadSettings(tmp);
    expect(s.mixedPort).toBe(7897);
    expect(s.controller.port).toBe(9090);
    expect(s.controller.unix).toBe('/etc/mihomo/mihomo.sock');
    expect(s.tun.stack).toBe('system');
    expect(s.controller.secret).toMatch(/^[A-Za-z0-9_-]{20,}$/);
    const file = settingsPath(tmp);
    expect(fs.existsSync(file)).toBe(true);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  it('保留 secret 并覆盖修改字段', () => {
    const s = loadSettings(tmp);
    const secret = s.controller.secret;
    saveSettings({ ...s, mixedPort: 7999, tun: { ...s.tun, enable: false } }, tmp);
    const s2 = loadSettings(tmp);
    expect(s2.mixedPort).toBe(7999);
    expect(s2.tun.enable).toBe(false);
    expect(s2.controller.secret).toBe(secret);
  });

  it('defaultSettings 每次生成新 secret，其余字段固定', () => {
    const a = defaultSettings();
    const b = defaultSettings();
    expect(a.controller.secret).not.toBe(b.controller.secret);
    expect(a).toMatchObject({ mixedPort: 7897, mode: 'rule', logLevel: 'info' });
  });
});

describe('buildMergedConfig', () => {
  it('合并当前订阅与四层覆盖', () => {
    seedProfile(tmp);
    const store = new ProfileStore(tmp);
    store.writeOverride('rules', 'prepend:\n  - "DOMAIN-SUFFIX,openai.com,自动选择"\n');
    store.writeOverride('merge', 'mode: global\n');
    const { config, stats } = buildMergedConfig(tmp);
    expect(config['mode']).toBe('global');
    expect((config['rules'] as string[])[0]).toBe('DOMAIN-SUFFIX,openai.com,自动选择');
    expect(stats.rules.prepend).toBe(1);
  });

  it('无当前订阅时抛错', () => {
    expect(() => buildMergedConfig(tmp)).toThrow('尚未选择当前订阅');
  });
});

describe('applyConfig 流水线', () => {
  it('校验通过后写配置，权限 600，并保留 .bak', async () => {
    seedProfile(tmp);
    const store = new ProfileStore(tmp);
    store.writeOverride('rules', 'prepend:\n  - "DOMAIN-SUFFIX,openai.com,自动选择"\n');
    const system = path.join(tmp, 'system');
    fs.mkdirSync(system, { recursive: true });
    fs.writeFileSync(path.join(system, 'config.yaml'), 'old: true\n');

    const res = await applyConfig({ dataRoot: tmp, systemDir: system, validateFn: okValidate });
    expect(res.ok).toBe(true);
    expect(res.writtenPath).toBe(path.join(system, 'config.yaml'));
    expect(res.backupPath).toBe(path.join(system, 'config.yaml.bak'));
    const written = fs.readFileSync(res.writtenPath!, 'utf8');
    expect(written).toContain('mixed-port: 7897');
    expect(written).toContain('external-controller: 127.0.0.1:9090');
    expect(written).toContain('stack: system');
    expect(written).toContain('DOMAIN-SUFFIX,openai.com,自动选择');
    expect(fs.statSync(res.writtenPath!).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(res.backupPath!, 'utf8')).toBe('old: true\n');
    expect(res.stats.rules.prepend).toBe(1);
  });

  it('校验失败不写盘', async () => {
    seedProfile(tmp);
    const system = path.join(tmp, 'system');
    fs.mkdirSync(system, { recursive: true });
    fs.writeFileSync(path.join(system, 'config.yaml'), 'keep: me\n');
    const res = await applyConfig({ dataRoot: tmp, systemDir: system, validateFn: failValidate });
    expect(res.ok).toBe(false);
    expect(res.writtenPath).toBeNull();
    expect(res.error).toContain('config error');
    expect(fs.readFileSync(path.join(system, 'config.yaml'), 'utf8')).toBe('keep: me\n');
    expect(fs.existsSync(path.join(system, 'config.yaml.bak'))).toBe(false);
  });

  it('dryRun 只校验不写盘', async () => {
    seedProfile(tmp);
    const res = await applyConfig({ dataRoot: tmp, dryRun: true, validateFn: okValidate });
    expect(res.validation.ok).toBe(true);
    expect(res.ok).toBe(false);
    expect(res.writtenPath).toBeNull();
    expect(res.yaml).toContain('mixed-port');
  });

  it('无当前订阅返回失败且不崩', async () => {
    const res = await applyConfig({ dataRoot: tmp, validateFn: okValidate });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('尚未选择当前订阅');
  });

  it('使用 settings 中的端口/TUN/mode', async () => {
    seedProfile(tmp);
    const s = loadSettings(tmp);
    saveSettings({ ...s, mixedPort: 7999, mode: 'global', tun: { ...s.tun, enable: false } }, tmp);
    const res = await applyConfig({ dataRoot: tmp, dryRun: true, validateFn: okValidate });
    expect(res.yaml).toContain('mixed-port: 7999');
    expect(res.yaml).toContain('mode: global');
    expect(res.config['tun']).toMatchObject({ enable: false, stack: 'system' });
  });
});

describe('rollbackConfig', () => {
  it('从 .bak 还原；无 .bak 时返回错误', () => {
    const dir = path.join(tmp, 'sys');
    fs.mkdirSync(dir, { recursive: true });
    expect(rollbackConfig(dir).ok).toBe(false);
    fs.writeFileSync(path.join(dir, 'config.yaml'), 'new\n');
    fs.writeFileSync(path.join(dir, 'config.yaml.bak'), 'old\n');
    const r = rollbackConfig(dir);
    expect(r.ok).toBe(true);
    expect(fs.readFileSync(path.join(dir, 'config.yaml'), 'utf8')).toBe('old\n');
  });
});
