export type ProfileType = 'remote' | 'local' | 'manual';

export interface ProfileOption {
  /** 自动更新间隔（分钟），0 表示不自动更新 */
  updateInterval?: number;
  /** 允许自动更新 */
  allowAutoUpdate?: boolean;
  /** 覆盖项 uid 引用 */
  merge?: string;
  rules?: string;
  proxies?: string;
  groups?: string;
}

export interface ProfileItem {
  uid: string;
  type: ProfileType;
  name: string;
  /** profiles/ 下的文件名（不含路径） */
  file: string;
  /** 远程订阅 URL（type=remote） */
  url?: string;
  desc?: string;
  updated?: number;
  /** 订阅信息（流量/到期等） */
  extra?: {
    upload?: number;
    download?: number;
    total?: number;
    expire?: number;
  };
  option?: ProfileOption;
  /** 各分组的选中节点（可选快照） */
  selected?: Array<{ name: string; now: string }>;
}

export interface ProfilesManifest {
  current?: string;
  items: ProfileItem[];
  /** 覆盖项 uid 约定：固定 uid 的 4 个模板 */
  overrides?: OverrideRefs;
}

export interface OverrideRefs {
  merge: string;
  rules: string;
  proxies: string;
  groups: string;
}

export const DEFAULT_OVERRIDE_REFS: OverrideRefs = {
  merge: 'Merge',
  rules: 'Rules',
  proxies: 'Proxies',
  groups: 'Groups',
};

export const OVERRIDE_FILE_NAMES: Record<keyof OverrideRefs, string> = {
  merge: 'Merge.yaml',
  rules: 'Rules.yaml',
  proxies: 'Proxies.yaml',
  groups: 'Groups.yaml',
};

export interface OverrideLayers {
  merge?: Record<string, unknown>;
  rules?: { prepend?: string[]; append?: string[]; delete?: string[] };
  proxies?: { prepend?: unknown[]; append?: unknown[]; delete?: string[] };
  groups?: { prepend?: unknown[]; append?: unknown[]; delete?: string[] };
}
