import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { appDataDir } from './paths.js';
import { KERNEL_CANDIDATES } from './validate.js';

const execFileAsync = promisify(execFile);

export interface KernelInfo {
  version: string;
  meta: boolean;
  /** 二进制绝对路径 */
  path: string;
  size?: number;
  sha256?: string;
  /** 是否从 easyProxy 自维护目录（~/.local/share/easyProxy/kernel）解析 */
  managed: boolean;
  /** 是否来自仓库内置内核（vendor/kernel/mihomo） */
  bundled?: boolean;
  /** 若有 .bak 备份，其版本 */
  backupVersion?: string;
}

export type KernelSource = 'releases' | 'alpha';

export interface KernelRelease {
  version: string;
  url: string;
  sha256?: string;
  /** 发布页 URL */
  pageUrl?: string;
}

export interface KernelAsset {
  filename: string;
  assetUrl: string;
  sha256?: string;
}

const RELEASES_REPO = 'MetaCubeX/mihomo';

/** 内核自维护目录：~/.local/share/easyProxy/kernel/，内含 mihomo / mihomo.bak / releases 缓存。 */
export function kernelDir(root?: string): string {
  return path.join(root ?? appDataDir(), 'kernel');
}

export function managedKernelPath(root?: string, variant: 'gz' | 'compatible' = 'gz'): string {
  // 自维护目录固定文件名：mihomo（带 gvisor）或 mihomo-compatible
  return path.join(kernelDir(root), variant === 'compatible' ? 'mihomo-compatible' : 'mihomo');
}

/**
 * 仓库内置内核路径：`<repo>/vendor/kernel/mihomo`（linux-amd64，带 gvisor）。
 * 源码运行时从 src/core/kernel.ts 向上两级；编译产物 dist/core/kernel.js 同样向上两级。
 */
export function bundledKernelPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '..', '..', 'vendor', 'kernel', 'mihomo');
}

/** 解析版本号 vX.Y.Z → 可比较的数组，支持 -alpha.N / 前缀。 */
export function parseVersion(v: string): number[] {
  const cleaned = v.trim().replace(/^v/i, '');
  const base = cleaned.split(/[-+]/)[0] ?? '';
  const nums = base.split('.').map((n) => Number.parseInt(n, 10));
  while (nums.length < 3) nums.push(0);
  return nums.map((n) => (Number.isFinite(n) ? n : 0));
}

/** 版本比较：a > b 返回 1，a < b 返回 -1，相等返回 0。 */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

/** 执行 `<bin> -v` 解析版本与元内核标记。 */
export async function readKernelVersion(bin: string): Promise<{ version: string; meta: boolean } | null> {
  try {
    const { stdout } = await execFileAsync(bin, ['-v'], { timeout: 4000 });
    const m = /v?(\d+\.\d+\.\d+[\w.-]*)/.exec(stdout);
    if (!m) return null;
    return { version: m[1]!, meta: /meta/i.test(stdout) };
  } catch {
    return null;
  }
}

