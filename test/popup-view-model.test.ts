import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { AppConfig } from '../src/config.ts';
import type { ControllerState } from '../src/controller/types.ts';
import { buildViewModel } from '../src/popup/view-model.ts';

function configOf(patch: Partial<AppConfig> = {}): AppConfig {
  return { schemaVersion: 4, mode: 'direct', proxy: null, excludes: [], ...patch };
}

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

describe('popup 视图模型', () => {
  it('正常态展示当前模式与权威文案', () => {
    const view = buildViewModel(configOf(), stateOf());

    assert.equal(view.authorityLabel, '正在生效');
    assert.equal(view.modeLabel, '直连');
    assert.equal(view.mode, 'direct');
    assert.equal(view.requiresTakeOver, false);
    assert.equal(view.disabled, false);
    assert.deepEqual(view.alerts, []);
  });

  it('系统代理与自定义各有独立文案', () => {
    assert.equal(buildViewModel(configOf({ mode: 'system' }), stateOf()).modeLabel, '系统代理');
    assert.equal(buildViewModel(configOf({ mode: 'custom' }), stateOf()).modeLabel, '自定义');
  });

  it('被其他扩展接管时要求显式接管，但仍可切换', () => {
    const view = buildViewModel(configOf(), stateOf({ authority: 'other' }));

    assert.equal(view.authorityLabel, '被其他扩展接管');
    assert.equal(view.requiresTakeOver, true);
    assert.equal(view.disabled, false, '接管按钮在弹窗里可见');
  });

  it('被企业策略锁定时开关只读', () => {
    const view = buildViewModel(configOf({ mode: 'system' }), stateOf({ authority: 'locked' }));

    assert.equal(view.disabled, true);
  });

  it('读不到代理配置时给出说明', () => {
    const view = buildViewModel(configOf(), stateOf({ authority: 'unknown' }));

    assert.equal(view.authorityLabel, '状态未知');
    assert.ok(view.alerts.includes('读取代理配置失败，无法判断当前出口'));
  });

  it('代理四个字段回填到表单', () => {
    const view = buildViewModel(
      configOf({
        proxy: { type: 'socks5', host: '127.0.0.1', port: 7890, username: 'alice', password: 'p' },
      }),
      stateOf(),
    );

    assert.equal(view.proxyType, 'socks5');
    assert.equal(view.proxyAddress, '127.0.0.1:7890');
    assert.equal(view.proxyUsername, 'alice');
    assert.equal(view.proxyPassword, 'p');
    assert.equal(view.proxyConfigured, true);
  });

  it('没配代理时类型回落到 HTTP，其余为空', () => {
    const view = buildViewModel(configOf(), stateOf());

    assert.equal(view.proxyType, 'http');
    assert.equal(view.proxyAddress, '');
    assert.equal(view.proxyConfigured, false);
  });

  it('排除清单带匹配方式说明', () => {
    const view = buildViewModel(
      configOf({
        mode: 'system',
        proxy: { type: 'http', host: '127.0.0.1', port: 7890, username: '', password: '' },
        excludes: ['example.com', '*.internal', 'https://a.com/x'],
      }),
      stateOf(),
    );

    assert.deepEqual(view.excludes, [
      { pattern: 'example.com', detail: '整站' },
      { pattern: '*.internal', detail: '按域名通配' },
      { pattern: 'https://a.com/x', detail: '按链接前缀' },
    ]);
  });

  it('后台给的提示排在告警最前面', () => {
    const view = buildViewModel(configOf({ mode: 'system', excludes: ['a.com'] }), stateOf(), [
      '排除链接暂未生效：请先填写代理地址',
    ]);

    assert.equal(view.alerts[0], '排除链接暂未生效：请先填写代理地址');
  });

  it('代理错误与写入错误都进入提示区，且不重复', () => {
    const view = buildViewModel(
      configOf({ mode: 'system' }),
      stateOf({
        proxyError: { fatal: false, error: 'net::ERR_TUNNEL_CONNECTION_FAILED', details: '' },
        lastError: { code: 'proxy_error', message: 'net::ERR_TUNNEL_CONNECTION_FAILED' },
      }),
    );

    assert.equal(view.alerts.length, 1);
    assert.match(view.alerts[0] ?? '', /临时回退直连/);
  });

  it('写入失败单独提示', () => {
    const view = buildViewModel(
      configOf({ mode: 'system' }),
      stateOf({ lastError: { code: 'write_failed', message: 'quota exceeded' } }),
    );

    assert.ok(view.alerts.some((alert) => alert.includes('quota exceeded')));
  });
});
