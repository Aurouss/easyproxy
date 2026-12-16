import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import { systemDir } from './paths.js';

const execFileAsync = promisify(execFile);

export const KERNEL_CANDIDATES = [
  '/usr/bin/mihomo',
  '/usr/local/bin/mihomo',
  '/usr/bin/verge-mihomo',
  '/usr/bin/verge-mihomo-alpha',
];

/** 仓库内置内核（vendor/kernel/mihomo），与 KernelManager 的 bundledKernelPath 对应。 */
function bundledCandidate(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '..', '..', 'vendor', 'kernel', 'mihomo');
}

/** 解析可用的 mihomo 二进制路径。 */
export function findKernelBinary(explicit?: string): string | null {
  const list = explicit ? [explicit, ...KERNEL_CANDIDATES, bundledCandidate()] : [...KERNEL_CANDIDATES, bundledCandidate()];
  for (const p of list) {
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch {
      /* continue */
    }
  }
  return null;
}

export interface ValidateResult {
  ok: boolean;
  output: string;
}

/**
 * 校验运行配置：把配置写到临时文件，调用 `mihomo -d <systemDir> -f <file> -t`。
 * 不改动系统目录中的现有配置。
 */
export async function validateConfig(
  configText: string,
  opts: { kernelBinary?: string; dataDir?: string; timeoutMs?: number } = {},
): Promise<ValidateResult> {
  const bin = findKernelBinary(opts.kernelBinary);
  if (!bin) {
    return { ok: false, output: '找不到 mihomo 内核二进制（mihomo / verge-mihomo）' };
  }
  const dataDir = opts.dataDir ?? systemDir();
  const tmpFile = path.join(fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'easyproxy-validate-')), 'config.yaml');
  fs.writeFileSync(tmpFile, configText, 'utf8');
  try {
    const { stdout, stderr } = await execFileAsync(bin, ['-d', dataDir, '-f', tmpFile, '-t'], {
      timeout: opts.timeoutMs ?? 8000,
    });
    return { ok: true, output: (stdout + stderr).trim() };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    const output = [e.stdout, e.stderr, e.message].filter(Boolean).join('\n').trim();
    return { ok: /test is successful/i.test(output), output };
  } finally {
    try {
      fs.rmSync(path.dirname(tmpFile), { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}
