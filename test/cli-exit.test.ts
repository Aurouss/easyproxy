import { describe, it, expect, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const CLI = path.join(ROOT, 'src', 'cli.ts');
const TSX = path.join(ROOT, 'node_modules', '.bin', 'tsx');

let tmpHome: string | null = null;

function makeHome(): string {
  tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'easyproxy-cli-exit-'));
  return tmpHome;
}

afterEach(() => {
  if (tmpHome) {
    fs.rmSync(tmpHome, { recursive: true, force: true });
    tmpHome = null;
  }
});

function run(args: string[], home: string) {
  return spawnSync(TSX, [CLI, ...args, '--home', home], { encoding: 'utf8', timeout: 20000 });
}

describe('CLI 退出码与 --json 错误语义', () => {
  it('profile add 不存在文件：--json 输出 error 且退出码非 0', () => {
    const home = makeHome();
    const r = run(['profile', 'add', path.join(home, 'nope.yaml'), '--json'], home);
    expect(r.status).toBe(1);
    expect(JSON.parse(r.stdout)).toHaveProperty('error');
  });

  it('kernel rollback 无备份：--json 输出 error 且退出码非 0', () => {
    const home = makeHome();
    const r = run(['kernel', 'rollback', '--json'], home);
    expect(r.status).toBe(1);
    expect(JSON.parse(r.stdout)).toHaveProperty('error');
  });

  it('profile add 本地文件成功：--json 输出 ok 且退出码 0', () => {
    const home = makeHome();
    const yaml = path.join(home, 'local.yaml');
    fs.writeFileSync(
      yaml,
      'proxies:\n  - name: x\n    type: socks5\n    server: 127.0.0.1\n    port: 1\nproxy-groups:\n  - name: 测试组\n    type: select\n    proxies: [x, DIRECT]\nrules:\n  - MATCH,测试组\n',
    );
    const r = run(['profile', 'add', yaml, '--name', '本地', '--json'], home);
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ ok: true, name: '本地' });
  });

  it('service status --json 在无 systemd 单元时仍输出合法 JSON', () => {
    const home = makeHome();
    const r = run(['service', 'status', '--service', 'likely-nonexistent-easyproxy-unit', '--json'], home);
    expect(() => JSON.parse(r.stdout)).not.toThrow();
  });

  it('非法 mode：退出码非 0', () => {
    const home = makeHome();
    const r = run(['mode', 'bogus'], home);
    expect(r.status).toBe(1);
  });

  it('schedule boot-sync 渲染开机同步 unit（oneshot + sync-verge --restart）', () => {
    const home = makeHome();
    const r = run(['schedule', 'boot-sync', '--json'], home);
    expect(r.status).toBe(0);
    const j = JSON.parse(r.stdout);
    expect(j.name).toBe('easyproxy-boot-sync');
    expect(j.unit).toContain('Type=oneshot');
    expect(j.unit).toContain('ExecStart=/usr/local/bin/easyeproxy config sync-verge --restart --service mihomo');
    expect(j.unit).toContain('WantedBy=multi-user.target');
    expect(j.unit).toContain('After=network-online.target');
  });

  it('schedule boot-sync 支持自定义 name/service/bin 并写入 --write 目录', () => {
    const home = makeHome();
    const outDir = path.join(home, 'units');
    const r = run(
      ['schedule', 'boot-sync', '--name', 'my-sync', '--service', 'mihomo-x', '--bin', '/bin/foo', '--write', outDir, '--json'],
      home,
    );
    expect(r.status).toBe(0);
    const unit = fs.readFileSync(path.join(outDir, 'my-sync.service'), 'utf8');
    expect(unit).toContain('ExecStart=/bin/foo config sync-verge --restart --service mihomo-x');
    expect(unit).toContain('WantedBy=multi-user.target');
  });
});
