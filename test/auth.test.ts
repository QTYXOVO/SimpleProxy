import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { AuthDetails, AuthListener, AuthResponse } from '../src/auth.ts';
import { answerAuthChallenge, registerProxyAuth } from '../src/auth.ts';
import type { ProxyEndpoint } from '../src/config.ts';

const proxy: ProxyEndpoint = {
  type: 'http',
  host: '127.0.0.1',
  port: 7890,
  username: 'alice',
  password: 's3cret',
};

function challenge(patch: Partial<AuthDetails> = {}): AuthDetails {
  return { isProxy: true, challenger: { host: '127.0.0.1', port: 7890 }, ...patch };
}

describe('代理认证应答', () => {
  it('来自配置代理的挑战用保存的账号密码应答', () => {
    assert.deepEqual(answerAuthChallenge(challenge(), proxy), {
      authCredentials: { username: 'alice', password: 's3cret' },
    });
  });

  it('网站自身的 401 不插手', () => {
    assert.equal(answerAuthChallenge({ isProxy: false }, proxy), undefined);
  });

  it('没配代理或没填账号时不出手', () => {
    assert.equal(answerAuthChallenge(challenge(), null), undefined);
    assert.equal(answerAuthChallenge(challenge(), { ...proxy, username: '' }), undefined);
  });

  it('挑战来自别的服务器时绝不泄露密码', () => {
    assert.equal(answerAuthChallenge(challenge({ challenger: { host: 'evil.example' } }), proxy), undefined);
  });

  it('有些实现不给 challenger，只凭 isProxy 应答', () => {
    assert.deepEqual(answerAuthChallenge({ isProxy: true }, proxy), {
      authCredentials: { username: 'alice', password: 's3cret' },
    });
  });
});

describe('注册监听', () => {
  it('以 asyncBlocking 注册，注销后不再收到挑战', async () => {
    const listeners = new Set<AuthListener>();
    const registrations: Array<{ urls: string[]; options?: string[] }> = [];

    const dispose = registerProxyAuth({
      api: {
        addListener(listener, filter, options) {
          listeners.add(listener);
          registrations.push({ urls: filter.urls, options });
        },
        removeListener(listener) {
          listeners.delete(listener);
        },
      },
      loadProxy: async () => proxy,
    });

    assert.deepEqual(registrations, [{ urls: ['<all_urls>'], options: ['asyncBlocking'] }]);

    const [listener] = [...listeners];
    assert.ok(listener);
    const response: AuthResponse | undefined = await listener(challenge());
    assert.deepEqual(response, { authCredentials: { username: 'alice', password: 's3cret' } });

    dispose();
    assert.equal(listeners.size, 0);
  });

  it('读配置失败时交给 Chrome 弹框，而不是卡住请求', async () => {
    let listener: AuthListener | undefined;
    registerProxyAuth({
      api: {
        addListener(next) {
          listener = next;
        },
        removeListener() {},
      },
      loadProxy: async () => {
        throw new Error('storage broken');
      },
    });

    assert.ok(listener);
    assert.equal(await listener(challenge()), undefined);
  });
});
