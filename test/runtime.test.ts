import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { CONFIG_STORAGE_KEY } from '../src/config.ts';
import type { ControllerState, ProxyErrorDetails } from '../src/controller/types.ts';
import { chromeBadgeApi, chromeProxyApi, chromeStorageAdapter } from '../src/runtime/adapters.ts';
import { BADGE_COLORS, badgeFor } from '../src/runtime/badge.ts';
import { createRuntime } from '../src/runtime/runtime.ts';
import { createFakeChrome } from './helpers/fake-chrome.ts';

function stateOf(patch: Partial<ControllerState> = {}): ControllerState {
  return {
    authority: 'self',
    desiredProfile: 'direct',
    appliedProfile: 'direct',
    appliedHash: 'direct',
    appliedAt: 1,
    effectiveMode: 'direct',
    lastError: null,
    proxyError: null,
    ...patch,
  };
}

describe('chrome 适配层', () => {
  it('storage 适配器把 StorageArea 语义映射成键值读写', async () => {
    const fake = createFakeChrome();
    const adapter = chromeStorageAdapter(fake.storageArea);

    assert.equal(await adapter.get('k'), undefined);
    await adapter.set('k', { a: 1 });
    assert.deepEqual(await adapter.get('k'), { a: 1 });
    await adapter.remove('k');
    assert.equal(await adapter.get('k'), undefined);
  });

  it('chrome 没有 clear / onChange / onProxyError 时不伪造依赖', () => {
    const minimal = chromeProxyApi({
      settings: {
        get: async () => ({ value: { mode: 'direct' }, levelOfControl: 'controllable_by_this_extension' }),
        set: async () => undefined,
      },
    });

    assert.equal(minimal.settings.clear, undefined);
    assert.equal(minimal.settings.onChange, undefined);
    assert.equal(minimal.onProxyError, undefined);
  });

  it('clear 存在时能透传', async () => {
    const fake = createFakeChrome();
    const api = chromeProxyApi(fake.proxy);

    await api.settings.clear?.({ scope: 'regular' });

    assert.equal(fake.settings.clears, 1);
  });

  it('onChange / onProxyError 的注册与注销都真正生效（不泄漏监听）', () => {
    const fake = createFakeChrome();
    const api = chromeProxyApi(fake.proxy);

    let changes = 0;
    const onChange = (): void => {
      changes += 1;
    };
    api.settings.onChange?.addListener(onChange);
    fake.settings.emitChange();
    assert.equal(changes, 1);
    api.settings.onChange?.removeListener(onChange);
    fake.settings.emitChange();
    assert.equal(changes, 1);

    const seen: Array<{ fatal: boolean; error: string }> = [];
    const onError = (details: ProxyErrorDetails): void => {
      seen.push({ fatal: details.fatal, error: details.error ?? '' });
    };
    api.onProxyError?.addListener(onError);
    fake.errors.emit({ fatal: false, error: 'ERR_TUNNEL_CONNECTION_FAILED' });
    assert.deepEqual(seen, [{ fatal: false, error: 'ERR_TUNNEL_CONNECTION_FAILED' }]);
    assert.equal(fake.errors.listenerCount, 1);

    api.onProxyError?.removeListener(onError);
    assert.equal(fake.errors.listenerCount, 0, '适配层包装后仍必须能注销');
  });

  it('角标适配器调用 chrome.action 的 setBadgeText，而不是自定义的 setText', async () => {
    const calls: string[] = [];
    const badge = chromeBadgeApi({
      setBadgeText: (details) => {
        calls.push(`text:${details.text}`);
      },
      setBadgeBackgroundColor: (details) => {
        calls.push(`color:${details.color}`);
      },
      setTitle: (details) => {
        calls.push(`title:${details.title}`);
      },
    });

    await badge.setText({ text: 'SYST' });
    await badge.setBackgroundColor?.({ color: '#1B6E3C' });
    await badge.setTitle?.({ title: 'SimpleProxy' });

    assert.deepEqual(calls, ['text:SYST', 'color:#1B6E3C', 'title:SimpleProxy']);
  });

  it('chrome.action 缺少可选方法时安静跳过，不抛错', async () => {
    const badge = chromeBadgeApi({ setBadgeText: () => undefined });

    await badge.setText({ text: 'X' });
    await badge.setBackgroundColor?.({ color: '#000000' });
    await badge.setTitle?.({ title: 't' });
  });
});

describe('角标', () => {
  it('直连、系统代理与自定义各用一个首字母', () => {
    const direct = badgeFor(stateOf(), 'direct');
    assert.equal(direct.text, 'D');
    assert.equal(direct.color, BADGE_COLORS.normal);
    assert.match(direct.title, /直连/);

    const system = badgeFor(stateOf({ effectiveMode: 'system' }), 'system');
    assert.equal(system.text, 'S');
    assert.match(system.title, /系统代理/);

    const custom = badgeFor(stateOf({ effectiveMode: 'fixed_servers' }), 'custom');
    assert.equal(custom.text, 'C');
    assert.match(custom.title, /自定义/);
  });

  it('还没读到配置时不显示文字，而不是假装直连', () => {
    const spec = badgeFor(stateOf(), null);
    assert.equal(spec.text, '');
    assert.equal(spec.color, BADGE_COLORS.idle);
  });

  it('冲突优先于正常态', () => {
    assert.equal(badgeFor(stateOf({ authority: 'locked' }), 'direct').text, 'L');
    assert.equal(badgeFor(stateOf({ authority: 'other' }), 'direct').text, '!');
    assert.equal(badgeFor(stateOf({ authority: 'other' }), 'direct').color, BADGE_COLORS.warning);
  });

  it('读不到代理配置时显示问号', () => {
    const spec = badgeFor(stateOf({ authority: 'unknown' }), 'system');
    assert.equal(spec.text, '?');
    assert.equal(spec.color, BADGE_COLORS.idle);
  });

  it('致命代理错误压过模式缩写', () => {
    const spec = badgeFor(
      stateOf({ proxyError: { fatal: true, error: 'net::ERR_PROXY_CONNECTION_FAILED', details: '' } }),
      'system',
    );
    assert.equal(spec.text, 'ERR');
    assert.equal(spec.color, BADGE_COLORS.danger);
  });
});

