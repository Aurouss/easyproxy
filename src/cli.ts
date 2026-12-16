#!/usr/bin/env node
import { Command } from 'commander';
import fs from 'node:fs';
import path from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import os from 'node:os';
import { join } from 'node:path';
import { connectMihomo, type EndpointCandidate } from './core/mihomo/connect.js';
import { HttpTransport, UnixTransport } from './core/mihomo/transport.js';
import { ServiceManager, detectPortConflicts, formatPortConflict } from './core/service.js';
import { KernelManager, compareVersions } from './core/kernel.js';
import { ProfileStore } from './core/profiles/store.js';
import { fetchSubscription, isProfileDue, formatBytes, formatExpire, resolveSubscriptionProxy } from './core/profiles/subscription.js';
import { applyConfig, loadSettings, saveSettings, rollbackConfig, type ApplyResult } from './core/apply.js';
import { syncFromVerge, findVergeConfig } from './core/verge-sync.js';
import { listGroups, listProxies, testGroup, testAllGroups, switchProxy } from './core/proxy-ops.js';
import { appDataDir, systemDir } from './core/paths.js';
import { fail, jsonOut, connectFromOpts, requireClient, type GlobalOpts } from './cli/helpers.js';

const program = new Command();
program
  .name('easyeproxy')
  .description('easyProxy — headless mihomo control plane')
  .version('0.1.0')
  .option('--endpoint <endpoint>', 'mihomo 控制接口（http://... 或 unix://...）')
  .option('--secret <secret>', 'mihomo API secret')
  .option('--home <dir>', '数据根目录（默认 ~/.local/share/easyProxy）');

function globalOpts(): GlobalOpts {
  return program.opts<GlobalOpts>();
}

function dataRoot(): string {
  return globalOpts().home ?? process.env.EASYPROXY_HOME ?? appDataDir();
}

function store(): ProfileStore {
  return new ProfileStore(dataRoot());
}

/** 订阅拉取使用的代理（读取 settings 的 subscriptionProxy 与 mixedPort）。 */
function subscriptionProxy(): string | undefined {
  const settings = loadSettings(dataRoot());
  return resolveSubscriptionProxy({ setting: settings.subscriptionProxy, mixedPort: settings.mixedPort });
}

// ---------------- tui ----------------

program
  .command('tui')
  .description('启动全屏 TUI（8 个页面）')
  .option('--page <page>', '起始页面（dashboard|proxies|rules|logs|profiles|config|kernel|settings）')
  .action(async (opts: { page?: string }) => {
    const g = globalOpts();
    const { runTui } = await import('./tui/index.js');
    await runTui({ endpoint: g.endpoint, secret: g.secret, page: opts.page as never, dataRoot: dataRoot() });
  });

// ---------------- status ----------------

program
  .command('status')
  .description('显示内核、服务与内核二进制状态')
  .option('--json', '输出 JSON')
  .action(async (opts: { json?: boolean }) => {
    const g = globalOpts();
    const settings = loadSettings(dataRoot());
    const candidates: EndpointCandidate[] = [];
    if (g.endpoint) {
      candidates.push({ endpoint: g.endpoint, secret: g.secret ?? settings.controller.secret, label: 'explicit' });
    } else {
      if (settings.controller.unix) {
        candidates.push({ endpoint: `unix://${settings.controller.unix}`, secret: g.secret ?? settings.controller.secret, label: 'unix' });
      }
      if (settings.controller.port > 0) {
        candidates.push({
          endpoint: `http://127.0.0.1:${settings.controller.port}`,
          secret: g.secret ?? settings.controller.secret,
          label: 'http',
        });
      }
      candidates.push({ endpoint: 'unix:///etc/mihomo/mihomo.sock', secret: g.secret, label: 'headless-unix' });
      candidates.push({ endpoint: 'http://127.0.0.1:9090', secret: g.secret, label: 'headless-http' });
    }
    const conn = await connectMihomo(candidates);
    const version = conn ? await conn.client.version() : null;
    const service = await new ServiceManager().status().catch(() => null);
    const kernel = await new KernelManager({ root: dataRoot() }).current().catch(() => null);

    if (opts.json) {
      jsonOut({
        connected: conn !== null,
        endpoint: conn?.endpoint,
        version: version?.version,
        meta: version?.meta,
        service: service
          ? { activeState: service.activeState, enabled: service.enabled, mainPid: service.mainPid, execStart: service.execStart }
          : null,
        kernel: kernel ? { version: kernel.version, path: kernel.path, managed: kernel.managed } : null,
      });
      if (!conn) process.exitCode = 1;
      return;
    }
    if (conn && version) {
      console.log('● mihomo 已连接');
      console.log('  endpoint : ' + conn.endpoint);
      console.log('  version  : ' + version.version + (version.meta ? ' (Meta)' : ''));
    } else {
      console.error('✗ 连不上 mihomo 控制接口。');
      console.error('  已尝试: ' + candidates.map((c) => c.endpoint).join(', '));
      process.exitCode = 1;
    }
    if (service) {
      console.log(
        `  服务     : ${service.activeState}${service.enabled ? ' (已启用)' : ''}` +
          (service.mainPid ? ` · pid ${service.mainPid}` : '') +
          (service.execStart ? ` · ${service.execStart}` : ''),
      );
    }
    if (kernel) {
      console.log(`  内核     : v${kernel.version}${kernel.meta ? ' Meta' : ''} · ${kernel.path}${kernel.managed ? ' · 自维护' : kernel.bundled ? ' · 内置' : ''}`);
    }
  });

