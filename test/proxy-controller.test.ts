import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { AUTHORITY_COPY, classifyAuthority } from '../src/controller/authority.ts';
import { ProxyController } from '../src/controller/proxy-controller.ts';
import type { ProxyErrorDetails, ProxySetting, ProxySettingsApi } from '../src/controller/types.ts';

const PAC_A: ProxySetting = {
  mode: 'pac_script',
  pacScript: { data: 'function FindProxyForURL(){return "PROXY 127.0.0.1:7890";}' },
};
const PAC_B: ProxySetting = {
  mode: 'pac_script',
  pacScript: { data: 'function FindProxyForURL(){return "DIRECT";}' },
};

class FakeProxySettings implements ProxySettingsApi {
  value: unknown;
  levelOfControl: string;
  writes: unknown[] = [];
  clears = 0;
  failNextWrite: Error | null = null;
  failRead: Error | null = null;
  /** 模拟「写进去了，但随即被别的扩展抢走」 */
  afterWriteLevel: string | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(initial: { value?: unknown; levelOfControl?: string } = {}) {
    this.value = initial.value ?? { mode: 'system' };
    this.levelOfControl = initial.levelOfControl ?? 'controllable_by_this_extension';
  }

  readonly onChange = {
    addListener: (listener: () => void): void => {
      this.listeners.add(listener);
    },
    removeListener: (listener: () => void): void => {
      this.listeners.delete(listener);
    },
  };

  async get(): Promise<{ value: unknown; levelOfControl: string }> {
    if (this.failRead) throw this.failRead;
    return { value: this.value, levelOfControl: this.levelOfControl };
  }

  async set(details: { value: unknown }): Promise<void> {
    if (this.failNextWrite) {
      const error = this.failNextWrite;
      this.failNextWrite = null;
      throw error;
    }
    if (this.levelOfControl === 'not_controllable') {
      throw new Error('This setting is not controllable.');
    }
    this.value = details.value;
    this.writes.push(details.value);
    this.levelOfControl = this.afterWriteLevel ?? 'controlled_by_this_extension';
    this.afterWriteLevel = null;
  }

  async clear(): Promise<void> {
    this.clears += 1;
    this.value = { mode: 'system' };
    this.levelOfControl = 'controllable_by_this_extension';
  }

  emitChange(): void {
    for (const listener of [...this.listeners]) listener();
  }

  get listenerCount(): number {
    return this.listeners.size;
  }
}

class FakeProxyErrors {
  private readonly listeners = new Set<(details: ProxyErrorDetails) => void>();

  addListener(listener: (details: ProxyErrorDetails) => void): void {
    this.listeners.add(listener);
  }

  removeListener(listener: (details: ProxyErrorDetails) => void): void {
    this.listeners.delete(listener);
  }

  emit(details: ProxyErrorDetails): void {
    for (const listener of [...this.listeners]) listener(details);
  }

  get listenerCount(): number {
    return this.listeners.size;
  }
}

function createController(initial?: { value?: unknown; levelOfControl?: string }) {
  const settings = new FakeProxySettings(initial);
  const errors = new FakeProxyErrors();
  const controller = new ProxyController({ settings, onProxyError: errors, now: () => 1_700_000_000_000 });
  return { settings, errors, controller };
}

describe('权威分类', () => {
  it('四种 levelOfControl 各映射到一个有限状态', () => {
    assert.equal(classifyAuthority('controlled_by_this_extension'), 'self');
    assert.equal(classifyAuthority('controllable_by_this_extension'), 'available');
    assert.equal(classifyAuthority('controlled_by_other_extensions'), 'other');
    assert.equal(classifyAuthority('not_controllable'), 'locked');
    assert.equal(classifyAuthority(undefined), 'unknown');
  });

  it('只有 other / locked / unknown 需要用户显式接管', () => {
    assert.equal(AUTHORITY_COPY.self.requiresTakeOver, false);
    assert.equal(AUTHORITY_COPY.available.requiresTakeOver, false);
    assert.equal(AUTHORITY_COPY.other.requiresTakeOver, true);
    assert.equal(AUTHORITY_COPY.locked.requiresTakeOver, true);
    assert.equal(AUTHORITY_COPY.unknown.requiresTakeOver, true);
  });
});

