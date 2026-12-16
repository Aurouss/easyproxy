import { ProfileStore } from '../core/profiles/store.js';
import { KernelManager, type KernelInfo } from '../core/kernel.js';
import { ServiceManager, type ServiceStatus } from '../core/service.js';
import { loadSettings, saveSettings, applyConfig, type EasyProxySettings, type ApplyResult } from '../core/apply.js';
import { connectMihomo } from '../core/mihomo/connect.js';
import type { MihomoClient } from '../core/mihomo/client.js';
import type {
  Configs,
  ConfigPatch,
  Connection,
  LogLine,
  ProxyInfo,
  Rule,
  TrafficSample,
} from '../core/types.js';
import type { ProfileItem } from '../core/profiles/types.js';
import { fetchSubscription, resolveSubscriptionProxy } from '../core/profiles/subscription.js';

export interface AppOptions {
  /** 数据根目录（默认 appDataDir()） */
  dataRoot?: string;
  /** 显式 endpoint / secret */
  endpoint?: string;
  secret?: string;
  /** 测试注入 */
  client?: MihomoClient | null;
  service?: ServiceManager;
  kernel?: KernelManager;
  store?: ProfileStore;
  settings?: EasyProxySettings;
  /** 是否尝试真实连接 mihomo */
  connect?: boolean;
}

/**
 * TUI/CLI 共用的应用上下文：
 * - client：mihomo 控制接口（可能为 null，表示未连接）
 * - store：profile 与覆盖层
 * - service / kernel：系统集成
 * - settings：运行配置（端口/TUN/界面偏好）
 */
export class AppContext {
  readonly dataRoot?: string;
  readonly store: ProfileStore;
  readonly service: ServiceManager;
  readonly kernel: KernelManager;
  settings: EasyProxySettings;
  client: MihomoClient | null;
  endpoint: string | null;
  secret: string | null;

  private constructor(opts: AppOptions) {
    this.dataRoot = opts.dataRoot;
    this.store = opts.store ?? new ProfileStore(opts.dataRoot);
    this.service = opts.service ?? new ServiceManager();
    this.kernel = opts.kernel ?? new KernelManager({ root: opts.dataRoot });
    this.settings = opts.settings ?? loadSettings(opts.dataRoot);
    this.client = opts.client ?? null;
    this.endpoint = opts.endpoint ?? null;
    this.secret = opts.secret ?? null;
  }

  static async create(opts: AppOptions = {}): Promise<AppContext> {
    const settings = opts.settings ?? loadSettings(opts.dataRoot);
    const ctx = new AppContext({ ...opts, settings });
    if (opts.client !== undefined) {
      ctx.client = opts.client;
      return ctx;
    }
    if (opts.connect === false) return ctx;
    const candidates = [];
    if (opts.endpoint) {
      candidates.push({ endpoint: opts.endpoint, secret: opts.secret ?? settings.controller.secret, label: 'explicit' });
    } else {
      if (settings.controller.unix) {
        candidates.push({ endpoint: `unix://${settings.controller.unix}`, secret: settings.controller.secret, label: 'unix' });
      }
      candidates.push({ endpoint: `http://127.0.0.1:${settings.controller.port}`, secret: settings.controller.secret, label: 'http' });
    }
    const conn = await connectMihomo(candidates, 800);
    if (conn) {
      ctx.client = conn.client;
      ctx.endpoint = conn.endpoint;
      ctx.secret = opts.secret ?? settings.controller.secret;
    }
    return ctx;
  }

  get connected(): boolean {
    return this.client !== null;
  }

  saveSettings(): void {
    saveSettings(this.settings, this.dataRoot);
  }

  // ---- 数据读取（未连接时返回 null/空，由页面显示占位） ----

  async loadDashboard(): Promise<{
    proxies: Record<string, ProxyInfo> | null;
    rules: Rule[] | null;
    configs: Configs | null;
    connections: Connection[] | null;
  }> {
    if (!this.client) return { proxies: null, rules: null, configs: null, connections: null };
    const client = this.client;
    const [proxies, rules, configs, connections] = await Promise.all([
      client.proxies().catch(() => null),
      client.rules().catch(() => null),
      client.configs().catch(() => null),
      client.connections().catch(() => null),
    ]);
    return { proxies, rules, configs, connections };
  }

  async serviceStatus(): Promise<ServiceStatus | null> {
    return this.service.status().catch(() => null);
  }

