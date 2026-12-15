import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  appDataDir,
  profilesDir,
  profilesManifestPath,
} from '../paths.js';
import { exists, parseYaml, readYamlFile, writeYamlFile } from '../yaml.js';
import {
  DEFAULT_OVERRIDE_REFS,
  OVERRIDE_FILE_NAMES,
  type OverrideLayers,
  type OverrideRefs,
  type ProfileItem,
  type ProfileOption,
  type ProfilesManifest,
} from './types.js';

export function newUid(): string {
  return randomBytes(12).toString('base64url').slice(0, 12);
}

export class ProfileStore {
  readonly root: string;
  readonly profilesDir: string;

  constructor(root?: string) {
    this.root = root ?? appDataDir();
    this.profilesDir = root ? path.join(root, 'profiles') : profilesDir();
  }

  private get manifestPath(): string {
    return path.join(this.root, 'profiles.yaml');
  }

  /** 读取清单；不存在则创建默认（含 4 个覆盖项模板引用）。 */
  load(): ProfilesManifest {
    if (!exists(this.manifestPath)) {
      const manifest: ProfilesManifest = {
        items: [],
        overrides: { ...DEFAULT_OVERRIDE_REFS },
      };
      this.save(manifest);
      this.ensureOverrideTemplates(manifest.overrides!);
      return manifest;
    }
    const res = readYamlFile(this.manifestPath);
    const raw = (res?.doc ?? {}) as Partial<ProfilesManifest>;
    const manifest: ProfilesManifest = {
      current: raw.current,
      items: Array.isArray(raw.items) ? raw.items : [],
      overrides: raw.overrides ?? { ...DEFAULT_OVERRIDE_REFS },
    };
    // 补齐缺失的覆盖项模板
    this.ensureOverrideTemplates(manifest.overrides!);
    return manifest;
  }

  save(manifest: ProfilesManifest): void {
    writeYamlFile(this.manifestPath, manifest);
  }

  /** 确保四个覆盖项文件存在（默认空模板）。 */
  ensureOverrideTemplates(refs: OverrideRefs): void {
    const defaults: Record<keyof OverrideRefs, string> = {
      merge: '# Merge override\n',
      rules: 'prepend: []\nappend: []\ndelete: []\n',
      proxies: 'prepend: []\nappend: []\ndelete: []\n',
      groups: 'prepend: []\nappend: []\ndelete: []\n',
    };
    for (const key of ['merge', 'rules', 'proxies', 'groups'] as const) {
      const file = path.join(this.profilesDir, OVERRIDE_FILE_NAMES[key]);
      if (!exists(file)) {
        fs.mkdirSync(this.profilesDir, { recursive: true });
        fs.writeFileSync(file, defaults[key], 'utf8');
      }
      void refs[key];
    }
  }

  list(): ProfileItem[] {
    return this.load().items;
  }

  current(): ProfileItem | null {
    const m = this.load();
    if (!m.current) return null;
    return m.items.find((i) => i.uid === m.current) ?? null;
  }

  find(uidOrName: string): ProfileItem | null {
    const m = this.load();
    return m.items.find((i) => i.uid === uidOrName || i.name === uidOrName) ?? null;
  }

  /** 读取某个 profile 的原始订阅 YAML 文本。 */
  readContent(item: ProfileItem): string | null {
    const file = path.join(this.profilesDir, item.file);
    if (!exists(file)) return null;
    return fs.readFileSync(file, 'utf8');
  }

  /** 写入某个 profile 的原始内容（订阅原文或手动配置）。 */
  writeContent(uid: string, content: string): void {
    const m = this.load();
    const item = m.items.find((i) => i.uid === uid);
    if (!item) throw new Error(`找不到 profile: ${uid}`);
    fs.mkdirSync(this.profilesDir, { recursive: true });
    fs.writeFileSync(path.join(this.profilesDir, item.file), content, 'utf8');
    item.updated = Date.now();
    this.save(m);
  }

