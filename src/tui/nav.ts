export type PageId =
  | 'dashboard'
  | 'proxies'
  | 'rules'
  | 'logs'
  | 'profiles'
  | 'config'
  | 'kernel'
  | 'settings';

export interface NavItem {
  id: PageId;
  label: string;
  group: 'main' | 'config';
  /** 左栏图标（字符） */
  icon: string;
}

export const NAV_ITEMS: NavItem[] = [
  { id: 'dashboard', label: '仪表盘', group: 'main', icon: '◉' },
  { id: 'proxies', label: '代理', group: 'main', icon: '⇄' },
  { id: 'rules', label: '规则', group: 'main', icon: '▤' },
  { id: 'logs', label: '日志', group: 'main', icon: '≡' },
  { id: 'profiles', label: '订阅', group: 'main', icon: '⇩' },
  { id: 'config', label: '配置编辑', group: 'config', icon: '⚙' },
  { id: 'kernel', label: '内核', group: 'config', icon: '◯' },
  { id: 'settings', label: '设置', group: 'config', icon: '⚡' },
];

export function nextPage(current: PageId, delta: 1 | -1): PageId {
  const idx = NAV_ITEMS.findIndex((n) => n.id === current);
  const next = (idx + delta + NAV_ITEMS.length) % NAV_ITEMS.length;
  return NAV_ITEMS[next]!.id;
}

export function pageLabel(id: PageId): string {
  return NAV_ITEMS.find((n) => n.id === id)?.label ?? id;
}