describe('createRuntime 装配', () => {
  it('apply 打通存储→写入→角标', async () => {
    const fake = createFakeChrome();
    const runtime = createRuntime({ storageArea: fake.storageArea, proxy: fake.proxy, badge: fake.badge });

    const result = await runtime.apply();

    assert.equal(result.status, 'applied');
    assert.deepEqual(fake.settings.writes, [{ mode: 'direct' }]);
    assert.equal(fake.badge.lastText, 'D');
    assert.equal(fake.badge.colors.at(-1), BADGE_COLORS.normal);
    runtime.dispose();
  });

  it('存储里选了系统代理时直接生效', async () => {
    const fake = createFakeChrome();
    fake.storageArea.data.set(CONFIG_STORAGE_KEY, {
      schemaVersion: 4,
      mode: 'system',
      proxy: null,
      excludes: [],
    });
    const runtime = createRuntime({ storageArea: fake.storageArea, proxy: fake.proxy, badge: fake.badge });

    await runtime.apply();

    assert.deepEqual(fake.settings.writes, [{ mode: 'system' }]);
    assert.equal(fake.badge.lastText, 'S');
    runtime.dispose();
  });

  it('有排除清单时写入 PAC，未排除的流量仍走代理', async () => {
    const fake = createFakeChrome();
    fake.storageArea.data.set(CONFIG_STORAGE_KEY, {
      schemaVersion: 4,
      mode: 'system',
      proxy: { type: 'http', host: '127.0.0.1', port: 7890, username: '', password: '' },
      excludes: ['example.com'],
    });
    const runtime = createRuntime({ storageArea: fake.storageArea, proxy: fake.proxy, badge: fake.badge });

    const result = await runtime.apply();

    assert.equal(result.status, 'applied');
    const written = fake.settings.writes.at(-1) as { mode: string; pacScript?: { data?: string } };
    assert.equal(written.mode, 'pac_script');
    assert.match(written.pacScript?.data ?? '', /PROXY 127\.0\.0\.1:7890/);
    assert.equal(fake.badge.lastText, 'S');
    runtime.dispose();
  });

  it('旧配置在 apply 时被写回新结构', async () => {
    const fake = createFakeChrome();
    fake.storageArea.data.set(CONFIG_STORAGE_KEY, {
      schemaVersion: 3,
      activeProfile: 'system',
      profiles: { system: { type: 'system' } },
    });
    const runtime = createRuntime({ storageArea: fake.storageArea, proxy: fake.proxy });

    await runtime.apply();

    assert.deepEqual(fake.storageArea.data.get(CONFIG_STORAGE_KEY), {
      schemaVersion: 4,
      mode: 'system',
      proxy: null,
      excludes: [],
    });
    assert.deepEqual(fake.settings.writes, [{ mode: 'system' }]);
    runtime.dispose();
  });

  it('重复 apply 不重复写入', async () => {
    const fake = createFakeChrome();
    const runtime = createRuntime({ storageArea: fake.storageArea, proxy: fake.proxy });

    await runtime.apply();
    const second = await runtime.apply();

    assert.equal(second.status, 'unchanged');
    assert.equal(fake.settings.writes.length, 1);
    runtime.dispose();
  });

  it('被接管时角标告警，且不写代理', async () => {
    const fake = createFakeChrome({ levelOfControl: 'controlled_by_other_extensions' });
    const runtime = createRuntime({ storageArea: fake.storageArea, proxy: fake.proxy, badge: fake.badge });

    const result = await runtime.apply();

    assert.equal(result.status, 'blocked');
    assert.equal(fake.settings.writes.length, 0);
    assert.equal(fake.badge.lastText, '!');
    runtime.dispose();
  });

  it('投递 takeOver 后能强制写入', async () => {
    const fake = createFakeChrome({ levelOfControl: 'controlled_by_other_extensions' });
    const runtime = createRuntime({ storageArea: fake.storageArea, proxy: fake.proxy, badge: fake.badge });

    const result = await runtime.apply({ takeOver: true });

    assert.equal(result.status, 'applied');
    assert.deepEqual(fake.settings.writes, [{ mode: 'direct' }]);
    assert.equal(fake.badge.lastText, 'D');
    runtime.dispose();
  });

  it('dispose 后代理与错误监听都被移除', () => {
    const fake = createFakeChrome();
    const runtime = createRuntime({ storageArea: fake.storageArea, proxy: fake.proxy });
    assert.equal(fake.settings.listenerCount, 1);
    assert.equal(fake.errors.listenerCount, 1);

    runtime.dispose();

    assert.equal(fake.settings.listenerCount, 0);
    assert.equal(fake.errors.listenerCount, 0);
  });
});
