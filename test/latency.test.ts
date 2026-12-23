import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { LATENCY_ENDPOINTS, gradeLatency, measureLatency, pageEndpoint } from '../src/latency.ts';

const [first, second] = LATENCY_ENDPOINTS;

describe('延迟测试', () => {
  it('同一地址多次探测取最小值', async () => {
    const durations = [120, 40, 260];
    let elapsed = 0;
    let calls = 0;
    const fetcher = async (): Promise<void> => {
      elapsed += durations[calls] ?? 0;
      calls += 1;
    };

    const result = await measureLatency({ attempts: 3, fetcher, now: () => elapsed });

    assert.equal(calls, 3);
    assert.deepEqual(result, {
      ok: true,
      ms: 40,
      endpoint: first?.label,
      url: first?.url,
    });
  });

  it('首个站点不通时回退到下一个', async () => {
    const calls: string[] = [];
    const fetcher = async (url: string): Promise<void> => {
      calls.push(url);
      if (url === first?.url) throw new Error('blocked');
    };

    const result = await measureLatency({ attempts: 2, fetcher, now: () => 0 });

    assert.equal(result.ok, true);
    assert.equal(result.ok ? result.endpoint : '', second?.label);
    assert.deepEqual(calls, [first?.url, second?.url, second?.url]);
  });

  it('所有站点都不通时给出错误说明', async () => {
    const result = await measureLatency({
      attempts: 1,
      fetcher: async () => {
        throw new Error('blocked');
      },
      now: () => 0,
    });

    assert.deepEqual(result, { ok: false, message: '测试站点均无法访问，请检查网络或代理' });
  });

  it('单次探测超时算作失败', async () => {
    const fetcher = (_url: string, init: RequestInit): Promise<never> =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          reject(new Error('timeout'));
        });
      });

    const result = await measureLatency({ attempts: 1, timeoutMs: 5, fetcher, now: () => 0 });

    assert.equal(result.ok, false);
  });

  it('外部中止时立即返回，不再发请求', async () => {
    const controller = new AbortController();
    controller.abort();
    let calls = 0;

    const result = await measureLatency({
      signal: controller.signal,
      fetcher: async () => {
        calls += 1;
      },
      now: () => 0,
    });

    assert.deepEqual(result, { ok: false, message: '测试已取消' });
    assert.equal(calls, 0);
  });

  it('按延迟分档着色', () => {
    assert.equal(gradeLatency(199), 'good');
    assert.equal(gradeLatency(200), 'fair');
    assert.equal(gradeLatency(499), 'fair');
    assert.equal(gradeLatency(500), 'slow');
  });

  it('当前页面链接收敛成 origin 探测目标', () => {
    assert.deepEqual(pageEndpoint('https://example.com/news/1?x=2#top'), {
      url: 'https://example.com/',
      label: '当前页面',
    });
    assert.deepEqual(pageEndpoint('http://127.0.0.1:8080/a/b'), {
      url: 'http://127.0.0.1:8080/',
      label: '当前页面',
    });
    assert.equal(pageEndpoint('chrome://newtab'), null);
    assert.equal(pageEndpoint('about:blank'), null);
    assert.equal(pageEndpoint('不是链接'), null);
  });

  it('自定义探测目标生效，并用 HEAD 测往返', async () => {
    const target = { url: 'https://example.com/', label: '当前页面' };
    const seen: Array<{ url: string; init: RequestInit }> = [];
    const fetcher = async (url: string, init: RequestInit): Promise<void> => {
      seen.push({ url, init });
    };

    let elapsed = 0;
    const result = await measureLatency({ endpoints: [target], attempts: 1, fetcher, now: () => (elapsed += 12) });

    assert.deepEqual(result, { ok: true, ms: 12, endpoint: '当前页面', url: target.url });
    assert.equal(seen.length, 1);
    assert.equal(seen[0]?.url, target.url);
    assert.equal(seen[0]?.init.method, 'HEAD');
    assert.equal(seen[0]?.init.cache, 'no-store');
  });
});
