/**
 * 延迟测试：用当前生效的代理出口访问轻量探测地址，测一次往返耗时。
 *
 * 请求从扩展页面发出，走的是 chrome.proxy 已经写入的设置，
 * 所以直连 / 系统代理 / 自定义代理测到的都是「此刻真实的出口」。
 * 用 no-cors + 不读响应体，既不需要额外权限，也能在响应头到达时就结束计时。
 */

export interface LatencyEndpoint {
  url: string;
  /** 结果里展示的来源，便于判断测的是哪条线路 */
  label: string;
}

/** 按顺序回退：前一个站点在当前网络下不可达时，换下一个继续测 */
export const LATENCY_ENDPOINTS: readonly LatencyEndpoint[] = [
  { url: 'https://cp.cloudflare.com/generate_204', label: 'Cloudflare' },
  { url: 'https://www.gstatic.com/generate_204', label: 'Google' },
  { url: 'https://www.baidu.com/robots.txt', label: '百度' },
];

export type LatencyResult =
  | { ok: true; ms: number; endpoint: string; url: string }
  | { ok: false; message: string };

export type LatencyGrade = 'good' | 'fair' | 'slow';

export interface LatencyOptions {
  /** 单次探测超时，默认 1800ms */
  timeoutMs?: number;
  /** 同一个地址最多探测几次（取最小值），默认 3 次 */
  attempts?: number;
  /** 自定义探测目标；默认是下面的公网轻量站点 */
  endpoints?: readonly LatencyEndpoint[];
  /** 中止整轮测试（重复点击、关闭弹窗） */
  signal?: AbortSignal;
  fetcher?: (url: string, init: RequestInit) => Promise<unknown>;
  now?: () => number;
}

/**
 * 把当前标签页的链接变成探测目标：只保留 origin，用 HEAD 测往返，
 * 不下载页面内容，也不受页面路径与查询参数影响。
 */
export function pageEndpoint(url: string): LatencyEndpoint | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.hostname === '') return null;
    return { url: `${parsed.origin}/`, label: '当前页面' };
  } catch {
    return null;
  }
}

/** 阈值只用于着色：200ms 内算顺畅，500ms 以上算慢 */
export function gradeLatency(ms: number): LatencyGrade {
  if (ms < 200) return 'good';
  if (ms < 500) return 'fair';
  return 'slow';
}

/**
 * 依次尝试探测地址：第一个能连通的站点再补测几次，取最小值作为延迟。
 * 首次探测包含 DNS 与 TLS 握手，所以后续补测的数字才更接近线路延迟。
 */
export async function measureLatency(options: LatencyOptions = {}): Promise<LatencyResult> {
  const fetcher = options.fetcher ?? ((url, init) => fetch(url, init));
  const clock = options.now ?? (() => performance.now());
  const timeoutMs = options.timeoutMs ?? 1800;
  const attempts = Math.max(1, options.attempts ?? 3);
  const signal = options.signal;
  const endpoints = options.endpoints ?? LATENCY_ENDPOINTS;

  for (const endpoint of endpoints) {
    const samples: number[] = [];

    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (signal?.aborted) return { ok: false, message: '测试已取消' };

      const sample = await probe(endpoint.url, timeoutMs, fetcher, clock, signal);
      if (sample === null) {
        // 超时或被外部取消：该地址不通，换下一个；取消则直接结束
        if (signal?.aborted) return { ok: false, message: '测试已取消' };
        break;
      }
      samples.push(sample);
    }

    if (samples.length > 0) {
      return {
        ok: true,
        ms: Math.round(Math.min(...samples)),
        endpoint: endpoint.label,
        url: endpoint.url,
      };
    }
  }

  return { ok: false, message: '测试站点均无法访问，请检查网络或代理' };
}

async function probe(
  url: string,
  timeoutMs: number,
  fetcher: (url: string, init: RequestInit) => Promise<unknown>,
  clock: () => number,
  signal: AbortSignal | undefined,
): Promise<number | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);
  const forwardAbort = (): void => {
    controller.abort();
  };
  signal?.addEventListener('abort', forwardAbort, { once: true });

  const started = clock();
  try {
    await fetcher(url, {
      method: 'HEAD',
      mode: 'no-cors',
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'follow',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
    });
    return clock() - started;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forwardAbort);
  }
}
