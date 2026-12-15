import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  findVergeConfig,
  isPlaceholderProxy,
  stripPlaceholderProxies,
  syncFromVerge,
} from '../src/core/verge-sync.js';
import { defaultSettings } from '../src/core/apply.js';
import { dumpYaml } from '../src/core/yaml.js';

const tmpDirs: string[] = [];

function mkTmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'easyproxy-verge-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const d = tmpDirs.pop()!;
    fs.rmSync(d, { recursive: true, force: true });
  }
});

function makeVergeDoc() {
  return {
    'mixed-port': 7897,
    'external-controller': '',
    secret: 'set-your-secret',
    tun: { enable: false, stack: 'mips' },
    'external-controller-unix': '/home/x/.local/share/io.github.clash-verge-rev.clash-verge-rev/verge-mihomo.sock',
    proxies: [
      { name: '广告占位', type: 'vmess', server: '127.0.0.1', port: 443 },
      { name: 'localhost占位', type: 'vmess', server: 'localhost', port: 443 },
      { name: '香港 111 | 专线', type: 'vless', server: 'hk.example.com', port: 443 },
    ],
    'proxy-groups': [
      { name: '一元机场', type: 'select', proxies: ['自动选择', '广告占位', '香港 111 | 专线'] },
      { name: '自动选择', type: 'url-test', proxies: ['广告占位', 'localhost占位', '香港 111 | 专线'] },
    ],
    rules: ['MATCH,一元机场'],
  };
}

describe('isPlaceholderProxy', () => {
  it('识别 127.0.0.1 / localhost / ::1 的节点', () => {
    expect(isPlaceholderProxy({ name: 'a', server: '127.0.0.1' })).toBe(true);
    expect(isPlaceholderProxy({ name: 'b', server: 'localhost' })).toBe(true);
    expect(isPlaceholderProxy({ name: 'c', server: '::1' })).toBe(true);
    expect(isPlaceholderProxy({ name: 'd', server: 'hk.example.com' })).toBe(false);
    expect(isPlaceholderProxy(null)).toBe(false);
    expect(isPlaceholderProxy({ name: 'e' })).toBe(false);
  });
});

describe('stripPlaceholderProxies', () => {
  it('剔除占位节点并从策略组引用中移除', () => {
    const doc = makeVergeDoc();
    const removed = stripPlaceholderProxies(doc);
    expect([...removed].sort()).toEqual(['localhost占位', '广告占位'].sort());
    const names = (doc.proxies as Array<{ name: string }>).map((p) => p.name);
    expect(names).toEqual(['香港 111 | 专线']);
    const groups = doc['proxy-groups'] as Array<{ name: string; proxies: string[] }>;
    expect(groups[0]!.proxies).toEqual(['自动选择', '香港 111 | 专线']);
    expect(groups[1]!.proxies).toEqual(['香港 111 | 专线']);
  });
});

describe('findVergeConfig', () => {
  it('在 home 下找到 clash-verge.yaml', () => {
    const home = mkTmp();
    const target = path.join(home, '.local', 'share', 'io.github.clash-verge-rev.clash-verge-rev', 'clash-verge.yaml');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, 'mixed-port: 7897\n');
    expect(findVergeConfig({ home })).toBe(target);
  });

  it('找不到时返回 null', () => {
    const home = mkTmp();
    expect(findVergeConfig({ home })).toBeNull();
  });

  it('explicit 路径优先', () => {
    const dir = mkTmp();
    const f = path.join(dir, 'custom.yaml');
    fs.writeFileSync(f, 'mixed-port: 7897\n');
    expect(findVergeConfig({ explicit: f, home: dir })).toBe(f);
  });
});

