import { describe, it, expect, vi } from 'vitest';
import {
  ServiceManager,
  renderUnit,
  parseSsOutput,
  detectPortConflicts,
  formatPortConflict,
  type ExecFn,
  type ExecResult,
} from '../src/core/service.js';

function makeExec(handler: (cmd: string, args: string[]) => ExecResult): ExecFn & ReturnType<typeof vi.fn> {
  return vi.fn(async (cmd: string, args: string[]) => handler(cmd, args)) as unknown as ExecFn &
    ReturnType<typeof vi.fn>;
}

describe('renderUnit', () => {
  it('生成 root + TUN 能力集的 systemd 单元', () => {
    const unit = renderUnit({ execStart: '/usr/bin/verge-mihomo -d /etc/mihomo -f /etc/mihomo/config.yaml' });
    expect(unit).toContain('ExecStart=/usr/bin/verge-mihomo -d /etc/mihomo -f /etc/mihomo/config.yaml');
    expect(unit).toContain('ExecReload=/bin/kill -HUP $MAINPID');
    expect(unit).toContain('Restart=on-failure');
    expect(unit).toContain('CapabilityBoundingSet=CAP_NET_ADMIN CAP_NET_BIND_SERVICE CAP_NET_RAW CAP_SYS_TIME');
    expect(unit).toContain('AmbientCapabilities=CAP_NET_ADMIN CAP_NET_BIND_SERVICE CAP_NET_RAW');
    expect(unit).toContain('WantedBy=multi-user.target');
  });

  it('支持自定义 reloadSignal 与 workDir', () => {
    const unit = renderUnit({ execStart: '/bin/mihomo', reloadSignal: 'TERM', workDir: '/etc/mihomo' });
    expect(unit).toContain('ExecReload=/bin/kill -TERM $MAINPID');
    expect(unit).toContain('WorkingDirectory=/etc/mihomo');
  });
});

