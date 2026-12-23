import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createMessageHandler } from '../src/background/handlers.ts';
import type { AppConfig } from '../src/config.ts';
import { createDefaultConfig } from '../src/config.ts';
import type { ApplyModeResult } from '../src/runtime/apply-mode.ts';
import type { ControllerState } from '../src/controller/types.ts';

const state: ControllerState = {
  authority: 'self',
  desiredProfile: 'direct',
  appliedProfile: 'direct',
  appliedHash: 'direct',
  appliedAt: 1,
  effectiveMode: 'direct',
  lastError: null,
  proxyError: null,
};

function configOf(patch: Partial<AppConfig> = {}): AppConfig {
  return { ...createDefaultConfig(), ...patch };
}

function setup(options: { saveError?: Error; config?: AppConfig } = {}) {
  let stored: AppConfig = options.config ?? configOf();
  const calls = { loads: 0, saves: 0, applies: 0, takeOvers: 0 };

  const handler = createMessageHandler({
    async load(): Promise<AppConfig> {
      calls.loads += 1;
      return { ...stored, excludes: [...stored.excludes] };
    },
    async save(config: AppConfig): Promise<void> {
      calls.saves += 1;
      if (options.saveError) throw options.saveError;
      stored = config;
    },
    async apply(applyOptions = {}): Promise<ApplyModeResult> {
      calls.applies += 1;
      if (applyOptions.takeOver) calls.takeOvers += 1;
      return {
        status: 'applied',
        config: stored,
        applied: { status: 'applied', state: { ...state, desiredProfile: stored.mode }, error: null },
        warnings: [],
      };
    },
    getState: () => state,
  });

  return { handler, calls, getStored: () => stored };
}

describe('popup 消息处理', () => {
  it('apply 触发一次完整应用并返回快照', async () => {
    const { handler, calls } = setup();

    const response = await handler({ type: 'apply' });

    if (!response.ok) assert.fail('apply 应当成功');
    assert.equal(response.snapshot.config.mode, 'direct');
    assert.equal(response.snapshot.state.authority, 'self');
    assert.deepEqual(response.snapshot.warnings, []);
    assert.equal(calls.applies, 1);
  });

  it('getSnapshot 只读，并顺带算出「排除未生效」的提示', async () => {
    const { handler, calls } = setup({ config: configOf({ mode: 'system', excludes: ['example.com'] }) });

    const response = await handler({ type: 'getSnapshot' });

    if (!response.ok) assert.fail('getSnapshot 应当成功');
    assert.equal(response.snapshot.config.mode, 'system');
    assert.equal(response.snapshot.warnings.length, 1);
    assert.match(response.snapshot.warnings[0] ?? '', /请先填写代理地址/);
    assert.equal(calls.saves, 0);
    assert.equal(calls.applies, 0);
  });

  it('setMode 先落盘再应用', async () => {
    const { handler, calls, getStored } = setup();

    const response = await handler({ type: 'setMode', mode: 'system' });

    if (!response.ok) assert.fail('切换模式应当成功');
    assert.equal(response.snapshot.config.mode, 'system');
    assert.equal(calls.saves, 1);
    assert.equal(calls.applies, 1);
    assert.equal(getStored().mode, 'system');
  });

  it('未知模式被拒绝，不落盘也不应用', async () => {
    const { handler, calls } = setup();

    const response = await handler({ type: 'setMode', mode: 'pac_script' });

    assert.equal(response.ok, false);
    if (response.ok) assert.fail('未知模式不应通过');
    assert.match(response.message, /未知的代理模式/);
    assert.equal(calls.saves, 0);
    assert.equal(calls.applies, 0);
  });

  it('落盘失败时如实报错，且不写入代理', async () => {
    const { handler, calls } = setup({ saveError: new Error('quota exceeded') });

    const response = await handler({ type: 'setMode', mode: 'system' });

    assert.equal(response.ok, false);
    if (response.ok) assert.fail('落盘失败不应假装成功');
    assert.match(response.message, /quota exceeded/);
    assert.equal(calls.saves, 1);
    assert.equal(calls.applies, 0);
  });

  it('takeOver 以强制语义调用一次应用', async () => {
    const { handler, calls } = setup();

    const response = await handler({ type: 'takeOver' });

    assert.equal(response.ok, true);
    assert.equal(calls.applies, 1);
    assert.equal(calls.takeOvers, 1);
    assert.equal(calls.saves, 0);
  });
});

