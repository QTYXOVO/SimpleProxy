import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { CONFIG_SCHEMA_VERSION, CONFIG_STORAGE_KEY, ConfigStore } from '../src/config.ts';
import { ProxyController } from '../src/controller/proxy-controller.ts';
import { applyMode } from '../src/runtime/apply-mode.ts';
import { countingStorage, createFakeChrome } from './helpers/fake-chrome.ts';

function setup(
  initial: Record<string, unknown> = {},
  fakeOptions: { levelOfControl?: string } = {},
): {
  store: ConfigStore;
  controller: ProxyController;
  fake: ReturnType<typeof createFakeChrome>;
  stats: { reads: number; writes: number };
} {
  const { storage, stats } = countingStorage(initial);
  const fake = createFakeChrome(fakeOptions);
  const controller = new ProxyController({
    settings: fake.settings,
    onProxyError: fake.errors,
    now: () => 1_700_000_000_000,
  });
  return { store: new ConfigStore(storage), controller, fake, stats };
}

const proxyPath = { type: 'http' as const, host: '127.0.0.1', port: 7890, username: '', password: '' };

function stored(patch: Record<string, unknown>): Record<string, unknown> {
  return { [CONFIG_STORAGE_KEY]: { schemaVersion: CONFIG_SCHEMA_VERSION, mode: 'direct', proxy: null, excludes: [], ...patch } };
}

function writtenMode(fake: ReturnType<typeof createFakeChrome>): string {
  const last = fake.settings.writes.at(-1);
  return typeof last === 'object' && last !== null ? String((last as { mode?: unknown }).mode) : '';
}

describe('应用模式', () => {
  it('默认配置写入直连', async () => {
    const { store, controller, fake } = setup();

    const result = await applyMode(store, controller);

    assert.equal(result.status, 'applied');
    assert.deepEqual(fake.settings.writes, [{ mode: 'direct' }]);
    assert.equal(result.config.mode, 'direct');
    assert.deepEqual(result.warnings, []);
  });

  it('没有排除清单时就是跟随系统代理', async () => {
    const { store, controller, fake } = setup(stored({ mode: 'system' }));

    const result = await applyMode(store, controller);

    assert.equal(result.status, 'applied');
    assert.deepEqual(fake.settings.writes, [{ mode: 'system' }]);
    assert.equal(controller.getState().appliedHash, 'system');
  });

  it('有排除清单且有地址时写入 PAC', async () => {
    const { store, controller, fake } = setup(
      stored({ mode: 'system', proxy: proxyPath, excludes: ['example.com'] }),
    );

    const result = await applyMode(store, controller);

    assert.equal(result.status, 'applied');
    const last = fake.settings.writes.at(-1);
    assert.ok(typeof last === 'object' && last !== null, '应写入一个 proxy 设置');
    const setting = last as { mode: string; pacScript?: { data?: string } };
    assert.equal(setting.mode, 'pac_script');
    assert.match(setting.pacScript?.data ?? '', /PROXY 127\.0\.0\.1:7890/);
    assert.match(setting.pacScript?.data ?? '', /example\.com/);
    assert.deepEqual(result.warnings, []);
  });

  it('有排除清单但缺代理地址：仍然跟随系统，并带出提示', async () => {
    const { store, controller, fake } = setup(stored({ mode: 'system', excludes: ['example.com'] }));

    const result = await applyMode(store, controller);

    assert.equal(writtenMode(fake), 'system');
    assert.equal(result.warnings.length, 1);
    assert.match(result.warnings[0] ?? '', /请先填写代理地址/);
  });

  it('改排除清单会重新写入，重复应用不变则不写', async () => {
    const { store, controller, fake } = setup(
      stored({ mode: 'system', proxy: proxyPath, excludes: ['a.com'] }),
    );

    await applyMode(store, controller);
    assert.equal(fake.settings.writes.length, 1);

    const unchanged = await applyMode(store, controller);
    assert.equal(unchanged.status, 'unchanged');
    assert.equal(fake.settings.writes.length, 1);

    await store.save({
      schemaVersion: CONFIG_SCHEMA_VERSION,
      mode: 'system',
      proxy: proxyPath,
      excludes: ['a.com', 'b.com'],
    });
    await applyMode(store, controller);
    assert.equal(fake.settings.writes.length, 2);
  });

  it('旧格式先写回新结构，再按迁移结果生效', async () => {
    const { store, controller, fake, stats } = setup({
      [CONFIG_STORAGE_KEY]: {
        schemaVersion: 3,
        activeProfile: 'system',
        profiles: { direct: { type: 'direct' }, system: { type: 'system' } },
      },
    });

    const result = await applyMode(store, controller);

    assert.equal(result.config.mode, 'system');
    assert.equal(stats.writes, 1, '迁移结果应落盘一次');
    assert.deepEqual(await store.load(), {
      config: { schemaVersion: CONFIG_SCHEMA_VERSION, mode: 'system', proxy: null, excludes: [] },
      legacy: false,
    });
    assert.equal(writtenMode(fake), 'system');
  });

  it('迁移写回失败也不影响本次生效', async () => {
    const base = new Map<string, unknown>([
      [
        CONFIG_STORAGE_KEY,
        { schemaVersion: 3, activeProfile: 'system', profiles: { system: { type: 'system' } } },
      ],
    ]);
    const store = new ConfigStore({
      async get(key: string): Promise<unknown> {
        return base.get(key);
      },
      async set(): Promise<void> {
        throw new Error('quota exceeded');
      },
      async remove(): Promise<void> {
        base.clear();
      },
    });
    const fake = createFakeChrome();
    const controller = new ProxyController({ settings: fake.settings, onProxyError: fake.errors });

    const result = await applyMode(store, controller);

    assert.equal(result.status, 'applied');
    assert.equal(writtenMode(fake), 'system');
  });

  it('被其他扩展接管时不写入，等待用户显式接管', async () => {
    const { store, controller, fake } = setup({}, { levelOfControl: 'controlled_by_other_extensions' });

    const result = await applyMode(store, controller);

    assert.equal(result.status, 'blocked');
    assert.equal(fake.settings.writes.length, 0);

    const taken = await applyMode(store, controller, { takeOver: true });

    assert.equal(taken.status, 'applied');
    assert.deepEqual(fake.settings.writes, [{ mode: 'direct' }]);
  });

  it('企业策略锁定时连接管也失败，错误留在状态里', async () => {
    const { store, controller, fake } = setup({}, { levelOfControl: 'not_controllable' });

    const result = await applyMode(store, controller, { takeOver: true });

    assert.equal(result.status, 'failed');
    assert.equal(result.applied.error?.code, 'write_failed');
    assert.equal(fake.settings.writes.length, 0);
  });

  it('读不到代理配置时不动它，状态为 unknown', async () => {
    const { store, controller, fake } = setup();
    fake.settings.failRead = new Error('blocked by policy');

    const result = await applyMode(store, controller);

    assert.equal(result.status, 'failed');
    assert.equal(result.applied.state.authority, 'unknown');
    assert.equal(fake.settings.writes.length, 0);
  });
});
