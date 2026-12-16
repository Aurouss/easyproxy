#!/usr/bin/env node
// 安装后自动适配仓库内置 mihomo 内核：
// 若自维护目录（~/.local/share/easyProxy/kernel/mihomo）还不存在，就把 vendor/kernel/mihomo 安装过去。
// 已有内核时不覆盖（保留用户当前版本），失败不阻塞 npm install。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function managedPath() {
  const root = process.env.EASYPROXY_HOME && process.env.EASYPROXY_HOME.trim()
    ? path.resolve(process.env.EASYPROXY_HOME.trim())
    : path.join(os.homedir(), '.local', 'share', 'easyProxy');
  return path.join(root, 'kernel', 'mihomo');
}

function bundledPath() {
  // 本脚本位于 <pkg>/scripts/postinstall.js，内置内核在 <pkg>/vendor/kernel/mihomo
  return path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'vendor', 'kernel', 'mihomo');
}

try {
  const bundled = bundledPath();
  const target = managedPath();
  if (!fs.existsSync(bundled)) {
    process.exit(0);
  }
  if (fs.existsSync(target)) {
    process.exit(0);
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.install-${process.pid}`;
  fs.copyFileSync(bundled, tmp);
  fs.chmodSync(tmp, 0o755);
  fs.renameSync(tmp, target);
  console.log('easyProxy: 已自动安装内置 mihomo 内核 -> ' + target);
} catch (err) {
  console.warn('easyProxy: 自动安装内置内核失败（不影响安装）: ' + (err && err.message ? err.message : err));
}