describe('应用配置', () => {
  it('首次应用写入并读回自身权威', async () => {
    const { settings, controller } = createController();

    const result = await controller.apply({ profile: 'auto', hash: 'h1', setting: PAC_A });

    assert.equal(result.status, 'applied');
    assert.equal(result.state.authority, 'self');
    assert.equal(result.state.effectiveMode, 'pac_script');
    assert.equal(result.state.appliedProfile, 'auto');
    assert.equal(result.state.appliedHash, 'h1');
    assert.equal(result.state.appliedAt, 1_700_000_000_000);
    assert.equal(settings.writes.length, 1);
    assert.deepEqual(settings.writes[0], PAC_A);
  });

  it('同一 hash 重复应用不重复写入', async () => {
    const { settings, controller } = createController();
    await controller.apply({ profile: 'auto', hash: 'h1', setting: PAC_A });

    const again = await controller.apply({ profile: 'auto', hash: 'h1', setting: PAC_A });

    assert.equal(again.status, 'unchanged');
    assert.equal(settings.writes.length, 1);
  });

  it('配置变化时按新 hash 写入', async () => {
    const { settings, controller } = createController();
    await controller.apply({ profile: 'auto', hash: 'h1', setting: PAC_A });

    const result = await controller.apply({ profile: 'auto', hash: 'h2', setting: PAC_B });

    assert.equal(result.status, 'applied');
    assert.equal(settings.writes.length, 2);
    assert.equal(result.state.appliedHash, 'h2');
  });
});

describe('不静默抢别人的配置', () => {
  it('被其他扩展接管时拒绝写入', async () => {
    const { settings, controller } = createController({ levelOfControl: 'controlled_by_other_extensions' });

    const result = await controller.apply({ profile: 'auto', hash: 'h1', setting: PAC_A });

    assert.equal(result.status, 'blocked');
    assert.equal(result.state.authority, 'other');
    assert.equal(settings.writes.length, 0);
  });

  it('显式接管后写入成功', async () => {
    const { settings, controller } = createController({ levelOfControl: 'controlled_by_other_extensions' });

    const result = await controller.takeOver({ profile: 'auto', hash: 'h1', setting: PAC_A });

    assert.equal(result.status, 'applied');
    assert.equal(result.state.authority, 'self');
    assert.equal(settings.writes.length, 1);
  });

  it('企业策略锁定时连接管也失败，且错误可见', async () => {
    const { settings, controller } = createController({ levelOfControl: 'not_controllable' });

    const blocked = await controller.apply({ profile: 'auto', hash: 'h1', setting: PAC_A });
    assert.equal(blocked.status, 'blocked');

    const forced = await controller.takeOver({ profile: 'auto', hash: 'h1', setting: PAC_A });
    assert.equal(forced.status, 'failed');
    assert.equal(forced.error?.code, 'write_failed');
    assert.equal(settings.writes.length, 0);
  });

  it('写入成功但读回不是自己时判定被抢，而不是假装成功', async () => {
    const { settings, controller } = createController();
    settings.afterWriteLevel = 'controlled_by_other_extensions';

    const result = await controller.apply({ profile: 'auto', hash: 'h1', setting: PAC_A });

    assert.equal(result.status, 'stolen');
    assert.equal(result.state.authority, 'other');
  });
});