  async kernelInfo(): Promise<KernelInfo | null> {
    return this.kernel.current().catch(() => null);
  }

  async checkKernelUpdate(
    alpha = false,
  ): Promise<
    { current: string | null; latest: string; url: string; sha256?: string; hasUpdate: boolean } | { error: string }
  > {
    try {
      return await this.kernel.checkUpdate(alpha ? 'alpha' : 'releases');
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  }

  // ---- 常用写操作 ----

  async selectProxy(group: string, node: string): Promise<void> {
    if (!this.client) throw new Error('未连接 mihomo 控制接口');
    await this.client.select(group, node);
  }

  async setMode(mode: 'rule' | 'global' | 'direct'): Promise<void> {
    if (this.client) await this.client.patchConfigs({ mode } as ConfigPatch);
    this.settings.mode = mode;
    this.saveSettings();
  }

  async patchConfigs(patch: ConfigPatch): Promise<void> {
    if (this.client) await this.client.patchConfigs(patch);
  }

  async testDelay(name: string, timeout = 3000): Promise<number> {
    if (!this.client) throw new Error('未连接 mihomo 控制接口');
    return this.client.delay(name, this.settings.delayUrl, timeout);
  }

  async testGroupDelays(group: string): Promise<Map<string, number>> {
    const result = new Map<string, number>();
    if (!this.client) return result;
    const detail = await this.client.proxy(group);
    const nodes = (detail.all ?? []).filter((n) => !['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE'].includes(n));
    const one = async (n: string): Promise<void> => {
      try {
        result.set(n, await this.client!.delay(n, this.settings.delayUrl, 3000));
      } catch {
        result.set(n, 0);
      }
    };
    await Promise.all(nodes.map((n) => one(n)));
    return result;
  }

  /** 刷新远程订阅内容并保存。 */
  async refreshProfile(item: ProfileItem): Promise<{ ok: boolean; error?: string }> {
    if (item.type !== 'remote' || !item.url) return { ok: false, error: '该配置不是远程订阅' };
    try {
      const proxy = resolveSubscriptionProxy({ setting: this.settings.subscriptionProxy, mixedPort: this.settings.mixedPort });
      const res = await fetchSubscription(item.url, { proxy });
      this.store.writeContent(item.uid, res.content);
      const m = this.store.load();
      const target = m.items.find((i) => i.uid === item.uid);
      if (target) {
        target.extra = { ...res.info };
        this.store.save(m);
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /** 导入远程订阅并设为当前。 */
  async importRemote(name: string, url: string, updateInterval = 1440): Promise<{ ok: boolean; item?: ProfileItem; error?: string }> {
    try {
      const item = this.store.addRemote({ name, url, option: { updateInterval, allowAutoUpdate: true } });
      const res = await this.refreshProfile(item);
      if (!res.ok) {
        this.store.remove(item.uid);
        return { ok: false, error: res.error };
      }
      this.store.setCurrent(item.uid);
      return { ok: true, item };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async importManual(name: string, content: string): Promise<{ ok: boolean; item?: ProfileItem; error?: string }> {
    try {
      const item = this.store.addManual({ name, content });
      this.store.setCurrent(item.uid);
      return { ok: true, item };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /** 合并 → 校验 → 写配置；成功时尝试热重载。 */
  async applyConfiguration(opts: { dryRun?: boolean; outputPath?: string } = {}): Promise<ApplyResult> {
    const res = await applyConfig({
      dataRoot: this.dataRoot,
      systemDir: process.env.EASYPROXY_SYSTEM_DIR,
      outputPath: opts.outputPath,
      dryRun: opts.dryRun ?? true,
      kernelBinary: undefined,
    });
    if (res.ok && res.writtenPath && this.client) {
      try {
        await this.client.reloadConfig(res.writtenPath);
        res.reloaded = true;
      } catch {
        res.reloaded = false;
      }
    }
    return res;
  }

  onLogs(cb: (line: LogLine) => void, onError?: (err: Error) => void, onClose?: () => void): () => void {
    if (!this.client) return () => {};
    return this.client.logs(cb, onError, onClose);
  }

  onTraffic(cb: (s: TrafficSample) => void, onError?: (err: Error) => void): () => void {
    if (!this.client) return () => {};
    return this.client.traffic(cb, onError);
  }
}
