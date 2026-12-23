import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  CONFIG_SCHEMA_VERSION,
  CONFIG_STORAGE_KEY,
  ConfigStore,
  MODE_LABEL,
  createDefaultConfig,
  formatProxyEndpoint,
  isAppMode,
  isProxyEndpoint,
  isProxyType,
} from '../src/config.ts';
import { countingStorage, createMemoryStorage } from './helpers/fake-chrome.ts';

describe('默认配置', () => {
  it('首启是直连，没有代理地址也没有排除清单', async () => {
    const store = new ConfigStore(createMemoryStorage());

    const loaded = await store.load();

    assert.deepEqual(loaded.config, {
      schemaVersion: CONFIG_SCHEMA_VERSION,
      mode: 'direct',
      proxy: null,
      excludes: [],
    });
    assert.equal(loaded.legacy, false);
  });

  it('两种模式都有中文名，供弹窗与角标共用', () => {
    assert.equal(MODE_LABEL.direct, '直连');
    assert.equal(MODE_LABEL.system, '系统代理');
  });
});

describe('旧配置迁移', () => {
  it('v1 的极简结构补上代理与排除清单', async () => {
    const store = new ConfigStore(
      createMemoryStorage({ [CONFIG_STORAGE_KEY]: { schemaVersion: 1, mode: 'system' } }),
    );

    const loaded = await store.load();

    assert.equal(loaded.config.mode, 'system');
    assert.equal(loaded.config.proxy, null);
    assert.deepEqual(loaded.config.excludes, []);
    assert.equal(loaded.legacy, true, '迁移结果需要写回新格式');
  });

  it('v2 的 host/port 按 HTTP 代理补齐类型与空账号', async () => {
    const store = new ConfigStore(
      createMemoryStorage({
        [CONFIG_STORAGE_KEY]: {
          schemaVersion: 2,
          mode: 'system',
          proxy: { host: '127.0.0.1', port: 7890 },
          excludes: ['example.com'],
        },
      }),
    );

    const loaded = await store.load();

    assert.deepEqual(loaded.config.proxy, {
      type: 'http',
      host: '127.0.0.1',
      port: 7890,
      username: '',
      password: '',
    });
    assert.deepEqual(loaded.config.excludes, ['example.com']);
    assert.equal(loaded.legacy, true);
  });

  it('v3 的 activeProfile=system 等价于跟随系统代理', async () => {
    const store = new ConfigStore(
      createMemoryStorage({ [CONFIG_STORAGE_KEY]: { schemaVersion: 3, activeProfile: 'system', profiles: {} } }),
    );

    const loaded = await store.load();

    assert.equal(loaded.config.mode, 'system');
    assert.equal(loaded.legacy, true);
  });

  it('v3 的 activeProfile 指向 type=system 的 profile 也算系统代理', async () => {
    const store = new ConfigStore(
      createMemoryStorage({
        [CONFIG_STORAGE_KEY]: {
          schemaVersion: 3,
          activeProfile: 'office',
          profiles: { office: { type: 'system' }, direct: { type: 'direct' } },
        },
      }),
    );

    assert.equal((await store.load()).config.mode, 'system');
  });

  it('规则分流无法等价映射，退回直连这条最安全的路', async () => {
    const store = new ConfigStore(
      createMemoryStorage({
        [CONFIG_STORAGE_KEY]: {
          schemaVersion: 3,
          activeProfile: 'auto',
          profiles: {
            auto: { type: 'switch', defaultProfile: 'direct', rules: [] },
            office: { type: 'fixed', proxy: { scheme: 'http', host: '127.0.0.1', port: 7890 }, bypass: [] },
          },
        },
      }),
    );

    const loaded = await store.load();

    assert.equal(loaded.config.mode, 'direct');
    assert.equal(loaded.legacy, true);
  });

  it('存储里是无法解析的内容时退回直连，并标记需要写回', async () => {
    const store = new ConfigStore(createMemoryStorage({ [CONFIG_STORAGE_KEY]: 'garbage' }));

    const loaded = await store.load();

    assert.equal(loaded.config.mode, 'direct');
    assert.equal(loaded.legacy, true);
  });

  it('已是当前结构时不标记写回，坏字段被忽略', async () => {
    const store = new ConfigStore(
      createMemoryStorage({
        [CONFIG_STORAGE_KEY]: {
          schemaVersion: CONFIG_SCHEMA_VERSION,
          mode: 'custom',
          proxy: { type: 'socks5', host: '10.0.0.2', port: 1080, username: 'u', password: 'p' },
          excludes: ['example.com', '', 42],
        },
      }),
    );

    const loaded = await store.load();

    assert.equal(loaded.config.mode, 'custom');
    assert.deepEqual(loaded.config.proxy, {
      type: 'socks5',
      host: '10.0.0.2',
      port: 1080,
      username: 'u',
      password: 'p',
    });
    assert.deepEqual(loaded.config.excludes, ['example.com']);
    assert.equal(loaded.legacy, false);
  });
});