describe('写入失败与回滚', () => {
  it('已有可用配置时回滚，不留下半成品', async () => {
    const { settings, controller } = createController();
    await controller.apply({ profile: 'auto', hash: 'h1', setting: PAC_A });

    settings.failNextWrite = new Error('quota exceeded');
    const result = await controller.apply({ profile: 'auto', hash: 'h2', setting: PAC_B });

    assert.equal(result.status, 'rolled_back');
    assert.equal(result.error?.code, 'write_failed');
    assert.deepEqual(settings.value, PAC_A, '应回到上一次成功的配置');
    assert.equal(result.state.appliedHash, 'h1');
    assert.equal(result.state.authority, 'self');
  });

  it('没有可用配置时直接失败', async () => {
    const { settings, controller } = createController();
    settings.failNextWrite = new Error('boom');

    const result = await controller.apply({ profile: 'auto', hash: 'h1', setting: PAC_A });

    assert.equal(result.status, 'failed');
    assert.equal(result.state.lastError?.code, 'write_failed');
  });

  it('回滚本身失败时给出合并后的错误', async () => {
    const { settings, controller } = createController();
    await controller.apply({ profile: 'auto', hash: 'h1', setting: PAC_A });

    let call = 0;
    const originalSet = settings.set.bind(settings);
    settings.set = async (details: { value: unknown }): Promise<void> => {
      call += 1;
      if (call === 1) {
        settings.failNextWrite = new Error('first write failed');
        return originalSet(details);
      }
      throw new Error('rollback rejected');
    };

    const result = await controller.apply({ profile: 'auto', hash: 'h2', setting: PAC_B });

    assert.equal(result.status, 'failed');
    assert.equal(result.error?.code, 'rollback_failed');
  });

  it('读取失败时不写入，状态为 unknown', async () => {
    const { settings, controller } = createController();
    settings.failRead = new Error('read blocked');

    const result = await controller.apply({ profile: 'auto', hash: 'h1', setting: PAC_A });

    assert.equal(result.status, 'failed');
    assert.equal(result.state.authority, 'unknown');
    assert.equal(result.error?.code, 'read_failed');
    assert.equal(settings.writes.length, 0);
  });
});

describe('事件与生命周期', () => {
  it('外部改动触发 onChange 后订阅者能看到新权威', async () => {
    const { settings, controller } = createController();
    const seen: string[] = [];
    controller.subscribe((state) => seen.push(state.authority));

    settings.levelOfControl = 'controlled_by_other_extensions';
    settings.emitChange();
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.deepEqual(seen.at(-1), 'other');
  });

  it('致命代理错误写入 proxyError 与 lastError', () => {
    const { errors, controller } = createController();

    errors.emit({ fatal: true, error: 'net::ERR_PROXY_CONNECTION_FAILED', details: '127.0.0.1:7890' });

    const state = controller.getState();
    assert.equal(state.proxyError?.fatal, true);
    assert.equal(state.lastError?.code, 'proxy_error');
    assert.match(state.lastError?.message ?? '', /ERR_PROXY_CONNECTION_FAILED/);
  });

  it('非致命代理错误只记录，不污染 lastError', () => {
    const { errors, controller } = createController();

    errors.emit({ fatal: false, error: 'net::ERR_TUNNEL_CONNECTION_FAILED' });

    const state = controller.getState();
    assert.equal(state.proxyError?.fatal, false);
    assert.equal(state.lastError, null);
  });

  it('release 放弃 claim 并回到可接管状态', async () => {
    const { settings, controller } = createController();
    await controller.apply({ profile: 'auto', hash: 'h1', setting: PAC_A });

    const state = await controller.release();

    assert.equal(settings.clears, 1);
    assert.equal(state.authority, 'available');
    assert.equal(state.appliedHash, null);
  });

  it('dispose 移除两个监听器', () => {
    const { settings, errors, controller } = createController();
    assert.equal(settings.listenerCount, 1);
    assert.equal(errors.listenerCount, 1);

    controller.dispose();

    assert.equal(settings.listenerCount, 0);
    assert.equal(errors.listenerCount, 0);
  });
});