// ---------------- proxy / mode ----------------

const proxyCmd = program.command('proxy').description('代理组与节点操作（groups|ls|use|test）').option('--json', '输出 JSON');

proxyCmd
  .command('groups')
  .description('列出策略组及当前节点')
  .action(async () => {
    const client = await requireClient(globalOpts());
    if (!client) return;
    const proxies = await client.proxies();
    const groups = listGroups(proxies);
    if (proxyCmd.opts<{ json?: boolean }>().json) return jsonOut(groups);
    for (const g of groups) console.log(`● ${g.group} (${g.type}) · ${g.nodes.length} 个节点 · 当前: ${g.now ?? '—'}`);
    if (groups.length === 0) console.log('（无策略组）');
  });

proxyCmd
  .command('ls')
  .description('列出节点（可按组过滤），带延迟')
  .option('--group <name>', '只看某个策略组')
  .action(async (opts: { group?: string }) => {
    const client = await requireClient(globalOpts());
    if (!client) return;
    const proxies = await client.proxies();
    const items = listProxies(proxies, opts.group);
    if (proxyCmd.opts<{ json?: boolean }>().json) return jsonOut(items);
    let lastGroup = '';
    for (const it of items) {
      if (it.group !== lastGroup) {
        console.log(`\n[${it.group}]`);
        lastGroup = it.group;
      }
      const mark = it.current ? '●' : ' ';
      const delay = it.delay && it.delay > 0 ? `${it.delay} ms` : '—';
      console.log(`  ${mark} ${it.node}  (${it.type ?? '?'})  ${delay}`);
    }
    if (items.length === 0) console.log('（无节点）');
  });

proxyCmd
  .command('use <group> <node>')
  .description('切换策略组的当前节点')
  .action(async (group: string, node: string) => {
    const client = await requireClient(globalOpts());
    if (!client) return;
    const res = await switchProxy(client, group, node);
    if (!res.ok) return fail('✗ ' + res.error);
    if (proxyCmd.opts<{ json?: boolean }>().json) return jsonOut(res);
    console.log(`✓ 已切换 [${group}] → ${node}`);
  });

proxyCmd
  .command('test')
  .description('并发测速（默认所有可测组）')
  .option('--group <name>', '只测某个组')
  .option('--timeout <ms>', '单节点超时（毫秒）', '3000')
  .option('--url <url>', '测试 URL（默认取 settings）')
  .action(async (opts: { group?: string; timeout?: string; url?: string }) => {
    const client = await requireClient(globalOpts());
    if (!client) return;
    const settings = loadSettings(dataRoot());
    const url = opts.url ?? settings.delayUrl;
    const timeout = Number(opts.timeout ?? 3000);
    const proxies = await client.proxies();
    const results = opts.group
      ? [await testGroup(client, opts.group, url, timeout)]
      : await testAllGroups(client, proxies, url, timeout);
    if (proxyCmd.opts<{ json?: boolean }>().json) return jsonOut(results);
    for (const r of results) {
      console.log(`[${r.group}]`);
      for (const n of [...r.results].sort((a, b) => a.delay - b.delay || a.node.localeCompare(b.node))) {
        console.log(`  ${n.delay > 0 ? `${String(n.delay).padStart(5)} ms` : ' 不可用 '}  ${n.node}`);
      }
    }
  });

const modeCmd = program.command('mode <mode>').description('切换代理模式（rule|global|direct）').option('--json', '输出 JSON');
modeCmd.action(async (mode: string) => {
  const valid = ['rule', 'global', 'direct'] as const;
  if (!valid.includes(mode as (typeof valid)[number])) return fail(`✗ 非法模式: ${mode}（可选 rule|global|direct）`);
  const client = await requireClient(globalOpts());
  if (!client) return;
  await client.patchConfigs({ mode: mode as 'rule' | 'global' | 'direct' });
  const settings = loadSettings(dataRoot());
  settings.mode = mode as 'rule' | 'global' | 'direct';
  saveSettings(settings, dataRoot());
  if (modeCmd.opts<{ json?: boolean }>().json) return jsonOut({ mode });
  console.log(`✓ 模式切换为 ${mode}`);
});

