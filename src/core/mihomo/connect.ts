import { MihomoClient, parseEndpoint } from './client.js';

export interface EndpointCandidate {
  endpoint: string;
  secret?: string;
  label: string;
}

export interface ConnectOptions {
  endpoint?: string;
  secret?: string;
  timeoutMs?: number;
}

async function probe(endpoint: string, secret: string | undefined, timeoutMs: number): Promise<boolean> {
  try {
    const client = new MihomoClient({ endpoint, secret, timeoutMs });
    await client.version();
    return true;
  } catch {
    return false;
  }
}

/**
 * 按候选顺序探测第一个可用的 mihomo 控制接口。
 * 候选优先级：显式 endpoint > unix socket > 127.0.0.1:9090。
 */
export async function connectMihomo(
  candidates: EndpointCandidate[],
  timeoutMs = 1500,
): Promise<{ client: MihomoClient; endpoint: string } | null> {
  for (const cand of candidates) {
    if (!cand.endpoint) continue;
    const ok = await probe(cand.endpoint, cand.secret, timeoutMs);
    if (ok) {
      return { client: new MihomoClient({ endpoint: cand.endpoint, secret: cand.secret, timeoutMs }), endpoint: cand.endpoint };
    }
  }
  return null;
}

export function normalizeEndpoint(raw: string): string {
  const t = raw.trim();
  if (!t) throw new Error('endpoint 不能为空');
  parseEndpoint(t); // 校验格式
  return t;
}
