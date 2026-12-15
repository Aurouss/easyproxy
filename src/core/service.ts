import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const DEFAULT_SERVICE_NAME = 'mihomo';

export type ActiveState = 'active' | 'inactive' | 'failed' | 'activating' | 'deactivating' | 'unknown';

export interface ServiceStatus {
  name: string;
  activeState: ActiveState;
  subState: string;
  /** 是否已 enable（开机自启） */
  enabled: boolean;
  mainPid?: number;
  /** ExecStart 的命令行（从 unit 解析） */
  execStart?: string;
  /** 最近的日志行（失败时用于提示） */
  recentLogs?: string;
}

export interface UnitOptions {
  serviceName?: string;
  execStart: string;
  workDir?: string;
  /** 重新加载配置时发送的信号，默认 HUP */
  reloadSignal?: string;
}

/** 生成 systemd 单元（root + TUN 能力集；与现有 /etc/systemd/system/mihomo.service 对齐）。 */
export function renderUnit(opts: UnitOptions): string {
  const reload = opts.reloadSignal ?? 'HUP';
  const lines = [
    '[Unit]',
    'Description=mihomo Meta proxy core (easyProxy)',
    'Documentation=https://wiki.metacubex.one',
    'After=network-online.target nss-lookup.target',
    'Wants=network-online.target',
    'StartLimitIntervalSec=0',
    '',
    '[Service]',
    'Type=simple',
    `ExecStart=${opts.execStart}`,
    `ExecReload=/bin/kill -${reload} $MAINPID`,
  ];
  if (opts.workDir) lines.push(`WorkingDirectory=${opts.workDir}`);
  lines.push(
    'Restart=on-failure',
    'RestartSec=3',
    'LimitNOFILE=1048576',
    'CapabilityBoundingSet=CAP_NET_ADMIN CAP_NET_BIND_SERVICE CAP_NET_RAW CAP_SYS_TIME',
    'AmbientCapabilities=CAP_NET_ADMIN CAP_NET_BIND_SERVICE CAP_NET_RAW',
    '',
    '[Install]',
    'WantedBy=multi-user.target',
    '',
  );
  return lines.join('\n');
}

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** 可注入的命令执行器（便于测试）。默认是真实的 systemctl 调用。 */
export type ExecFn = (cmd: string, args: string[]) => Promise<ExecResult>;

const defaultExec: ExecFn = async (cmd, args) => {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, { timeout: 10000 });
    return { code: 0, stdout: String(stdout), stderr: String(stderr) };
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string };
    return { code: typeof e.code === 'number' ? e.code : 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
  }
};

export interface ServiceManagerOptions {
  serviceName?: string;
  exec?: ExecFn;
  /** 是否通过 sudo 执行 systemctl（非 root 场景） */
  sudo?: boolean;
  /** 指定 systemctl 路径 */
  systemctl?: string;
}

export class ServiceManager {
  readonly name: string;
  private readonly execFn: ExecFn;
  private readonly sudo: boolean;
  private readonly systemctl: string;

  constructor(opts: ServiceManagerOptions = {}) {
    this.name = opts.serviceName ?? DEFAULT_SERVICE_NAME;
    this.execFn = opts.exec ?? defaultExec;
    this.sudo = opts.sudo ?? false;
    this.systemctl = opts.systemctl ?? 'systemctl';
  }

  private run(args: string[]): Promise<ExecResult> {
    if (this.sudo) return this.execFn('sudo', [this.systemctl, ...args]);
    return this.execFn(this.systemctl, args);
  }

  private async query(args: string[]): Promise<ExecResult> {
    const r = await this.run(args);
    if (r.code === 0) return r;
    // 部分输出（如 `systemctl is-enabled` 对未启用服务返回 1，但输出在 stderr）
    if (r.stdout.trim() || r.stderr.trim()) return r;
    throw new Error(`systemctl ${args.join(' ')} 执行失败 (code ${r.code})`);
  }

  /** 查询服务状态（用 systemctl show 解析，稳定、便于测试注入）。 */
  async status(): Promise<ServiceStatus> {
    const show = await this.query([
      'show',
      this.name,
      '--no-pager',
      '-p',
      'LoadState,ActiveState,SubState,MainPID,ExecStart',
    ]);
    const props = new Map<string, string>();
    for (const line of show.stdout.split('\n')) {
      const idx = line.indexOf('=');
      if (idx > 0) props.set(line.slice(0, idx), line.slice(idx + 1));
    }
    const loadState = props.get('LoadState') ?? 'not-found';
    const activeState = (props.get('ActiveState') ?? 'unknown') as ActiveState;
    const enabledRes = await this.query(['is-enabled', this.name]);
    const enabled = /enabled/i.test(enabledRes.stdout.trim() + enabledRes.stderr.trim());
    const mainPidRaw = props.get('MainPID') ?? '0';
    const mainPid = Number(mainPidRaw) || 0;
    const execStartProp = props.get('ExecStart');
    const execMatch = execStartProp ? /path=([^;\s]+).*?argv\[\]=([^;\s]+)/.exec(execStartProp) : null;
    const execStart = execMatch ? (execMatch[2] ?? execMatch[1]) : undefined;
    const result: ServiceStatus = {
      name: this.name,
      activeState: loadState === 'not-found' ? 'unknown' : activeState,
      subState: props.get('SubState') ?? '',
      enabled,
      execStart,
    };
    if (mainPid > 0) result.mainPid = mainPid;
    if (result.activeState !== 'active') {
      result.recentLogs = await this.recentLogs(5);
    }
    return result;
  }