describe('自定义代理', () => {
  it('类型、地址、账号密码整体落盘后应用', async () => {
    const { handler, calls, getStored } = setup();

    const response = await handler({
      type: 'setProxy',
      proxyType: 'socks5',
      address: '10.0.0.2:1080',
      username: 'alice',
      password: ' s3cret ',
    });

    if (!response.ok) assert.fail('设置代理应当成功');
    assert.deepEqual(getStored().proxy, {
      type: 'socks5',
      host: '10.0.0.2',
      port: 1080,
      username: 'alice',
      password: ' s3cret ',
    });
    assert.equal(calls.saves, 1);
    assert.equal(calls.applies, 1);
  });

  it('地址留空表示清除代理', async () => {
    const { handler, getStored } = setup({
      config: configOf({ proxy: { type: 'http', host: '127.0.0.1', port: 7890, username: '', password: '' } }),
    });

    await handler({ type: 'setProxy', proxyType: 'http', address: '   ', username: '', password: '' });

    assert.equal(getStored().proxy, null);
  });

  it('地址格式不对时拒绝，不落盘也不应用', async () => {
    const { handler, calls } = setup();

    const response = await handler({
      type: 'setProxy',
      proxyType: 'http',
      address: '127.0.0.1',
      username: '',
      password: '',
    });

    assert.equal(response.ok, false);
    if (response.ok) assert.fail('非法地址不应通过');
    assert.match(response.message, /主机:端口/);
    assert.equal(calls.saves, 0);
    assert.equal(calls.applies, 0);
  });

  it('未知代理类型被拒绝', async () => {
    const { handler, calls } = setup();

    const response = await handler({
      type: 'setProxy',
      proxyType: 'quic',
      address: '127.0.0.1:7890',
      username: '',
      password: '',
    });

    assert.equal(response.ok, false);
    if (response.ok) assert.fail('未知类型不应通过');
    assert.match(response.message, /未知的代理类型/);
    assert.equal(calls.saves, 0);
  });
});

describe('排除链接', () => {
  it('新增时规范化并落盘', async () => {
    const { handler, calls, getStored } = setup();

    const response = await handler({ type: 'addExclude', pattern: ' Example.COM ' });

    if (!response.ok) assert.fail('新增排除链接应当成功');
    assert.deepEqual(getStored().excludes, ['example.com']);
    assert.equal(calls.saves, 1);
    assert.equal(calls.applies, 1);
  });

  it('完整链接保留路径，便于按前缀排除', async () => {
    const { handler, getStored } = setup();

    await handler({ type: 'addExclude', pattern: 'https://example.com/a?b=1' });

    assert.deepEqual(getStored().excludes, ['https://example.com/a?b=1']);
  });

  it('重复添加不重复落盘', async () => {
    const { handler, calls } = setup({ config: configOf({ excludes: ['example.com'] }) });

    const response = await handler({ type: 'addExclude', pattern: 'example.com' });

    assert.equal(response.ok, true);
    assert.equal(calls.saves, 0);
    assert.equal(calls.applies, 0);
  });

  it('无法识别的内容被拒绝', async () => {
    const { handler, calls } = setup();

    const response = await handler({ type: 'addExclude', pattern: 'example.com/path' });

    assert.equal(response.ok, false);
    if (response.ok) assert.fail('非法条目不应通过');
    assert.match(response.message, /无法识别/);
    assert.equal(calls.saves, 0);
  });

  it('移除只删掉指定条目', async () => {
    const { handler, getStored } = setup({
      config: configOf({ excludes: ['a.com', 'b.com'] }),
    });

    const response = await handler({ type: 'removeExclude', pattern: 'a.com' });

    assert.equal(response.ok, true);
    assert.deepEqual(getStored().excludes, ['b.com']);
  });
});