describe('ServiceManager', () => {
  it('解析 systemctl show 输出为状态', async () => {
    const exec = makeExec((_cmd, args) => {
      if (args[0] === 'show') {
        return {
          code: 0,
          stdout: [
            'LoadState=loaded',
            'ActiveState=active',
            'SubState=running',
            'MainPID=1234',
            'ExecStart={ path=/usr/bin/verge-mihomo ; argv[]=/usr/bin/verge-mihomo -d /etc/mihomo ; ignore_errors=no }',
          ].join('\n'),
          stderr: '',
        };
      }
      if (args[0] === 'is-enabled') return { code: 0, stdout: 'enabled\n', stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    });
    const sm = new ServiceManager({ exec });
    const st = await sm.status();
    expect(st.activeState).toBe('active');
    expect(st.subState).toBe('running');
    expect(st.enabled).toBe(true);
    expect(st.mainPid).toBe(1234);
    expect(st.execStart).toBe('/usr/bin/verge-mihomo');
    expect(st.recentLogs).toBeUndefined();
  });

  it('inactive 时附带最近日志', async () => {
    const exec = makeExec((cmd, args) => {
      if (args[0] === 'show') {
        return { code: 0, stdout: 'LoadState=loaded\nActiveState=inactive\nSubState=dead\nMainPID=0\n', stderr: '' };
      }
      if (args[0] === 'is-enabled') return { code: 1, stdout: 'disabled\n', stderr: '' };
      if (cmd === 'journalctl') return { code: 0, stdout: 'level=warning msg="connection refused"\n', stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    });
    const sm = new ServiceManager({ exec });
    const st = await sm.status();
    expect(st.activeState).toBe('inactive');
    expect(st.enabled).toBe(false);
    expect(st.mainPid).toBeUndefined();
    expect(st.recentLogs).toContain('connection refused');
  });

  it('start/stop/restart/reload/enable/disable/daemonReload 调用正确参数', async () => {
    const calls: string[][] = [];
    const exec = makeExec((cmd, args) => {
      calls.push([cmd, ...args]);
      return { code: 0, stdout: '', stderr: '' };
    });
    const sm = new ServiceManager({ exec });
    await sm.start();
    await sm.stop();
    await sm.restart();
    await sm.reload();
    await sm.enable();
    await sm.disable();
    await sm.daemonReload();
    expect(calls).toEqual([
      ['systemctl', 'start', 'mihomo'],
      ['systemctl', 'stop', 'mihomo'],
      ['systemctl', 'restart', 'mihomo'],
      ['systemctl', 'reload', 'mihomo'],
      ['systemctl', 'enable', 'mihomo'],
      ['systemctl', 'disable', 'mihomo'],
      ['systemctl', 'daemon-reload'],
    ]);
  });

  it('sudo 模式前置 sudo', async () => {
    const calls: string[][] = [];
    const exec = makeExec((cmd, args) => {
      calls.push([cmd, ...args]);
      return { code: 0, stdout: 'multi-user.target\n', stderr: '' };
    });
    const sm = new ServiceManager({ exec, sudo: true });
    expect(await sm.defaultTarget()).toBe('multi-user.target');
    expect(calls[0]).toEqual(['sudo', 'systemctl', 'get-default']);
  });

  it('命令失败抛出带 stderr 的错误', async () => {
    const exec = makeExec(() => ({ code: 5, stdout: '', stderr: 'Unit mihomo.service not found.' }));
    const sm = new ServiceManager({ exec });
    await expect(sm.restart()).rejects.toThrow('Unit mihomo.service not found.');
  });

  it('show 查询到 not-found 时返回 unknown', async () => {
    const exec = makeExec((_cmd, args) => {
      if (args[0] === 'show') return { code: 0, stdout: 'LoadState=not-found\nActiveState=inactive\nSubState=dead\nMainPID=0\n', stderr: '' };
      if (args[0] === 'is-enabled') return { code: 1, stdout: 'not-found\n', stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    });
    const sm = new ServiceManager({ exec });
    const st = await sm.status();
    expect(st.activeState).toBe('unknown');
    expect(st.enabled).toBe(false);
  });
});

describe('端口冲突检测', () => {
  const ssOut = [
    'State  Recv-Q Send-Q Local Address:Port Peer Address:Port',
    'LISTEN 0      4096   127.0.0.1:7897    0.0.0.0:*    users:(("verge-mihomo",pid=8489,fd=6))',
    'LISTEN 0      4096   [::]:7900          [::]:*       users:(("mihomo",pid=1234,fd=9))',
    'LISTEN 0      128    0.0.0.0:22         0.0.0.0:*    users:(("sshd",pid=600,fd=3))',
  ].join('\n');

  it('parseSsOutput 解析监听项（含进程名/pid）', () => {
    const entries = parseSsOutput(ssOut);
    expect(entries).toHaveLength(3);
    expect(entries[0]).toEqual({ port: 7897, address: '127.0.0.1:7897', process: 'verge-mihomo', pid: 8489 });
    expect(entries[1]).toMatchObject({ port: 7900, process: 'mihomo', pid: 1234 });
  });

  it('无进程列时也能解析端口', () => {
    const entries = parseSsOutput('LISTEN 0 4096 127.0.0.1:7897 0.0.0.0:*\n');
    expect(entries).toHaveLength(1);
    expect(entries[0]!.port).toBe(7897);
    expect(entries[0]!.pid).toBeUndefined();
  });

  it('检出被占用的 mixed-port', async () => {
    const exec = makeExec(() => ({ code: 0, stdout: ssOut, stderr: '' }));
    const conflicts = await detectPortConflicts([7897, 7900, 7891], { exec });
    expect(conflicts).toHaveLength(2);
    expect(conflicts[0]).toEqual({ port: 7897, occupiedBy: 'verge-mihomo (pid 8489)' });
    expect(conflicts[1]).toEqual({ port: 7900, occupiedBy: 'mihomo (pid 1234)' });
  });

  it('excludePids 排除自己的进程', async () => {
    const exec = makeExec(() => ({ code: 0, stdout: ssOut, stderr: '' }));
    const conflicts = await detectPortConflicts([7897, 7900], { exec, excludePids: [8489] });
    expect(conflicts.map((c) => c.port)).toEqual([7900]);
  });

  it('ss 不可用时报错', async () => {
    const exec = makeExec(() => ({ code: 127, stdout: '', stderr: 'ss: not found' }));
    await expect(detectPortConflicts([7897], { exec })).rejects.toThrow('端口检测失败');
  });

  it('formatPortConflict 输出可操作提示', () => {
    expect(formatPortConflict({ port: 7897, occupiedBy: 'verge-mihomo (pid 8489)' })).toBe(
      '端口 7897 已被占用（verge-mihomo (pid 8489)）：请先停掉占用进程，或在设置里改 mixed-port',
    );
    expect(formatPortConflict({ port: 7897 })).toContain('端口 7897 已被占用');
  });
});
