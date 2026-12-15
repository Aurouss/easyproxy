import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AppContext } from '../src/tui/data.js';
import { ProfileStore } from '../src/core/profiles/store.js';
import { KernelManager } from '../src/core/kernel.js';
import { ServiceManager, type ExecFn } from '../src/core/service.js';
import { defaultSettings, type EasyProxySettings } from '../src/core/apply.js';
import type { MihomoClient } from '../src/core/types.js';
import type {
  ConfigPatch,
  Configs,
  Connection,
  LogLine,
  LogLine as LogLineT,
  MihomoVersion,
  ProxyDetail,
  ProxyInfo,
  Rule,
  TrafficSample,
} from '../src/core/types.js';

export interface MockClientData {
  version?: MihomoVersion;
  configs?: Partial<Configs>;
  proxies?: Record<string, ProxyInfo>;
  rules?: Rule[];
  connections?: Connection[];
  delays?: Record<string, number>;
}

/** 内存版 MihomoClient，用于 TUI 组件测试。 */
export function makeMockClient(data: MockClientData = {}): MihomoClient & {
  calls: Array<{ method: string; args: unknown[] }>;
} {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const record = (method: string, args: unknown[]): void => {
    calls.push({ method, args });
  };
  const proxies = data.proxies ?? {};
  const configs: Configs = {
    port: 0,
    'socks-port': 0,
    'redir-port': 0,
    'tproxy-port': 0,
    'mixed-port': 7897,
    mode: 'rule',
    'log-level': 'info',
    'allow-lan': false,
    ipv6: false,
    tun: { enable: true, stack: 'system', 'auto-route': true, 'auto-detect-interface': true, 'dns-hijack': ['any:53'] },
    ...(data.configs ?? {}),
  } as Configs;

  const client = {
    calls,
    version: async (): Promise<MihomoVersion> => data.version ?? { version: '1.19.33', meta: true },
    configs: async (): Promise<Configs> => configs,
    patchConfigs: async (patch: ConfigPatch): Promise<void> => {
      record('patchConfigs', [patch]);
      Object.assign(configs, patch);
    },
    reloadConfig: async (p: string, force?: boolean): Promise<void> => {
      record('reloadConfig', [p, force]);
    },
    proxies: async (): Promise<Record<string, ProxyInfo>> => proxies,
    proxy: async (name: string): Promise<ProxyDetail> => {
      const p = proxies[name];
      if (!p) throw new Error(`proxy not found: ${name}`);
      return { ...p, all: p.all ?? [], now: p.now };
    },
    select: async (group: string, node: string): Promise<void> => {
      record('select', [group, node]);
      const g = proxies[group];
      if (g) g.now = node;
    },
    delay: async (name: string): Promise<number> => {
      record('delay', [name]);
      return data.delays?.[name] ?? 0;
    },
    rules: async (): Promise<Rule[]> => data.rules ?? [],
    connections: async (): Promise<Connection[]> => data.connections ?? [],
    closeConnection: async (): Promise<void> => {},
    closeAllConnections: async (): Promise<void> => {},
    memory: async () => ({ inuse: 0, oslimit: 0 }),
    logs: (_onLine: (line: LogLine) => void) => () => {},
    traffic: (onSample: (s: TrafficSample) => void) => {
      onSample({ up: 1024, down: 2048 });
      return () => {};
    },
  } as unknown as MihomoClient & { calls: Array<{ method: string; args: unknown[] }> };
  return client;
}

export const SAMPLE_PROXIES: Record<string, ProxyInfo> = {
  '自动选择': {
    name: '自动选择',
    type: 'URLTest',
    alive: true,
    now: '香港 118 | 专线',
    all: ['香港 118 | 专线', '香港 201 | 专线', '日本 01 | 专线'],
  },
  '故障转移': {
    name: '故障转移',
    type: 'Fallback',
    alive: true,
    now: '香港 201 | 专线',
    all: ['香港 201 | 专线', '香港 118 | 专线'],
  },
  '香港 118 | 专线': {
    name: '香港 118 | 专线',
    type: 'Vless',
    alive: true,
    history: [{ time: '', delay: 26 }],
  },
  '香港 201 | 专线': {
    name: '香港 201 | 专线',
    type: 'Vless',
    alive: true,
    history: [{ time: '', delay: 31 }],
  },
  '日本 01 | 专线': {
    name: '日本 01 | 专线',
    type: 'Trojan',
    alive: true,
    history: [{ time: '', delay: 78 }],
  },
  GLOBAL: {
    name: 'GLOBAL',
    type: 'Selector',
    alive: true,
    now: '自动选择',
    all: ['自动选择', 'DIRECT', 'REJECT'],
  },
};

export const SAMPLE_RULES: Rule[] = [
  { type: 'DomainSuffix', payload: 'googleapis.com', proxy: '自动选择', size: 1024 },
  { type: 'DomainKeyword', payload: 'github', proxy: '自动选择', size: 318 },
  { type: 'DomainSuffix', payload: 'youtube.com', proxy: '自动选择', size: 96 },
  { type: 'IPCIDR', payload: '198.18.0.0/16', proxy: '自动选择', size: 30 },
  { type: 'Domain', payload: 'localhost', proxy: 'DIRECT', size: 8 },
  { type: 'Match', payload: '(default)', proxy: 'DIRECT', size: 2 },
];

export interface TestEnv {
  root: string;
  ctx: AppContext;
  client: ReturnType<typeof makeMockClient>;
  cleanup: () => void;
}

export interface MakeEnvOptions {
  clientData?: MockClientData;
  client?: MihomoClient | null;
  settings?: Partial<EasyProxySettings>;
  connect?: boolean;
  serviceExec?: ExecFn;
}

export function makeTestEnv(opts: MakeEnvOptions = {}): TestEnv {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'easyproxy-tui-'));
  const store = new ProfileStore(root);
  store.load();
  const settings: EasyProxySettings = { ...defaultSettings(), ...(opts.settings ?? {}) };
  const exec: ExecFn =
    opts.serviceExec ??
    (async (cmd: string, args: string[]) => {
      if (cmd === 'systemctl' && args[0] === 'show') {
        return { code: 0, stdout: 'LoadState=loaded\nActiveState=inactive\nSubState=dead\nMainPID=0\n', stderr: '' };
      }
      if (cmd === 'systemctl' && args[0] === 'is-enabled') return { code: 1, stdout: 'disabled\n', stderr: '' };
      if (cmd === 'journalctl') return { code: 0, stdout: '', stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    });
  const service = new ServiceManager({ exec });
  const kernel = new KernelManager({ root, reuseSystem: false });
  const client = opts.client === undefined ? makeMockClient(opts.clientData ?? {}) : null;
  const ctx = new AppContext({
    dataRoot: root,
    store,
    service,
    kernel,
    settings,
    client: opts.client === undefined ? client : opts.client,
  });
  return {
    root,
    ctx,
    client: client as ReturnType<typeof makeMockClient>,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

export type { LogLineT };
