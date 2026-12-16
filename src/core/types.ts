export interface MihomoVersion {
  version: string;
  meta: boolean;
}

export interface ProxyHistoryEntry {
  time: string;
  delay: number;
}

export interface ProxyInfo {
  name: string;
  type: string;
  alive: boolean;
  now?: string;
  all?: string[];
  history?: ProxyHistoryEntry[];
  udp?: boolean;
  /** mihomo 字段名可能带连字符 */
  [key: string]: unknown;
}

export interface ProxyDetail extends ProxyInfo {
  all?: string[];
  now?: string;
}

export interface Rule {
  type: string;
  payload: string;
  proxy: string;
  size?: number;
  extra?: Record<string, unknown>;
}

export interface Connection {
  id: string;
  metadata: Record<string, unknown>;
  upload: number;
  download: number;
  start: string;
  chains: string[];
  rule: string;
  rulePayload: string;
}

export interface MemorySample {
  inuse: number;
  oslimit: number;
}

export interface TrafficSample {
  up: number;
  down: number;
}

export interface LogLine {
  type: 'info' | 'warning' | 'error' | 'debug';
  payload: string;
}

export interface Configs {
  port: number;
  'socks-port': number;
  'redir-port': number;
  'tproxy-port': number;
  'mixed-port': number;
  mode: 'rule' | 'global' | 'direct';
  'log-level': string;
  'allow-lan': boolean;
  ipv6: boolean;
  tun: {
    enable: boolean;
    stack: string;
    'auto-route': boolean;
    'auto-detect-interface': boolean;
    'dns-hijack': string[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export type ConfigPatch = Partial<Configs>;

export interface MihomoClient {
  version(): Promise<MihomoVersion>;
  configs(): Promise<Configs>;
  patchConfigs(patch: ConfigPatch): Promise<void>;
  reloadConfig(path: string, force?: boolean): Promise<void>;
  proxies(): Promise<Record<string, ProxyInfo>>;
  proxy(name: string): Promise<ProxyDetail>;
  select(group: string, node: string): Promise<void>;
  delay(name: string, url: string, timeout?: number): Promise<number>;
  rules(): Promise<Rule[]>;
  connections(): Promise<Connection[]>;
  closeConnection(id: string): Promise<void>;
  closeAllConnections(): Promise<void>;
  memory(): Promise<MemorySample>;
  logs(onLine: (line: LogLine) => void, onError?: (err: Error) => void, onClose?: () => void): () => void;
  traffic(onSample: (sample: TrafficSample) => void, onError?: (err: Error) => void): () => void;
}