  private async recentLogs(lines: number): Promise<string | undefined> {
    const r = await this.execFn('journalctl', ['-u', this.name, '-n', String(lines), '--no-pager']);
    const text = r.stdout.trim();
    return text || undefined;
  }

  async start(): Promise<void> {
    const r = await this.run(['start', this.name]);
    if (r.code !== 0) throw new Error(`启动 ${this.name} 失败: ${(r.stderr || r.stdout).trim()}`);
  }

  async stop(): Promise<void> {
    const r = await this.run(['stop', this.name]);
    if (r.code !== 0) throw new Error(`停止 ${this.name} 失败: ${(r.stderr || r.stdout).trim()}`);
  }

  async restart(): Promise<void> {
    const r = await this.run(['restart', this.name]);
    if (r.code !== 0) throw new Error(`重启 ${this.name} 失败: ${(r.stderr || r.stdout).trim()}`);
  }

  async reload(): Promise<void> {
    const r = await this.run(['reload', this.name]);
    if (r.code !== 0) throw new Error(`重载 ${this.name} 失败: ${(r.stderr || r.stdout).trim()}`);
  }

  async enable(): Promise<void> {
    const r = await this.run(['enable', this.name]);
    if (r.code !== 0) throw new Error(`启用开机自启失败: ${(r.stderr || r.stdout).trim()}`);
  }

  async disable(): Promise<void> {
    const r = await this.run(['disable', this.name]);
    if (r.code !== 0) throw new Error(`关闭开机自启失败: ${(r.stderr || r.stdout).trim()}`);
  }

  async daemonReload(): Promise<void> {
    const r = await this.run(['daemon-reload']);
    if (r.code !== 0) throw new Error(`daemon-reload 失败: ${(r.stderr || r.stdout).trim()}`);
  }

  /** systemd 当前默认启动目标（headless 应为 multi-user.target）。 */
  async defaultTarget(): Promise<string> {
    const r = await this.run(['get-default']);
    return r.stdout.trim();
  }
}

export interface ListenEntry {
  port: number;
  address: string;
  pid?: number;
  /** 占用该端口的进程名（verge-mihomo / mihomo 等） */
  process?: string;
}

/** 解析 `ss -ltnp` 输出为监听表（兼容有无进程列）。 */
export function parseSsOutput(output: string): ListenEntry[] {
  const entries: ListenEntry[] = [];
  for (const line of output.split('\n')) {
    if (!/LISTEN/i.test(line)) continue;
    // LISTEN 0 4096 127.0.0.1:7897 0.0.0.0:* users:(("verge-mihomo",pid=8489,fd=6))
    const addrMatch = /(?:\]|\S|[0-9.]+):(\d+)(?:\s|$)/.exec(line.slice(line.indexOf('LISTEN') + 6).trim());
    if (!addrMatch) continue;
    const port = Number(addrMatch[1]);
    const local = (line.match(/(\S+:\d+)\s+\S+:\*\s*/) ?? [])[1] ?? '';
    const procMatch = /users:\(\("([^"]+)",pid=(\d+)/.exec(line);
    const entry: ListenEntry = { port, address: local };
    if (procMatch) {
      entry.process = procMatch[1];
      entry.pid = Number(procMatch[2]);
    }
    entries.push(entry);
  }
  return entries;
}

export interface PortConflict {
  port: number;
  /** 占用进程描述（可能为空） */
  occupiedBy?: string;
}

/**
 * 检测监听端口是否被占用。
 * 可选 `excludePids` 排除"自己本服务的进程"（restart 场景不要把自己的旧 pid 当成冲突）。
 */
export async function detectPortConflicts(
  ports: number[],
  opts: { exec?: ExecFn; excludePids?: number[] } = {},
): Promise<PortConflict[]> {
  const execFn = opts.exec ?? defaultExec;
  const r = await execFn('ss', ['-ltnp']);
  if (r.code !== 0) {
    throw new Error(`端口检测失败（ss 不可用）: ${(r.stderr || r.stdout).trim()}`);
  }
  const entries = parseSsOutput(r.stdout);
  const exclude = new Set(opts.excludePids ?? []);
  const conflicts: PortConflict[] = [];
  for (const port of ports) {
    const hit = entries.find((e) => e.port === port && (e.pid === undefined || !exclude.has(e.pid)));
    if (hit) {
      const desc = hit.process ? `${hit.process}${hit.pid ? ` (pid ${hit.pid})` : ''}` : '未知进程';
      conflicts.push({ port, occupiedBy: desc });
    }
  }
  return conflicts;
}

/** 把端口冲突列表格式化为可操作的中文错误。 */
export function formatPortConflict(conflict: PortConflict): string {
  return `端口 ${conflict.port} 已被占用${conflict.occupiedBy ? `（${conflict.occupiedBy}）` : ''}：请先停掉占用进程，或在设置里改 mixed-port`;
}
