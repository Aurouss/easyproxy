import { useCallback, useEffect, useRef, useState } from 'react';
import { useInput, type Key } from 'ink';

/**
 * 带 `isActive` 的按键处理。ink 的 useInput 每次渲染都会重新订阅，
 * 这里用 ref 稳定 handler，避免不必要的重绑。
 */
export function useKey(handler: (input: string, key: Key) => void, isActive = true): void {
  const ref = useRef(handler);
  ref.current = handler;
  useInput((input, key) => ref.current(input, key), { isActive });
}

/**
 * 输入框按键处理：ink 会把连续的 backspace 合并进 input（如 "\x7F\x7F\x7F"），
 * 这里统一返回「删除几个字符」或「追加的文本」。
 */
export function editTextAction(input: string, key: Key): { kind: 'backspace'; count: number } | { kind: 'append'; text: string } | null {
  if (key.backspace || key.delete) return { kind: 'backspace', count: 1 };
  if (!input || key.ctrl) return null;
  const bsCount = (input.match(/[\x7f\x08]/g) ?? []).length;
  if (bsCount > 0) return { kind: 'backspace', count: bsCount };
  return { kind: 'append', text: input };
}

/** 异步加载的 loading/error 状态，无外部状态库。 */
export interface AsyncState<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
}

export function useAsync<T>(loader: () => Promise<T>, deps: unknown[] = []): AsyncState<T> & { reload: () => void } {
  const [state, setState] = useState<AsyncState<T>>({ data: null, loading: true, error: null });
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    let alive = true;
    setState((s) => ({ ...s, loading: true }));
    loader()
      .then((data) => {
        if (alive) setState({ data, loading: false, error: null });
      })
      .catch((err: unknown) => {
        if (alive) setState({ data: null, loading: false, error: err instanceof Error ? err.message : String(err) });
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  return { ...state, reload };
}
