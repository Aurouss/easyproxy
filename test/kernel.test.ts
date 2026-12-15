import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  KernelManager,
  compareVersions,
  parseVersion,
  managedKernelPath,
  kernelDir,
} from '../src/core/kernel.js';

/** 生成一个可执行脚本冒充内核二进制，支持 -v 与指定版本校验。 */
function fakeKernel(dir: string, name: string, version: string): string {
  const p = path.join(dir, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(p, `#!/bin/sh\necho "Mihomo Meta v${version} linux amd64 with go1.24"\n`, { mode: 0o755 });
  fs.chmodSync(p, 0o755);
  return p;
}

let tmpRoot: string;

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'easyproxy-kernel-'));
});

afterEach(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

const okFetchJson = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('版本解析与比较', () => {
  it('parseVersion 去掉前缀补齐 3 段', () => {
    expect(parseVersion('v1.19.35')).toEqual([1, 19, 35]);
    expect(parseVersion('1.19')).toEqual([1, 19, 0]);
    expect(parseVersion('v1.19.35-alpha.2')).toEqual([1, 19, 35]);
  });

  it('compareVersions 语义', () => {
    expect(compareVersions('v1.19.35', 'v1.19.33')).toBe(1);
    expect(compareVersions('v1.19.33', 'v1.19.35')).toBe(-1);
    expect(compareVersions('1.19.33', 'v1.19.33')).toBe(0);
    expect(compareVersions('1.20', '1.19.99')).toBe(1);
  });
});

describe('resolve / current', () => {
  it('自定义路径优先，读取版本/sha/size', async () => {
    const custom = fakeKernel(tmpRoot, 'my-mihomo', '1.19.35');
    const km = new KernelManager({ root: path.join(tmpRoot, 'data'), customPath: custom, reuseSystem: false });
    expect(km.resolve()).toBe(custom);
    const info = await km.current();
    expect(info).toMatchObject({ version: '1.19.35', path: custom, managed: false });
    expect(info!.size).toBeGreaterThan(0);
    expect(info!.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('自维护目录兜底，managed=true', async () => {
    const data = path.join(tmpRoot, 'data');
    const mpath = managedKernelPath(data);
    fakeKernel(path.dirname(mpath), path.basename(mpath), '1.19.33');
    const km = new KernelManager({ root: data, reuseSystem: false });
    const info = await km.current();
    expect(info).toMatchObject({ version: '1.19.33', path: mpath, managed: true });
  });

  it('没有任何二进制时返回 null', () => {
    const km = new KernelManager({ root: path.join(tmpRoot, 'data'), reuseSystem: false });
    expect(km.resolve()).toBeNull();
  });
});

describe('checkUpdate', () => {
  it('API 成功路径：比对版本并返回资产与 sha256', async () => {
    const latest = 'v1.19.35';
    const fetchImpl = (async (url: string | URL) => {
      const u = String(url);
      if (u.endsWith('/releases/latest')) return okFetchJson({ tag_name: latest });
      if (u.includes('/releases/tags/')) {
        return okFetchJson({
          assets: [
            { name: `mihomo-linux-amd64-v1.19.35.gz`, browser_download_url: 'https://dl/amd64.gz', digest: 'sha256:aaaa' },
            { name: `mihomo-linux-amd64-compatible-v1.19.35.gz`, browser_download_url: 'https://dl/compat.gz' },
          ],
        });
      }
      throw new Error('unexpected ' + u);
    }) as unknown as typeof fetch;
    const km = new KernelManager({
      root: path.join(tmpRoot, 'data'),
      fetchImpl,
      reuseSystem: false,
      customPath: fakeKernel(tmpRoot, 'cur', '1.19.33'),
    });
    const r = await km.checkUpdate();
    expect(r.latest).toBe('1.19.35');
    expect(r.url).toBe('https://dl/amd64.gz');
    expect(r.sha256).toBe('aaaa');
    expect(r.hasUpdate).toBe(true);
    expect(r.current).toBe('1.19.33');
  });

  it('API 限流（403）时走 releases 页面兜底', async () => {
    const digest = 'b'.repeat(64);
    const html = [
      '<a href="/MetaCubeX/mihomo/releases/download/v1.19.35/mihomo-linux-amd64-v1.19.35.gz">x</a>',
      `<clipboard-copy value="sha256:${digest}"></clipboard-copy>`,
      '<a href="/MetaCubeX/mihomo/releases/download/v1.19.35/mihomo-linux-amd64-compatible-v1.19.35.gz">y</a>',
      `<clipboard-copy value="sha256:${'c'.repeat(64)}"></clipboard-copy>`,
    ].join('\n');
    const fetchImpl = (async (url: string | URL) => {
      const u = String(url);
      if (u.includes('api.github.com')) return new Response('{"message":"rate limit"}', { status: 403 });
      if (u.endsWith('/releases/latest')) {
        return new Response('', { status: 302, headers: { location: 'https://github.com/MetaCubeX/mihomo/releases/tag/v1.19.35' } });
      }
      if (u.includes('expanded_assets')) return new Response(html, { status: 200 });
      throw new Error('unexpected ' + u);
    }) as unknown as typeof fetch;
    const km = new KernelManager({ root: path.join(tmpRoot, 'data'), fetchImpl, reuseSystem: false });
    const r = await km.checkUpdate();
    expect(r.latest).toBe('1.19.35');
    expect(r.url).toContain('mihomo-linux-amd64-v1.19.35.gz');
    expect(r.sha256).toBe(digest);
    expect(r.hasUpdate).toBe(true);
  });

  it('已是最新时 hasUpdate=false', async () => {
    const latest = 'v1.19.33';
    const fetchImpl = (async (url: string | URL) => {
      const u = String(url);
      if (u.endsWith('/releases/latest')) return okFetchJson({ tag_name: latest });
      if (u.includes('/releases/tags/')) {
        return okFetchJson({ assets: [{ name: 'mihomo-linux-amd64-v1.19.33.gz', browser_download_url: 'https://dl/x.gz' }] });
      }
      throw new Error('unexpected ' + u);
    }) as unknown as typeof fetch;
    const km = new KernelManager({
      root: path.join(tmpRoot, 'data'),
      fetchImpl,
      reuseSystem: false,
      customPath: fakeKernel(tmpRoot, 'cur', '1.19.33'),
    });
    const r = await km.checkUpdate();
    expect(r.hasUpdate).toBe(false);
  });

  it('找不到对应资产时抛错', async () => {
    const fetchImpl = (async (url: string | URL) => {
      const u = String(url);
      if (u.endsWith('/releases/latest')) return okFetchJson({ tag_name: 'v2.0.0' });
      if (u.includes('/releases/tags/')) return okFetchJson({ assets: [{ name: 'mihomo-windows-amd64.zip', browser_download_url: 'x' }] });
      throw new Error('unexpected ' + u);
    }) as unknown as typeof fetch;
    const km = new KernelManager({ root: path.join(tmpRoot, 'data'), fetchImpl, reuseSystem: false });
    await expect(km.checkUpdate()).rejects.toThrow('找不到适用于本机的内核资产');
  });
});

describe('download / verify / install / rollback', () => {
  it('下载 gz 并解压到可执行文件', async () => {
    const data = path.join(tmpRoot, 'data');
    const payload = Buffer.from(fakeKernel(tmpRoot, 'src-kernel', '1.19.35'));
    const gz = zlib.gzipSync(payload);
    const fetchImpl = (async () => new Response(gz, { status: 200 })) as unknown as typeof fetch;
    const km = new KernelManager({ root: data, fetchImpl, reuseSystem: false });
    const dst = path.join(data, 'download', 'k.gz');
    const { bytes } = await km.download('https://dl/k.gz', dst);
    expect(bytes).toBe(gz.length);
    const extracted = path.join(data, 'download', 'k');
    await KernelManager.gunzipFile(dst, extracted);
    const info = await km.install(extracted);
    expect(info.version).toBe('1.19.35');
    expect(info.managed).toBe(true);
    expect(fs.statSync(managedKernelPath(data)).mode & 0o111).toBeTruthy();
  });

  it('verify 校验 sha256', async () => {
    const f = fakeKernel(tmpRoot, 'k', '1.19.35');
    const km = new KernelManager({ root: path.join(tmpRoot, 'data'), reuseSystem: false });
    const info = await km.current();
    expect(info).toBeNull();
    const f2 = path.join(tmpRoot, 'plain');
    fs.writeFileSync(f2, 'hello');
    const { createHash } = await import('node:crypto');
    const sha = createHash('sha256').update('hello').digest('hex');
    expect(await km.verify(f2, sha)).toBe(true);
    expect(await km.verify(f2, '0'.repeat(64))).toBe(false);
    expect(await km.verify(f2, '')).toBe(false);
    void f;
  });

  it('install 保留 .bak，rollback 能还原上一版', async () => {
    const data = path.join(tmpRoot, 'data');
    const v1 = fakeKernel(tmpRoot, 'v1', '1.19.33');
    const v2 = fakeKernel(tmpRoot, 'v2', '1.19.35');
    const km = new KernelManager({ root: data, reuseSystem: false });
    const afterV1 = await km.install(v1);
    expect(afterV1.version).toBe('1.19.33');
    expect(km.hasBackup()).toBe(false);
    const afterV2 = await km.install(v2);
    expect(afterV2.version).toBe('1.19.35');
    expect(afterV2.backupVersion).toBe('1.19.33');
    expect(km.hasBackup()).toBe(true);
    const rolled = await km.rollback();
    expect(rolled.version).toBe('1.19.33');
    // 回滚后 .bak 依然是旧版（可再次回滚/不变）
    expect(rolled.backupVersion).toBe('1.19.33');
  });

  it('install 拒绝无法执行的文件且不破坏现有内核', async () => {
    const data = path.join(tmpRoot, 'data');
    const v1 = fakeKernel(tmpRoot, 'v1', '1.19.33');
    const bad = path.join(tmpRoot, 'bad');
    fs.writeFileSync(bad, 'not a binary', { mode: 0o755 });
    const km = new KernelManager({ root: data, reuseSystem: false });
    await km.install(v1);
    await expect(km.install(bad)).rejects.toThrow('无法执行');
    expect((await km.current())!.version).toBe('1.19.33');
    expect(fs.existsSync(managedKernelPath(data))).toBe(true);
  });

  it('没有 .bak 时 rollback 抛错', async () => {
    const km = new KernelManager({ root: path.join(tmpRoot, 'data'), reuseSystem: false });
    await expect(km.rollback()).rejects.toThrow('没有可回滚的备份');
    expect(kernelDir(tmpRoot)).toBe(path.join(tmpRoot, 'kernel'));
  });
});