describe('syncFromVerge', () => {
  it('转换 + 校验通过后写盘（端口/controller/tun 以 settings 为准，剔除占位节点）', async () => {
    const home = mkTmp();
    const vergeDir = path.join(home, '.local', 'share', 'io.github.clash-verge-rev.clash-verge-rev');
    fs.mkdirSync(vergeDir, { recursive: true });
    const vergePath = path.join(vergeDir, 'clash-verge.yaml');
    fs.writeFileSync(vergePath, dumpYaml(makeVergeDoc()));

    const outDir = mkTmp();
    const outPath = path.join(outDir, 'config.yaml');
    const settings = defaultSettings();
    settings.mixedPort = 7911;
    settings.controller.secret = 'topsecret';

    const validateCalls: string[] = [];
    const r = await syncFromVerge({
      home,
      outputPath: outPath,
      systemDir: outDir,
      settings,
      validateFn: async (text) => {
        validateCalls.push(text);
        return { ok: true, output: 'test is successful' };
      },
    });

    expect(r.ok).toBe(true);
    expect(r.sourcePath).toBe(vergePath);
    expect([...r.removedPlaceholders].sort()).toEqual(['localhost占位', '广告占位'].sort());
    expect(r.writtenPath).toBe(outPath);
    expect(validateCalls).toHaveLength(1);

    const written = fs.readFileSync(outPath, 'utf8');
    expect(written).toContain('mixed-port: 7911');
    expect(written).toContain('127.0.0.1:9090');
    expect(written).toContain('topsecret');
    expect(written).toContain('external-controller-unix: /etc/mihomo/mihomo.sock');
    expect(written).not.toContain('广告占位');
    expect(written).not.toContain('localhost占位');
    expect(written).toContain('香港 111 | 专线');
    expect(written).toMatch(/tun:[\s\S]*?enable: true/);
    expect(written).toMatch(/tun:[\s\S]*?stack: system/);
    // 权限 600
    const mode = fs.statSync(outPath).mode & 0o777;
    expect(mode).toBe(0o600);
  });

  it('校验失败不写盘，返回错误', async () => {
    const home = mkTmp();
    const vergeDir = path.join(home, '.local', 'share', 'io.github.clash-verge-rev.clash-verge-rev');
    fs.mkdirSync(vergeDir, { recursive: true });
    fs.writeFileSync(path.join(vergeDir, 'clash-verge.yaml'), dumpYaml(makeVergeDoc()));

    const outDir = mkTmp();
    const outPath = path.join(outDir, 'config.yaml');
    const r = await syncFromVerge({
      home,
      outputPath: outPath,
      systemDir: outDir,
      settings: defaultSettings(),
      validateFn: async () => ({ ok: false, output: 'proxy 8: invalid REALITY short ID' }),
    });

    expect(r.ok).toBe(false);
    expect(r.error).toContain('REALITY');
    expect(r.writtenPath).toBeNull();
    expect(fs.existsSync(outPath)).toBe(false);
  });

  it('dryRun 不写盘', async () => {
    const home = mkTmp();
    const vergeDir = path.join(home, '.local', 'share', 'io.github.clash-verge-rev.clash-verge-rev');
    fs.mkdirSync(vergeDir, { recursive: true });
    fs.writeFileSync(path.join(vergeDir, 'clash-verge.yaml'), dumpYaml(makeVergeDoc()));

    const outDir = mkTmp();
    const outPath = path.join(outDir, 'config.yaml');
    const r = await syncFromVerge({
      home,
      outputPath: outPath,
      systemDir: outDir,
      settings: defaultSettings(),
      dryRun: true,
      validateFn: async () => ({ ok: true, output: 'test is successful' }),
    });

    expect(r.ok).toBe(true);
    expect(r.writtenPath).toBeNull();
    expect(fs.existsSync(outPath)).toBe(false);
    expect(r.yaml).toContain('香港 111 | 专线');
  });

  it('找不到 Verge 配置时返回错误而非抛异常', async () => {
    const home = mkTmp();
    const r = await syncFromVerge({ home, settings: defaultSettings() });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('clash-verge.yaml');
    expect(r.sourcePath).toBeNull();
  });

  it('写盘前保留上一版的 .bak', async () => {
    const home = mkTmp();
    const vergeDir = path.join(home, '.local', 'share', 'io.github.clash-verge-rev.clash-verge-rev');
    fs.mkdirSync(vergeDir, { recursive: true });
    fs.writeFileSync(path.join(vergeDir, 'clash-verge.yaml'), dumpYaml(makeVergeDoc()));

    const outDir = mkTmp();
    const outPath = path.join(outDir, 'config.yaml');
    fs.writeFileSync(outPath, '# old config\n');

    const r = await syncFromVerge({
      home,
      outputPath: outPath,
      systemDir: outDir,
      settings: defaultSettings(),
      validateFn: async () => ({ ok: true, output: 'test is successful' }),
    });

    expect(r.ok).toBe(true);
    expect(r.backupPath).toBe(`${outPath}.bak`);
    expect(fs.readFileSync(`${outPath}.bak`, 'utf8')).toBe('# old config\n');
  });
});
