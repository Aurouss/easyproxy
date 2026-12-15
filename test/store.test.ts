import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { ProfileStore } from '../src/core/profiles/store.js';

let tmpDir: string;
let store: ProfileStore;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'easyproxy-store-'));
  store = new ProfileStore(tmpDir);
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('ProfileStore', () => {
  it('首次 load 创建 manifest 与 4 个覆盖模板', () => {
    const m = store.load();
    expect(m.items).toEqual([]);
    expect(m.overrides).toBeTruthy();
    expect(fs.existsSync(path.join(tmpDir, 'profiles', 'Merge.yaml'))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, 'profiles', 'Rules.yaml'))).toBe(true);
  });

  it('addRemote 登记元数据并可 setCurrent', () => {
    const item = store.addRemote({ name: '一元机场', url: 'https://x/sub' });
    expect(item.type).toBe('remote');
    expect(item.option?.updateInterval).toBe(1440);
    store.setCurrent(item.uid);
    expect(store.current()?.name).toBe('一元机场');
  });

  it('addManual 写入内容', () => {
    const content = 'proxies:\n  - name: a\n    type: vless\n';
    const item = store.addManual({ name: '本地', content });
    expect(item.type).toBe('manual');
    expect(store.readContent(item)).toBe(content);
  });

  it('writeContent 更新 updated 时间戳', () => {
    const item = store.addRemote({ name: 'x', url: 'http://x' });
    const before = item.updated ?? 0;
    store.writeContent(item.uid, 'proxies: []\n');
    const after = store.find(item.uid)!.updated ?? 0;
    expect(after).toBeGreaterThanOrEqual(before);
  });

  it('remove 同时删内容和更新 current', () => {
    const a = store.addRemote({ name: 'a', url: 'http://a' });
    const b = store.addManual({ name: 'b', content: 'x: 1\n' });
    store.setCurrent(a.uid);
    expect(store.remove(a.uid)).toBe(true);
    expect(store.current()?.uid).toBe(b.uid);
    expect(fs.existsSync(path.join(tmpDir, 'profiles', a.file))).toBe(false);
  });

  it('find 支持 uid 或 name', () => {
    const item = store.addRemote({ name: '机场A', url: 'http://a' });
    expect(store.find('机场A')?.uid).toBe(item.uid);
    expect(store.find(item.uid)?.name).toBe('机场A');
  });

  it('readOverrides 读取已写入的覆盖层', () => {
    store.writeOverride('rules', 'prepend:\n  - "DOMAIN-SUFFIX,x.com,DIRECT"\nappend: []\ndelete: []\n');
    const layers = store.readOverrides();
    expect(layers.rules?.prepend).toEqual(['DOMAIN-SUFFIX,x.com,DIRECT']);
  });

  it('writeOverride 拒绝非法 YAML', () => {
    expect(() => store.writeOverride('rules', 'prepend: [unclosed\n')).toThrow();
  });
});
