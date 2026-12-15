import fs from 'node:fs';
import path from 'node:path';
import { parseDocument, stringify } from 'yaml';

export interface YamlReadResult {
  doc: unknown;
  raw: string;
}

/** 读取 YAML 文件并解析；文件不存在返回 null。 */
export function readYamlFile(file: string): YamlReadResult | null {
  if (!fs.existsSync(file)) return null;
  const raw = fs.readFileSync(file, 'utf8');
  const doc = parseDocument(raw);
  if (doc.errors.length > 0) {
    throw new Error(`YAML 解析失败 (${file}): ${doc.errors[0]?.message}`);
  }
  return { doc: doc.toJS(), raw };
}

/** 解析 YAML 字符串，失败抛出带行号的错误。 */
export function parseYaml(raw: string, label = 'yaml'): unknown {
  const doc = parseDocument(raw);
  if (doc.errors.length > 0) {
    const e = doc.errors[0]!;
    throw new Error(`YAML 解析失败 (${label}): ${e.message}`);
  }
  return doc.toJS();
}

/** 把对象序列化为 YAML 字符串（保持干净缩进）。 */
export function dumpYaml(value: unknown): string {
  return stringify(value, { lineWidth: 0 });
}

/** 原子写文件（写临时文件后 rename），保证不出现半截配置。 */
export function writeFileAtomic(file: string, content: string, mode?: number): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, content, mode !== undefined ? { encoding: 'utf8', mode } : 'utf8');
  fs.renameSync(tmp, file);
}

/** 写 YAML 文件（原子）。 */
export function writeYamlFile(file: string, value: unknown, mode?: number): void {
  writeFileAtomic(file, dumpYaml(value), mode);
}

/** 递归深合并两个普通对象；数组与标量以后者覆盖前者。 */
export function deepMerge<T>(base: T, override: unknown): T {
  if (override === undefined) return base;
  if (isPlainObject(base) && isPlainObject(override)) {
    const out: Record<string, unknown> = { ...base };
    for (const [k, v] of Object.entries(override)) {
      if (v === undefined) continue;
      out[k] = k in out ? deepMerge(out[k], v) : v;
    }
    return out as T;
  }
  return override as T;
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 确保目录存在。 */
export function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

/** 判断文件是否可读存在。 */
export function exists(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.F_OK);
    return true;
  } catch {
    return false;
  }
}