export async function fileSha256(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('data', (c) => hash.update(c));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

export interface KernelManagerOptions {
  /** easyProxy 数据根目录（默认 appDataDir()） */
  root?: string;
  /** 自定义内核路径（最高优先级） */
  customPath?: string;
  /** 允许复用系统已有 verge-mihomo / mihomo（默认 true） */
  reuseSystem?: boolean;
  /** 允许使用仓库内置内核 vendor/kernel/mihomo（默认 true） */
  useBundled?: boolean;
  /** 覆盖内置内核路径（便于测试注入） */
  bundledPath?: string;
  /** HTTP fetch 实现（便于测试注入） */
  fetchImpl?: typeof fetch;
  /** 覆盖候选二进制路径（便于测试注入） */
  candidates?: string[];
}

/**
 * 内核管理：定位/版本/检查更新/下载/校验/安装/回滚。
 * 安装与回滚默认写入自维护目录（用户可写），不直接动 /etc 下的系统二进制。
 */
export class KernelManager {
  readonly root: string;
  private readonly customPath?: string;
  private readonly reuseSystem: boolean;
  private readonly useBundled: boolean;
  private readonly bundledPath?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly candidates: string[];

  constructor(opts: KernelManagerOptions = {}) {
    this.root = opts.root ?? appDataDir();
    this.customPath = opts.customPath;
    this.reuseSystem = opts.reuseSystem ?? true;
    this.useBundled = opts.useBundled ?? true;
    this.bundledPath = opts.bundledPath;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.candidates = opts.candidates ?? KERNEL_CANDIDATES;
  }

  /** 候选路径按优先级排列：自定义 > 自维护目录 > 系统候选 > 仓库内置内核。 */
  private candidateList(): Array<{ path: string; managed: boolean; bundled: boolean }> {
    const list: Array<{ path: string; managed: boolean; bundled: boolean }> = [];
    if (this.customPath) list.push({ path: this.customPath, managed: false, bundled: false });
    list.push({ path: managedKernelPath(this.root, 'gz'), managed: true, bundled: false });
    list.push({ path: managedKernelPath(this.root, 'compatible'), managed: true, bundled: false });
    if (this.reuseSystem) {
      for (const p of this.candidates) list.push({ path: p, managed: false, bundled: false });
    }
    if (this.useBundled) {
      list.push({ path: this.bundledPath ?? bundledKernelPath(), managed: false, bundled: true });
    }
    return list;
  }

  /** 内置内核是否可用（存在且可执行）。 */
  bundledAvailable(): boolean {
    const p = this.bundledPath ?? bundledKernelPath();
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }

  /** 定位可用内核二进制。 */
  resolve(): string | null {
    for (const c of this.candidateList()) {
      try {
        fs.accessSync(c.path, fs.constants.X_OK);
        return c.path;
      } catch {
        /* continue */
      }
    }
    return null;
  }

  /** 当前内核信息（版本/路径/大小/hash/备份版本）。 */
  async current(): Promise<KernelInfo | null> {
    const bin = this.resolve();
    if (!bin) return null;
    const ver = await readKernelVersion(bin);
    if (!ver) return null;
    const managed = bin === managedKernelPath(this.root, 'gz') || bin === managedKernelPath(this.root, 'compatible');
    const bundled = bin === (this.bundledPath ?? bundledKernelPath());
    const info: KernelInfo = { version: ver.version, meta: ver.meta, path: bin, managed, bundled };
    try {
      const st = fs.statSync(bin);
      info.size = st.size;
    } catch {
      /* ignore */
    }
    try {
      info.sha256 = await fileSha256(bin);
    } catch {
      /* ignore */
    }
    const bak = `${managedKernelPath(this.root, 'gz')}.bak`;
    if (fs.existsSync(bak)) {
      const bakVer = await readKernelVersion(bak);
      if (bakVer) info.backupVersion = bakVer.version;
    }
    return info;
  }

  // ---- GitHub 发布查询 ----

  /** 从 releases 重定向页面兜底获取最新 tag（绕过 API 限流）。 */
  private async latestTagViaRedirect(source: KernelSource): Promise<string | null> {
    const url = `https://github.com/${RELEASES_REPO}/releases/latest`;
    try {
      const res = await this.fetchImpl(url, { redirect: 'manual', headers: { 'User-Agent': 'easyProxy' } });
      const loc = res.headers.get('location') ?? '';
      const m = /\/releases\/tag\/(.+)$/.exec(loc);
      if (m) return decodeURIComponent(m[1]!);
    } catch {
      /* ignore */
    }
    void source;
    return null;
  }

  /** 获取某个 tag 下的 linux-amd64 资产列表（含 sha256，来自 expanded_assets 页面）。 */
  async listAssets(tag: string): Promise<KernelAsset[]> {
    const url = `https://github.com/${RELEASES_REPO}/releases/expanded_assets/${encodeURIComponent(tag)}`;
    const res = await this.fetchImpl(url, { headers: { 'User-Agent': 'easyProxy' } });
    if (!res.ok) throw new Error(`拉取发布资产失败: HTTP ${res.status}`);
    const html = await res.text();
    const assets: KernelAsset[] = [];
    // 页面按资产顺序成对出现：`sha256:<hex>`（copy 按钮 aria-label 中含 filename）与下载 href
    const re = /sha256:([0-9a-f]{64})/g;
    const hrefRe = /href="(\/MetaCubeX\/mihomo\/releases\/download\/[^"]+)"/g;
    const hrefs = [...html.matchAll(hrefRe)].map((m) => ({ href: m[1]!, idx: m.index ?? 0 }));
    // 收集每个摘要及其所在位置，按位置顺序与 href 交错配对（每张卡片先摘要后 href）
    const digestHits = [...html.matchAll(re)].map((m) => ({ sha: m[1]!, idx: m.index ?? 0 }));
    for (const h of hrefs) {
      const filename = decodeURIComponent(h.href.split('/').pop() ?? '');
      // 同一卡片内摘要出现在 href 之后：取 href 之后最近的摘要
      let digest: string | undefined;
      for (const d of digestHits) {
        if (d.idx > h.idx) {
          digest = d.sha;
          break;
        }
      }
      assets.push({ filename, assetUrl: `https://github.com${h.href}`, sha256: digest });
    }
    return assets;
  }

  /** 为指定版本选择适配本机架构的资产（默认带 gvisor 的 linux-amd64 .gz）。 */
  static pickAsset(assets: KernelAsset[], version: string): KernelAsset | null {
    const candidates = [
      `mihomo-linux-amd64-v${version}.gz`,
      `mihomo-linux-amd64-compatible-v${version}.gz`,
    ];
    for (const name of candidates) {
      const hit = assets.find((a) => a.filename === name);
      if (hit) return hit;
    }
    return null;
  }

  /**
   * 检查更新：比对本地版本与 GitHub Releases 最新版本。
   * 先试 API，限流/失败则走 releases 页面重定向兜底。
   */
  async checkUpdate(
    source: KernelSource = 'releases',
  ): Promise<{ current: string | null; latest: string; url: string; sha256?: string; hasUpdate: boolean }> {
    let tag: string | null = null;
    let assets: KernelAsset[] | null = null;
    try {
      const apiUrl =
        source === 'alpha'
          ? `https://api.github.com/repos/${RELEASES_REPO}/releases?per_page=20`
          : `https://api.github.com/repos/${RELEASES_REPO}/releases/latest`;
      const res = await this.fetchImpl(apiUrl, { headers: { 'User-Agent': 'easyProxy', Accept: 'application/vnd.github+json' } });
      if (res.ok) {
        const json = (await res.json()) as unknown;
        if (source === 'alpha') {
          const list = Array.isArray(json) ? json : [];
          const firstWithTag = list.find((r) => (r as { tag_name?: string }).tag_name);
          tag = (firstWithTag as { tag_name?: string } | undefined)?.tag_name ?? null;
        } else {
          tag = (json as { tag_name?: string }).tag_name ?? null;
        }
        if (tag) {
          const relUrl = `https://api.github.com/repos/${RELEASES_REPO}/releases/tags/${encodeURIComponent(tag)}`;
          const relRes = await this.fetchImpl(relUrl, { headers: { 'User-Agent': 'easyProxy', Accept: 'application/vnd.github+json' } });
          if (relRes.ok) {
            const rel = (await relRes.json()) as { assets?: Array<{ name: string; browser_download_url: string; digest?: string }> };
            assets =
              (rel.assets ?? []).map((a) => ({
                filename: a.name,
                assetUrl: a.browser_download_url,
                sha256: a.digest?.replace(/^sha256:/, ''),
              })) ?? null;
          }
        }
      }
    } catch {
      /* 走兜底 */
    }
    if (!tag) tag = await this.latestTagViaRedirect(source);
    if (!tag) throw new Error('无法获取最新内核版本（GitHub API 限流且兜底失败）');
    const version = tag.replace(/^v/i, '');
    if (!assets) assets = await this.listAssets(tag);
    const asset = KernelManager.pickAsset(assets, version);
    if (!asset) throw new Error(`找不到适用于本机的内核资产: v${version}`);
    const cur = await this.current();
    const hasUpdate = cur ? compareVersions(version, cur.version) > 0 : true;
    return { current: cur?.version ?? null, latest: version, url: asset.assetUrl, sha256: asset.sha256, hasUpdate };
  }

  /** 下载内核压缩包到指定路径（跟随重定向）。 */
  async download(url: string, dest: string): Promise<{ bytes: number }> {
    const res = await this.fetchImpl(url, { headers: { 'User-Agent': 'easyProxy' }, redirect: 'follow' });
    if (!res.ok) throw new Error(`内核下载失败: HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, buf);
    return { bytes: buf.length };
  }

  /** 校验文件 SHA256。 */
  async verify(file: string, sha256: string): Promise<boolean> {
    if (!sha256) return false;
    const actual = await fileSha256(file);
    return actual.toLowerCase() === sha256.toLowerCase();
  }

  /** 解压 .gz 到目标文件（Node 内置 zlib）。 */
  static async gunzipFile(gzPath: string, dest: string): Promise<void> {
    const zlib = await import('node:zlib');
    const { promisify: p } = await import('node:util');
    const gunzip = p(zlib.gunzip);
    const buf = await fs.promises.readFile(gzPath);
    const out = await gunzip(buf);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, out, { mode: 0o755 });
  }

  /**
   * 安装：把已下载并校验的内核安装到自维护目录，旧文件保留为 .bak。
   * 返回安装后的版本信息。
   */
  async install(file: string): Promise<KernelInfo> {
    const target = managedKernelPath(this.root, 'gz');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (fs.existsSync(target)) {
      fs.copyFileSync(target, `${target}.bak`);
    }
    // 先写临时文件并校验可执行，成功后才原子替换目标，避免失败时丢失旧内核
    const tmp = `${target}.tmp-${process.pid}`;
    fs.copyFileSync(file, tmp);
    fs.chmodSync(tmp, 0o755);
    const ver = await readKernelVersion(tmp);
    if (!ver) {
      fs.rmSync(tmp, { force: true });
      throw new Error('安装的内核无法执行（-v 失败），已保留原二进制');
    }
    fs.renameSync(tmp, target);
    const info = await this.current();
    if (!info) throw new Error('安装后无法读取内核信息');
    return info;
  }

  /** 回滚：用 .bak 恢复上一版。 */
  async rollback(): Promise<KernelInfo> {
    const target = managedKernelPath(this.root, 'gz');
    const bak = `${target}.bak`;
    if (!fs.existsSync(bak)) throw new Error('没有可回滚的备份（.bak 不存在）');
    const tmp = `${target}.rollback-${process.pid}`;
    fs.copyFileSync(bak, tmp);
    fs.chmodSync(tmp, 0o755);
    const ver = await readKernelVersion(tmp);
    if (!ver) throw new Error('备份二进制无法执行（-v 失败）');
    fs.renameSync(tmp, target);
    const info = await this.current();
    if (!info) throw new Error('回滚后无法读取内核信息');
    return info;
  }

  /**
   * 安装仓库内置内核（vendor/kernel/mihomo）到自维护目录，旧内核保留为 .bak。
   * 用于新机器首次使用或 `easyeproxy install` 后自动适配内置内核。
   */
  async installBundled(): Promise<KernelInfo> {
    const src = this.bundledPath ?? bundledKernelPath();
    if (!fs.existsSync(src)) throw new Error(`找不到内置内核: ${src}`);
    return this.install(src);
  }

  /** 是否有 .bak 备份。 */
  hasBackup(): boolean {
    return fs.existsSync(`${managedKernelPath(this.root, 'gz')}.bak`);
  }
}
