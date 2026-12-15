/** TUI 主题（深色为主，Light 仅调整少量语义色）。 */
export interface Theme {
  name: string;
  /** 主色：选中/主操作 */
  primary: string;
  /** 辅色：规则/上传 */
  accent: string;
  /** 正常/低延迟 */
  good: string;
  /** 警告/中延迟 */
  warn: string;
  /** 错误/高延迟 */
  bad: string;
  /** 次要文字 */
  dim: string;
  /** 主文字 */
  text: string;
  /** 边框 */
  border: string;
  /** 面板选中底色 */
  selected: string;
}

export const darkTheme: Theme = {
  name: 'dark',
  primary: '#60a5fa',
  accent: '#818cf8',
  good: '#34d399',
  warn: '#fbbf24',
  bad: '#f87171',
  dim: '#6b7280',
  text: '#e5e7eb',
  border: '#334155',
  selected: '#1e3a5f',
};

export const lightTheme: Theme = {
  ...darkTheme,
  name: 'light',
  text: '#1f2937',
  dim: '#6b7280',
  border: '#cbd5e1',
  selected: '#dbeafe',
};

export function themeByName(name: string | undefined): Theme {
  return name === 'light' ? lightTheme : darkTheme;
}

/** 延迟徽章分级：good <60ms、mid <150ms、更高为 bad。 */
export function delayLevel(ms: number | undefined): 'good' | 'warn' | 'bad' | 'none' {
  if (ms === undefined || ms === null || ms <= 0) return 'none';
  if (ms < 60) return 'good';
  if (ms < 150) return 'warn';
  return 'bad';
}

export function formatDelay(ms: number | undefined): string {
  if (ms === undefined || ms === null || ms <= 0) return '—';
  return `${ms} ms`;
}

export function levelColor(theme: Theme, level: 'good' | 'warn' | 'bad' | 'none'): string {
  if (level === 'good') return theme.good;
  if (level === 'warn') return theme.warn;
  if (level === 'bad') return theme.bad;
  return theme.dim;
}

// CJK/全角宽字符范围，用于终端显示宽度估算
const WIDE_RE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/;

export function charWidth(ch: string): number {
  return WIDE_RE.test(ch) ? 2 : 1;
}

export function displayWidth(s: string): number {
  let w = 0;
  for (const ch of s) w += charWidth(ch);
  return w;
}

/** 截断字符串到显示宽度，超出用单个省略号。 */
export function truncateDisplay(s: string, width: number): string {
  if (width <= 0) return '';
  if (displayWidth(s) <= width) return s;
  let w = 0;
  let out = '';
  const chars = [...s];
  for (const ch of chars) {
    const cw = charWidth(ch);
    if (w + cw > width - 1) break;
    out += ch;
    w += cw;
  }
  return out + '…';
}

export function padDisplay(s: string, width: number, align: 'left' | 'right' = 'left'): string {
  const t = truncateDisplay(s, width);
  const pad = ' '.repeat(Math.max(0, width - displayWidth(t)));
  return align === 'right' ? pad + t : t + pad;
}