  /** 新增远程订阅（只登记元数据，内容由调用方拉取后 writeContent）。 */
  addRemote(opts: { name: string; url: string; uid?: string; option?: ProfileOption }): ProfileItem {
    const m = this.load();
    const uid = opts.uid ?? newUid();
    const item: ProfileItem = {
      uid,
      type: 'remote',
      name: opts.name,
      file: `${uid}.yaml`,
      url: opts.url,
      option: { updateInterval: 1440, allowAutoUpdate: true, ...opts.option },
    };
    m.items.push(item);
    this.save(m);
    return item;
  }

  /** 新增手工配置（本地/手动）。 */
  addManual(opts: { name: string; content: string; type?: 'local' | 'manual'; uid?: string }): ProfileItem {
    const m = this.load();
    const uid = opts.uid ?? newUid();
    const item: ProfileItem = {
      uid,
      type: opts.type ?? 'manual',
      name: opts.name,
      file: `${uid}.yaml`,
      updated: Date.now(),
    };
    fs.mkdirSync(this.profilesDir, { recursive: true });
    fs.writeFileSync(path.join(this.profilesDir, item.file), opts.content, 'utf8');
    m.items.push(item);
    this.save(m);
    return item;
  }

  remove(uidOrName: string): boolean {
    const m = this.load();
    const idx = m.items.findIndex((i) => i.uid === uidOrName || i.name === uidOrName);
    if (idx < 0) return false;
    const [item] = m.items.splice(idx, 1);
    if (item) {
      const file = path.join(this.profilesDir, item.file);
      try {
        if (exists(file)) fs.unlinkSync(file);
      } catch {
        /* ignore */
      }
    }
    if (m.current === uidOrName) m.current = m.items[0]?.uid;
    this.save(m);
    return true;
  }

  setCurrent(uidOrName: string): void {
    const m = this.load();
    const item = m.items.find((i) => i.uid === uidOrName || i.name === uidOrName);
    if (!item) throw new Error(`找不到 profile: ${uidOrName}`);
    m.current = item.uid;
    this.save(m);
  }

  /** 更新 profile 的 extra（流量/到期）。 */
  setExtra(uid: string, extra: ProfileItem['extra']): void {
    const m = this.load();
    const item = m.items.find((i) => i.uid === uid);
    if (!item) throw new Error(`找不到 profile: ${uid}`);
    item.extra = extra;
    this.save(m);
  }

  /** 读取四个覆盖层。 */
  readOverrides(): OverrideLayers {
    const m = this.load();
    const refs = m.overrides ?? DEFAULT_OVERRIDE_REFS;
    const layers: OverrideLayers = {};
    const mergeFile = path.join(this.profilesDir, OVERRIDE_FILE_NAMES.merge);
    if (exists(mergeFile)) {
      const res = readYamlFile(mergeFile);
      if (res && res.doc !== null && typeof res.doc === 'object') layers.merge = res.doc as Record<string, unknown>;
    }
    for (const key of ['rules', 'proxies', 'groups'] as const) {
      const file = path.join(this.profilesDir, OVERRIDE_FILE_NAMES[key]);
      if (!exists(file)) continue;
      const res = readYamlFile(file);
      if (res && res.doc !== null && typeof res.doc === 'object') {
        (layers as Record<string, unknown>)[key] = res.doc;
      }
    }
    void refs;
    return layers;
  }

  /** 写入某个覆盖层。 */
  writeOverride(key: keyof OverrideRefs, content: string): void {
    fs.mkdirSync(this.profilesDir, { recursive: true });
    // 校验 YAML 合法后再落盘
    if (content.trim()) {
      try {
        parseYaml(content, `覆盖层 ${key}`);
      } catch (err) {
        throw err;
      }
    }
    fs.writeFileSync(path.join(this.profilesDir, OVERRIDE_FILE_NAMES[key]), content, 'utf8');
  }
}