describe('写入', () => {
  it('保存写回完整结构，读回不再需要迁移', async () => {
    const { storage, stats } = countingStorage();
    const store = new ConfigStore(storage);

    await store.save({
      schemaVersion: CONFIG_SCHEMA_VERSION,
      mode: 'custom',
      proxy: { type: 'socks5', host: '127.0.0.1', port: 7890, username: 'u', password: 'p' },
      excludes: ['example.com'],
    });

    assert.equal(stats.writes, 1);
    assert.deepEqual(await storage.get(CONFIG_STORAGE_KEY), {
      schemaVersion: CONFIG_SCHEMA_VERSION,
      mode: 'custom',
      proxy: { type: 'socks5', host: '127.0.0.1', port: 7890, username: 'u', password: 'p' },
      excludes: ['example.com'],
    });

    const loaded = await store.load();
    assert.equal(loaded.legacy, false);
    assert.deepEqual(loaded.config.excludes, ['example.com']);
  });

  it('拒绝未知模式，且不落盘', async () => {
    const { storage, stats } = countingStorage();
    const store = new ConfigStore(storage);

    await assert.rejects(() => store.save({ ...createDefaultConfig(), mode: 'pac_script' as never }));

    assert.equal(stats.writes, 0);
  });

  it('拒绝无效的代理类型、端口与空排除条目', async () => {
    const { storage, stats } = countingStorage();
    const store = new ConfigStore(storage);

    await assert.rejects(() =>
      store.save({
        ...createDefaultConfig(),
        proxy: { type: 'quic' as never, host: '127.0.0.1', port: 7890, username: '', password: '' },
      }),
    );
    await assert.rejects(() =>
      store.save({
        ...createDefaultConfig(),
        proxy: { type: 'http', host: '', port: 7890, username: '', password: '' },
      }),
    );
    await assert.rejects(() =>
      store.save({
        ...createDefaultConfig(),
        proxy: { type: 'http', host: '127.0.0.1', port: 0, username: '', password: '' },
      }),
    );
    await assert.rejects(() => store.save({ ...createDefaultConfig(), excludes: ['  '] }));

    assert.equal(stats.writes, 0);
  });
});

describe('存储异常', () => {
  it('读失败时退回直连，但不标记 legacy（坏存储上反复写没有意义）', async () => {
    const store = new ConfigStore({
      async get() {
        throw new Error('storage unavailable');
      },
      async set() {
        throw new Error('storage unavailable');
      },
      async remove() {
        throw new Error('storage unavailable');
      },
    });

    const loaded = await store.load();

    assert.equal(loaded.config.mode, 'direct');
    assert.equal(loaded.legacy, false);
  });
});

describe('类型判断', () => {
  it('isAppMode 认直连、系统代理与自定义', () => {
    assert.equal(isAppMode('direct'), true);
    assert.equal(isAppMode('system'), true);
    assert.equal(isAppMode('custom'), true);
    assert.equal(isAppMode('pac_script'), false);
    assert.equal(isAppMode(undefined), false);
    assert.equal(isAppMode({ mode: 'system' }), false);
  });

  it('isProxyType 只认四种代理类型', () => {
    assert.equal(isProxyType('http'), true);
    assert.equal(isProxyType('https'), true);
    assert.equal(isProxyType('socks4'), true);
    assert.equal(isProxyType('socks5'), true);
    assert.equal(isProxyType('quic'), false);
    assert.equal(isProxyType(''), false);
  });

  it('isProxyEndpoint 校验类型、主机与端口范围', () => {
    const base = { type: 'http' as const, host: '127.0.0.1', port: 7890, username: '', password: '' };

    assert.equal(isProxyEndpoint(base), true);
    assert.equal(isProxyEndpoint({ ...base, port: 65535 }), true);
    assert.equal(isProxyEndpoint({ ...base, port: 65536 }), false);
    assert.equal(isProxyEndpoint({ ...base, port: 1.5 }), false);
    assert.equal(isProxyEndpoint({ ...base, host: '' }), false);
    assert.equal(isProxyEndpoint({ ...base, type: 'quic' }), false);
    assert.equal(isProxyEndpoint({ host: '127.0.0.1', port: 7890 }), false);
    assert.equal(isProxyEndpoint(null), false);
  });

  it('代理地址以 host:port 展示', () => {
    assert.equal(
      formatProxyEndpoint({ type: 'http', host: '127.0.0.1', port: 7890, username: '', password: '' }),
      '127.0.0.1:7890',
    );
  });
});