// ---------------- profile ----------------

const profileCmd = program.command('profile').description('订阅配置管理（ls|add|update|use|remove）').option('--json', '输出 JSON');

profileCmd
  .command('ls')
  .description('列出已导入配置')
  .action(async () => {
    const s = store();
    const manifest = s.load();
    const items = manifest.items.map((it) => ({
      uid: it.uid,
      name: it.name,
      type: it.type,
      current: it.uid === manifest.current,
      url: it.url,
      updateInterval: it.option?.updateInterval,
      updated: it.updated,
      due: isProfileDue(it),
      extra: it.extra,
    }));
    if (profileCmd.opts<{ json?: boolean }>().json) return jsonOut(items);
    for (const it of items) {
      console.log(`${it.current ? '●' : ' '} ${it.name} (${it.type})${it.due ? ' [到期需更新]' : ''}`);
      if (it.extra?.total) {
        console.log(`    流量 ${formatBytes(it.extra.download ?? 0)} / ${formatBytes(it.extra.total)} · ${formatExpire(it.extra.expire)}`);
      }
    }
    if (items.length === 0) console.log('（暂无配置）');
  });

profileCmd
  .command('add <source>')
  .description('从 URL 或本地 YAML 文件添加配置（URL 会立即拉取）')
  .option('--name <name>', '配置名称')
  .option('--interval <min>', '自动更新间隔（分钟，默认 1440）', '1440')
  .option('--use', '添加后设为当前')
  .action(async (source: string, opts: { name?: string; interval?: string; use?: boolean }) => {
    const s = store();
    const isUrl = /^https?:\/\//i.test(source);
    const name = opts.name ?? (isUrl ? new URL(source).hostname : path.basename(source).replace(/\.[^.]+$/, ''));
    const asJson = profileCmd.opts<{ json?: boolean }>().json;
    try {
      if (isUrl) {
        const item = s.addRemote({ name, url: source, option: { updateInterval: Number(opts.interval ?? 1440), allowAutoUpdate: true } });
        const res = await fetchSubscription(source, { proxy: subscriptionProxy() });
        s.writeContent(item.uid, res.content);
        const m = s.load();
        const target = m.items.find((i) => i.uid === item.uid);
        if (target) {
          target.extra = { ...res.info };
          s.save(m);
        }
        if (opts.use) s.setCurrent(item.uid);
        if (asJson) return jsonOut({ ok: true, uid: item.uid, name, type: 'remote', format: res.format });
        console.log(`✓ 已导入远程订阅: ${name} (${res.format})`);
      } else {
        if (!fs.existsSync(source)) {
          const msg = `✗ 文件不存在: ${source}`;
          if (asJson) {
            jsonOut({ error: msg });
            process.exitCode = 1;
            return;
          }
          return fail(msg);
        }
        const content = fs.readFileSync(source, 'utf8');
        const item = s.addManual({ name, content, type: 'local' });
        if (opts.use) s.setCurrent(item.uid);
        if (asJson) return jsonOut({ ok: true, uid: item.uid, name, type: 'local' });
        console.log(`✓ 已导入本地配置: ${name}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (asJson) {
        jsonOut({ error: msg });
        process.exitCode = 1;
        return;
      }
      fail('✗ ' + msg);
    }
  });

profileCmd
  .command('update [name]')
  .description('刷新远程订阅（不指定时刷新全部到期的）')
  .option('--all', '刷新全部远程订阅（含未到期）')
  .option('--reload', '刷新后触发配置校验与热重载')
  .action(async (name: string | undefined, opts: { all?: boolean; reload?: boolean }) => {
    const s = store();
    const manifest = s.load();
    const asJson = profileCmd.opts<{ json?: boolean }>().json;
    const targets = manifest.items.filter((it) => {
      if (it.type !== 'remote' || !it.url) return false;
      if (name) return it.uid === name || it.name === name;
      return opts.all ? true : isProfileDue(it);
    });
    if (targets.length === 0) {
      if (asJson) return jsonOut({ updated: [] });
      console.log('● 没有需要更新的订阅');
      return;
    }
    const updated: Array<{ name: string; ok: boolean; error?: string }> = [];
    for (const it of targets) {
      try {
        const res = await fetchSubscription(it.url!, { proxy: subscriptionProxy() });
        s.writeContent(it.uid, res.content);
        const m = s.load();
        const target = m.items.find((i) => i.uid === it.uid);
        if (target) {
          target.extra = { ...res.info };
          s.save(m);
        }
        updated.push({ name: it.name, ok: true });
        if (!asJson) console.log(`✓ 已更新 ${it.name}`);
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        updated.push({ name: it.name, ok: false, error });
        if (!asJson) fail(`✗ ${it.name}: ${error}`);
      }
    }
    const anyFailed = updated.some((u) => !u.ok);
    if (opts.reload) {
      const r = await applyConfig({ dataRoot: dataRoot(), systemDir: systemDir(), dryRun: false });
      if (asJson) {
        jsonOut({ updated, reload: r.ok, writtenPath: r.writtenPath });
        if (anyFailed || !r.ok) process.exitCode = 1;
        return;
      }
      if (r.ok) console.log(`✓ 配置已写盘: ${r.writtenPath}`);
      else fail(`✗ 应用失败: ${r.error ?? r.validation.output}`);
      return;
    }
    if (asJson) {
      jsonOut({ updated });
      if (anyFailed) process.exitCode = 1;
    }
  });

profileCmd
  .command('use <name>')
  .description('设为当前配置')
  .action(async (name: string) => {
    const s = store();
    try {
      s.setCurrent(name);
      if (profileCmd.opts<{ json?: boolean }>().json) return jsonOut({ current: name });
      console.log(`✓ 当前配置: ${name}`);
    } catch (err) {
      fail('✗ ' + (err instanceof Error ? err.message : String(err)));
    }
  });

profileCmd
  .command('remove <name>')
  .description('删除配置')
  .action(async (name: string) => {
    const s = store();
    const ok = s.remove(name);
    if (!ok) return fail(`✗ 找不到配置: ${name}`);
    if (profileCmd.opts<{ json?: boolean }>().json) return jsonOut({ removed: name });
    console.log(`✓ 已删除 ${name}`);
  });

// ---------------- config ----------------

const configCmd = program.command('config').description('配置校验与应用（validate|apply|rollback）').option('--json', '输出 JSON');

configCmd
  .command('validate')
  .description('合并当前订阅并做 mihomo -t 校验（只校验，不写盘）')
  .option('--kernel <path>', '内核二进制路径')
  .action(async (opts: { kernel?: string }) => {
    const r = await applyConfig({ dataRoot: dataRoot(), systemDir: systemDir(), dryRun: true, kernelBinary: opts.kernel });
    if (configCmd.opts<{ json?: boolean }>().json) {
      return jsonOut({ ok: r.validation.ok, stats: r.stats, error: r.error, output: r.validation.output });
    }
    if (r.validation.ok) {
      console.log(`✓ 校验通过（规则 prepend ${r.stats.rules.prepend} / append ${r.stats.rules.append} / deleted ${r.stats.rules.deleted}）`);
    } else {
      fail(`✗ 校验失败: ${r.error ?? r.validation.output}`);
    }
  });

configCmd
  .command('apply')
  .description('合并 → 校验 → 写入系统配置（保留 .bak）→ 热重载')
  .option('--kernel <path>', '内核二进制路径')
  .option('--output <path>', '输出路径（默认 <systemDir>/config.yaml）')
  .option('--dry-run', '只校验不写盘')
  .action(async (opts: { kernel?: string; output?: string; dryRun?: boolean }) => {
    const g = globalOpts();
    const r: ApplyResult = await applyConfig({
      dataRoot: dataRoot(),
      systemDir: systemDir(),
      outputPath: opts.output,
      dryRun: opts.dryRun ?? false,
      kernelBinary: opts.kernel,
    });
    let reloaded = false;
    if (r.ok && r.writtenPath && !opts.dryRun) {
      const conn = await connectFromOpts(g);
      if (conn.client) {
        try {
          await conn.client.reloadConfig(r.writtenPath);
          reloaded = true;
        } catch {
          reloaded = false;
        }
      }
      r.reloaded = reloaded;
    }
    if (configCmd.opts<{ json?: boolean }>().json) {
      jsonOut({ ok: r.ok, writtenPath: r.writtenPath, backupPath: r.backupPath, reloaded, stats: r.stats, error: r.error, validation: r.validation });
      if (!r.ok) process.exitCode = 1;
      return;
    }
    if (!r.ok) {
      fail(`✗ 应用失败: ${r.error ?? r.validation.output}`);
      return;
    }
    console.log(`✓ 已写入 ${r.writtenPath}${r.backupPath ? `（旧版已备份 ${r.backupPath}）` : ''}`);
    console.log(reloaded ? '✓ 已热重载内核' : '● 未连接内核，跳过热重载（下次启动生效）');
  });

configCmd
  .command('rollback')
  .description('从 config.yaml.bak 还原上一版运行配置')
  .action(async () => {
    const r = rollbackConfig(systemDir());
    if (configCmd.opts<{ json?: boolean }>().json) return jsonOut(r);
    if (!r.ok) return fail('✗ ' + r.error);
    console.log(`✓ 已还原 ${r.path}（来自 ${r.restoredFrom}）`);
  });

configCmd
  .command('sync-verge')
  .description('从 Clash Verge 的 clash-verge.yaml 同步最新节点到 /etc/mihomo/config.yaml（剔除占位节点）')
  .option('--from <path>', '指定 clash-verge.yaml 路径（默认自动探测）')
  .option('--output <path>', '输出路径（默认 <systemDir>/config.yaml）')
  .option('--kernel <path>', '内核二进制路径')
  .option('--dry-run', '只转换与校验，不写盘')
  .option('--restart', '同步成功后重启 mihomo 服务（systemctl restart）')
  .option('--service <name>', 'mihomo 服务名（默认 mihomo）')
  .action(async (opts: { from?: string; output?: string; kernel?: string; dryRun?: boolean; restart?: boolean; service?: string }) => {
    const asJson = configCmd.opts<{ json?: boolean }>().json;
    const settings = loadSettings(dataRoot());
    const r = await syncFromVerge({
      vergeConfig: opts.from,
      outputPath: opts.output,
      systemDir: systemDir(),
      kernelBinary: opts.kernel,
      dryRun: opts.dryRun ?? false,
      settings,
    });
    let restarted = false;
    let restartError: string | undefined;
    if (opts.restart && r.ok && r.writtenPath) {
      try {
        const sm = new ServiceManager({ sudo: false, serviceName: opts.service });
        await sm.restart();
        restarted = true;
      } catch (err) {
        restartError = err instanceof Error ? err.message : String(err);
      }
    }
    if (asJson) {
      jsonOut({
        ok: r.ok,
        sourcePath: r.sourcePath,
        removedPlaceholders: r.removedPlaceholders,
        writtenPath: r.writtenPath,
        backupPath: r.backupPath,
        validation: r.validation,
        error: r.error,
        restarted,
        restartError,
      });
      if (!r.ok || (opts.restart && r.writtenPath && !restarted)) process.exitCode = 1;
      return;
    }
    if (!r.ok) return fail(`✗ 同步失败: ${r.error ?? r.validation.output}`);
    console.log(`✓ 已从 ${r.sourcePath} 同步运行配置`);
    if (r.removedPlaceholders.length > 0) {
      console.log(`  已剔除占位节点: ${r.removedPlaceholders.join(', ')}`);
    }
    if (r.writtenPath) console.log(`  已写入 ${r.writtenPath}${r.backupPath ? `（旧版已备份 ${r.backupPath}）` : ''}`);
    else console.log('  （dry-run，未写盘）');
    if (opts.restart && r.writtenPath) {
      if (restarted) console.log('✓ 已重启 mihomo 服务');
      else fail(`✗ 重启服务失败: ${restartError}`);
    }
  });

// ---------------- service ----------------

const serviceCmd = program
  .command('service')
  .description('systemd 服务托管（start|stop|restart|reload|status|enable|disable|ports）')
  .option('--sudo', '通过 sudo 执行 systemctl（非 root 场景）')
  .option('--service <name>', '服务名，默认 mihomo')
  .option('--json', '输出 JSON');

async function makeService(): Promise<ServiceManager> {
  const o = serviceCmd.opts<{ sudo?: boolean; service?: string }>();
  return new ServiceManager({ sudo: o.sudo, serviceName: o.service });
}

serviceCmd
  .command('status')
  .description('显示服务状态')
  .action(async () => {
    const o = serviceCmd.opts<{ json?: boolean }>();
    const sm = await makeService();
    const st = await sm.status();
    if (o.json) return jsonOut(st);
    console.log(`● ${st.name}.service`);
    console.log(`  状态 : ${st.activeState}${st.subState ? ` (${st.subState})` : ''}`);
    console.log(`  自启 : ${st.enabled ? '已启用' : '未启用'}`);
    if (st.mainPid) console.log(`  PID  : ${st.mainPid}`);
    if (st.execStart) console.log(`  命令 : ${st.execStart}`);
    if (st.recentLogs) console.log('  最近日志:\n' + st.recentLogs.split('\n').map((l) => '    ' + l).join('\n'));
  });

for (const action of ['start', 'stop', 'restart', 'reload', 'enable', 'disable', 'daemon-reload'] as const) {
  serviceCmd
    .command(action)
    .description(`systemctl ${action}`)
    .action(async () => {
      const o = serviceCmd.opts<{ json?: boolean }>();
      const sm = await makeService();
      try {
        if (action === 'daemon-reload') await sm.daemonReload();
        else if (action === 'start') await sm.start();
        else if (action === 'stop') await sm.stop();
        else if (action === 'restart') await sm.restart();
        else if (action === 'reload') await sm.reload();
        else if (action === 'enable') await sm.enable();
        else if (action === 'disable') await sm.disable();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (o.json) {
          jsonOut({ action, ok: false, error: msg });
          process.exitCode = 1;
          return;
        }
        fail(msg);
        return;
      }
      if (o.json) jsonOut({ action, ok: true });
      else console.log(`✓ ${action} ${sm.name}`);
    });
}

serviceCmd
  .command('ports')
  .description('检测混合端口是否被占用')
  .requiredOption('-p, --port <port>', '待检测端口（可逗号分隔多个）')
  .action(async (opts: { port: string }) => {
    const o = serviceCmd.opts<{ json?: boolean }>();
    const ports = opts.port.split(',').map((p) => Number(p.trim())).filter((n) => Number.isFinite(n) && n > 0);
    const conflicts = await detectPortConflicts(ports);
    if (o.json) {
      jsonOut({ ports, conflicts });
      if (conflicts.length > 0) process.exitCode = 1;
      return;
    }
    if (conflicts.length === 0) {
      console.log(`✓ 端口可用: ${ports.join(', ')}`);
      return;
    }
    for (const c of conflicts) fail('✗ ' + formatPortConflict(c));
  });

// ---------------- kernel ----------------

const kernelCmd = program.command('kernel').description('内核管理（version|check|update|rollback|install-bundled）').option('--json', '输出 JSON');

function kernelManager(): KernelManager {
  return new KernelManager({ root: dataRoot() });
}

/** 把 systemd 单元的 ExecStart 指向给定内核（保留 -d/-f 等原有参数）；失败不致命，返回是否成功。 */
async function switchServiceExecToKernel(binPath: string, opts: { service?: string; sudo?: boolean }): Promise<boolean> {
  try {
    const sm = new ServiceManager({ sudo: opts.sudo, serviceName: opts.service });
    const st = await sm.status().catch(() => null);
    if (!st || st.activeState === 'unknown') return false;
    if (st.execStart === binPath) return true;
    const args = execArgsForKernel(binPath, st.execArgv ?? st.execStart);
    await sm.setExecBinary(binPath, args);
    return true;
  } catch {
    return false;
  }
}

async function restartServiceForKernel(opts: { service?: string; sudo?: boolean }): Promise<boolean> {
  try {
    const sm = new ServiceManager({ sudo: opts.sudo, serviceName: opts.service });
    await sm.restart();
    return true;
  } catch {
    return false;
  }
}

/** 根据当前 ExecStart 的 argv 推断要传给新二进制的参数（剔除旧二进制路径本身）。 */
function execArgsForKernel(_newBin: string, oldExecStart: string | string[] | undefined): string[] {
  // 典型：/usr/bin/verge-mihomo -d /etc/mihomo -f /etc/mihomo/config.yaml
  if (!oldExecStart) return [];
  const parts = Array.isArray(oldExecStart) ? oldExecStart : oldExecStart.trim().split(/\s+/);
  return parts.slice(1).filter(Boolean);
}

kernelCmd
  .command('version')
  .description('显示当前内核版本与路径')
  .action(async () => {
    const o = kernelCmd.opts<{ json?: boolean }>();
    const info = await kernelManager().current();
    if (!info) return fail('✗ 找不到 mihomo 内核二进制');
    if (o.json) return jsonOut(info);
    console.log(`● 内核 v${info.version}${info.meta ? ' (Meta)' : ''}`);
    console.log(`  路径 : ${info.path}${info.managed ? ' · 自维护' : info.bundled ? ' · 内置' : ''}`);
    if (info.size) console.log(`  大小 : ${(info.size / 1024 / 1024).toFixed(1)} MB`);
    if (info.sha256) console.log(`  sha  : ${info.sha256}`);
    if (info.backupVersion) console.log(`  备份 : v${info.backupVersion}`);
  });

kernelCmd
  .command('check')
  .description('检查 GitHub Releases 最新版本')
  .option('--alpha', '使用 alpha 通道')
  .action(async (opts: { alpha?: boolean }) => {
    const o = kernelCmd.opts<{ json?: boolean }>();
    try {
      const r = await kernelManager().checkUpdate(opts.alpha ? 'alpha' : 'releases');
      if (o.json) return jsonOut(r);
      console.log(`${r.hasUpdate ? '↑ 有更新' : '● 已是最新'}`);
      console.log(`  当前 : ${r.current ? 'v' + r.current : '未安装'}`);
      console.log(`  最新 : v${r.latest}`);
      if (r.sha256) console.log(`  sha  : ${r.sha256}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (o.json) {
        jsonOut({ error: msg });
        process.exitCode = 1;
        return;
      }
      fail('✗ ' + msg);
    }
  });

kernelCmd
  .command('update')
  .description('下载并安装最新内核（保留上一版 .bak）；可选切换服务指向并重启')
  .option('--service <name>', '服务名，默认 mihomo')
  .option('--sudo', '通过 sudo 修改服务单元/重启（非 root 场景）')
  .option('--restart', '安装后把服务 ExecStart 指向自维护内核并重启服务')
  .option('--no-switch-service', '不改写 systemd 单元的 ExecStart')
  .action(async (opts: { service?: string; sudo?: boolean; restart?: boolean; switchService?: boolean }) => {
    const o = kernelCmd.opts<{ json?: boolean }>();
    const km = kernelManager();
    try {
      const r = await km.checkUpdate();
      if (!r.hasUpdate) {
        if (o.json) return jsonOut({ updated: false, current: r.current, latest: r.latest });
        console.log(`● 已是最新: v${r.latest}`);
        return;
      }
      const tmp = mkdtempSync(join(tmpdir(), 'easyproxy-kernel-'));
      let info: Awaited<ReturnType<KernelManager['install']>>;
      try {
        const gzPath = join(tmp, 'kernel.gz');
        const binPath = join(tmp, 'kernel');
        await km.download(r.url, gzPath);
        if (r.sha256) {
          const ok = await km.verify(gzPath, r.sha256);
          if (!ok) throw new Error(`SHA256 校验失败 (v${r.latest})`);
        }
        await KernelManager.gunzipFile(gzPath, binPath);
        info = await km.install(binPath);
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
      const switchService = opts.switchService !== false;
      const serviceSwitched = switchService ? await switchServiceExecToKernel(info.path, opts) : false;
      const restarted = opts.restart ? await restartServiceForKernel(opts) : false;
      if (o.json) {
        return jsonOut({
          updated: true,
          version: info.version,
          path: info.path,
          backupVersion: info.backupVersion,
          serviceSwitched,
          restarted,
        });
      }
      console.log(`✓ 已更新到 v${info.version}${info.backupVersion ? `（旧版 v${info.backupVersion} 已备份 .bak）` : ''}`);
      if (serviceSwitched) console.log(`✓ 已把服务 ${opts.service ?? 'mihomo'} 的 ExecStart 指向 ${info.path}`);
      if (restarted) console.log(`✓ 已重启服务 ${opts.service ?? 'mihomo'}，新紗內核已生效`);
      else console.log('● 磁盘二进制已替换；运行中的 mihomo 需重启后才用新内核（easyeproxy service restart）');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (o.json) {
        jsonOut({ error: msg });
        process.exitCode = 1;
        return;
      }
      fail('✗ ' + msg);
    }
  });

kernelCmd
  .command('rollback')
  .description('用 .bak 还原上一版内核')
  .action(async () => {
    const o = kernelCmd.opts<{ json?: boolean }>();
    try {
      const info = await kernelManager().rollback();
      if (o.json) return jsonOut(info);
      console.log(`✓ 已回滚到 v${info.version}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (o.json) {
        jsonOut({ error: msg });
        process.exitCode = 1;
        return;
      }
      fail('✗ ' + msg);
    }
  });

kernelCmd
  .command('install-bundled')
  .description('安装仓库内置 mihomo 内核（vendor/kernel/mihomo）到自维护目录，旧版保留 .bak')
  .action(async () => {
    const o = kernelCmd.opts<{ json?: boolean }>();
    try {
      const info = await kernelManager().installBundled();
      if (o.json) return jsonOut(info);
      console.log(`✓ 已安装内置内核 v${info.version}${info.backupVersion ? `（旧版 v${info.backupVersion} 已备份 .bak）` : ''}`);
      console.log(`  路径 : ${info.path}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (o.json) {
        jsonOut({ error: msg });
        process.exitCode = 1;
        return;
      }
      fail('✗ ' + msg);
    }
  });

// ---------------- schedule（定时更新） ----------------

const scheduleCmd = program.command('schedule').description('定时任务辅助（systemd timer 渲染）').option('--json', '输出 JSON');

scheduleCmd
  .command('timer')
  .description('输出订阅自动更新的 systemd unit（.service + .timer）')
  .option('--interval <min>', '更新间隔（分钟，默认 1440）', '1440')
  .option('--name <name>', '任务名（默认 easyproxy-profile-update）', 'easyproxy-profile-update')
  .option('--write <dir>', '写入指定目录（默认仅打印）')
  .action(async (opts: { interval?: string; name?: string; write?: string }) => {
    const o = scheduleCmd.opts<{ json?: boolean }>();
    const name = opts.name ?? 'easyproxy-profile-update';
    const intervalMin = Number(opts.interval ?? 1440);
    const home = dataRoot();
    const updateArgs = `profile update --all --reload${home !== appDataDir() ? ` --home ${home}` : ''}`;
    const serviceUnit = [
      '[Unit]',
      `Description=easyProxy 订阅自动更新 (${name})`,
      'After=network-online.target',
      'Wants=network-online.target',
      '',
      '[Service]',
      'Type=oneshot',
      `ExecStart=/usr/bin/env easyeproxy ${updateArgs}`,
      `Environment=EASYPROXY_HOME=${home}`,
      '',
      '[Install]',
      'WantedBy=timers.target',
      '',
    ].join('\n');
    const timerUnit = [
      '[Unit]',
      `Description=easyProxy 订阅自动更新定时器 (${name})`,
      '',
      '[Timer]',
      'OnBootSec=5min',
      `OnUnitActiveSec=${intervalMin}min`,
      `Unit=${name}.service`,
      'Persistent=true',
      '',
      '[Install]',
      'WantedBy=timers.target',
      '',
    ].join('\n');
    if (opts.write) {
      fs.mkdirSync(opts.write, { recursive: true });
      fs.writeFileSync(path.join(opts.write, `${name}.service`), serviceUnit, 'utf8');
      fs.writeFileSync(path.join(opts.write, `${name}.timer`), timerUnit, 'utf8');
    }
    if (o.json) return jsonOut({ name, intervalMin, service: serviceUnit, timer: timerUnit, writtenDir: opts.write ?? null });
    if (opts.write) {
      console.log(`✓ 已写入 ${opts.write}/${name}.service 与 ${name}.timer`);
      console.log(`  启用: sudo cp ${opts.write}/${name}.* /etc/systemd/system/ && sudo systemctl daemon-reload && sudo systemctl enable --now ${name}.timer`);
    } else {
      console.log('--- service ---\n' + serviceUnit + '--- timer ---\n' + timerUnit);
    }
  });

scheduleCmd
  .command('boot-sync')
  .description('输出开机同步 headless 配置的 systemd unit（从 Clash Verge 配置同步并重启 mihomo）')
  .option('--name <name>', '任务名（默认 easyproxy-boot-sync）', 'easyproxy-boot-sync')
  .option('--service <name>', 'mihomo 服务名（默认 mihomo）', 'mihomo')
  .option('--bin <path>', 'easyeproxy 可执行文件路径（默认 /usr/local/bin/easyeproxy）', '/usr/local/bin/easyeproxy')
  .option('--verge <path>', 'Clash Verge 配置路径（默认自动探测）')
  .option('--write <dir>', '写入指定目录（默认仅打印）')
  .action(async (opts: { name?: string; service?: string; bin?: string; verge?: string; write?: string }) => {
    const o = scheduleCmd.opts<{ json?: boolean }>();
    const name = opts.name ?? 'easyproxy-boot-sync';
    const serviceName = opts.service ?? 'mihomo';
    const bin = opts.bin ?? '/usr/local/bin/easyeproxy';
    const home = dataRoot();
    const baseArgs = `config sync-verge --restart --service ${serviceName}`;
    const args = `${baseArgs}${home !== appDataDir() ? ` --home ${home}` : ''}`;
    const verge = findVergeConfig({ explicit: opts.verge, home: os.homedir() }) ?? (opts.verge || null);
    const unit = [
      '[Unit]',
      `Description=easyProxy 开机同步 headless 配置 (${name})`,
      `After=network-online.target ${serviceName}.service`,
      'Wants=network-online.target',
      '',
      '[Service]',
      'Type=oneshot',
      `ExecStart=${bin} ${args}`,
      `Environment=EASYPROXY_HOME=${home}`,
      `Environment=EASYPROXY_SYSTEM_DIR=${systemDir()}`,
      ...(verge ? [`Environment=EASYPROXY_VERGE_CONFIG=${verge}`] : []),
      '',
      '[Install]',
      'WantedBy=multi-user.target',
      '',
    ].join('\n');
    if (opts.write) {
      fs.mkdirSync(opts.write, { recursive: true });
      fs.writeFileSync(path.join(opts.write, `${name}.service`), unit, 'utf8');
    }
    if (o.json) return jsonOut({ name, unit, writtenDir: opts.write ?? null });
    if (opts.write) {
      console.log(`✓ 已写入 ${opts.write}/${name}.service`);
      console.log(`  启用: sudo cp ${opts.write}/${name}.service /etc/systemd/system/ && sudo systemctl daemon-reload && sudo systemctl enable ${name}.service`);
    } else {
      console.log(unit);
    }
  });

program.parseAsync(process.argv).catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});

export { HttpTransport, UnixTransport, compareVersions };
