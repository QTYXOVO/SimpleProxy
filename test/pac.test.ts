import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { AppConfig } from '../src/config.ts';
import {
  buildPacScript,
  describeExclude,
  normalizeExcludeInput,
  parseProxyInput,
  resolveSetting,
} from '../src/pac.ts';

const proxy = { type: 'http' as const, host: '127.0.0.1', port: 7890, username: '', password: '' };

function configOf(patch: Partial<AppConfig> = {}): AppConfig {
  return { schemaVersion: 4, mode: 'system', proxy: null, excludes: [], ...patch };
}

/** 在 Node 里跑生成的 PAC：脚本自带 glob / hostMatch，不依赖 PAC 内置函数 */
function runPac(source: string): (url: string, host: string) => string {
  const factory = new Function(`${source}\nreturn FindProxyForURL;`);
  return factory() as (url: string, host: string) => string;
}

describe('翻译成 chrome.proxy 设置', () => {
  it('直连只看模式', () => {
    const resolved = resolveSetting(configOf({ mode: 'direct' }));

    assert.deepEqual(resolved.setting, { mode: 'direct' });
    assert.equal(resolved.hash, 'direct');
    assert.deepEqual(resolved.warnings, []);
  });

  it('没有排除清单时原样跟随系统，不引入 PAC', () => {
    const resolved = resolveSetting(configOf());

    assert.deepEqual(resolved.setting, { mode: 'system' });
    assert.equal(resolved.hash, 'system');
  });

  it('有排除清单但没填代理地址：退回跟随系统并说明原因', () => {
    const resolved = resolveSetting(configOf({ excludes: ['example.com'] }));

    assert.deepEqual(resolved.setting, { mode: 'system' });
    assert.equal(resolved.warnings.length, 1);
    assert.match(resolved.warnings[0] ?? '', /请先填写代理地址/);
  });

  it('有排除清单且有地址时生成 PAC', () => {
    const resolved = resolveSetting(configOf({ proxy, excludes: ['example.com'] }));

    assert.equal(resolved.setting.mode, 'pac_script');
    assert.match(resolved.setting.pacScript?.data ?? '', /PROXY 127\.0\.0\.1:7890/);
    assert.deepEqual(resolved.warnings, []);
  });

  it('存储里夹带非 ASCII 条目时不写入坏 PAC，退回系统代理并提示', () => {
    const resolved = resolveSetting(configOf({ proxy, excludes: ['https://例子.com/x'] }));

    assert.deepEqual(resolved.setting, { mode: 'system' });
    assert.equal(resolved.warnings.length, 1);
    assert.match(resolved.warnings[0] ?? '', /PAC 不支持的字符/);
  });

  it('代理地址或排除清单变化都会换 hash，触发重新写入', () => {
    const a = resolveSetting(configOf({ proxy, excludes: ['a.com'] }));
    const b = resolveSetting(configOf({ proxy, excludes: ['a.com', 'b.com'] }));
    const c = resolveSetting(configOf({ proxy: { ...proxy, host: '10.0.0.1', port: 8080 }, excludes: ['a.com'] }));
    const same = resolveSetting(configOf({ proxy, excludes: ['a.com'] }));

    assert.notEqual(a.hash, b.hash);
    assert.notEqual(a.hash, c.hash);
    assert.equal(a.hash, same.hash);
  });
});

describe('自定义代理模式', () => {
  it('没有排除清单时用 fixed_servers 直指目标', () => {
    const socks = { ...proxy, type: 'socks5' as const, port: 1080 };

    const resolved = resolveSetting(configOf({ mode: 'custom', proxy: socks }));

    assert.deepEqual(resolved.setting, {
      mode: 'fixed_servers',
      rules: { singleProxy: { scheme: 'socks5', host: '127.0.0.1', port: 1080 } },
    });
    assert.deepEqual(resolved.warnings, []);
  });

  it('有排除清单时升级成 PAC，并按类型换指令', () => {
    const cases = [
      ['http', 'PROXY 127.0.0.1:7890'],
      ['https', 'HTTPS 127.0.0.1:7890'],
      ['socks4', 'SOCKS 127.0.0.1:7890'],
      ['socks5', 'SOCKS5 127.0.0.1:7890'],
    ] as const;

    for (const [type, directive] of cases) {
      const resolved = resolveSetting(configOf({ mode: 'custom', proxy: { ...proxy, type }, excludes: ['a.com'] }));

      assert.equal(resolved.setting.mode, 'pac_script');
      assert.match(resolved.setting.pacScript?.data ?? '', new RegExp(`"${directive}"`));
    }
  });

  it('选了自定义却没填地址时保持直连并提示', () => {
    const resolved = resolveSetting(configOf({ mode: 'custom' }));

    assert.deepEqual(resolved.setting, { mode: 'direct' });
    assert.match(resolved.warnings[0] ?? '', /尚未填写自定义代理地址/);
  });

  it('换代理类型也会换 hash，触发重新应用', () => {
    const http = resolveSetting(configOf({ mode: 'custom', proxy }));
    const socks = resolveSetting(configOf({ mode: 'custom', proxy: { ...proxy, type: 'socks5' } }));

    assert.notEqual(http.hash, socks.hash);
  });
});

describe('生成的 PAC 语义', () => {
  const find = runPac(buildPacScript(proxy, ['example.com', '*.test', 'https://pathsite.org/page']));

  it('未命中的站点走代理', () => {
    assert.equal(find('https://other.com/', 'other.com'), 'PROXY 127.0.0.1:7890');
  });

  it('域名条目命中自身与子域，但不误伤相似域名', () => {
    assert.equal(find('https://example.com/', 'example.com'), 'DIRECT');
    assert.equal(find('https://a.b.example.com/x', 'a.b.example.com'), 'DIRECT');
    assert.equal(find('https://notexample.com/', 'notexample.com'), 'PROXY 127.0.0.1:7890');
  });

  it('域名通配只按通配符号匹配', () => {
    assert.equal(find('https://a.test/', 'a.test'), 'DIRECT');
    assert.equal(find('https://test/', 'test'), 'PROXY 127.0.0.1:7890');
  });

  it('链接条目按前缀匹配，不影响同站其它路径', () => {
    assert.equal(find('https://pathsite.org/page', 'pathsite.org'), 'DIRECT');
    assert.equal(find('https://pathsite.org/page/child?x=1', 'pathsite.org'), 'DIRECT');
    assert.equal(find('https://pathsite.org/other', 'pathsite.org'), 'PROXY 127.0.0.1:7890');
  });

  it('链接通配可以只排除某一类资源', () => {
    const withGlob = runPac(buildPacScript(proxy, ['https://a.com/*.json']));

    assert.equal(withGlob('https://a.com/data/x.json', 'a.com'), 'DIRECT');
    assert.equal(withGlob('https://a.com/data/x.html', 'a.com'), 'PROXY 127.0.0.1:7890');
  });

  it('主机名大小写不敏感', () => {
    assert.equal(find('https://EXAMPLE.com/', 'EXAMPLE.com'), 'DIRECT');
  });

  it('生成的脚本是纯 ASCII，否则 Chrome 会整份拒绝', () => {
    const source = buildPacScript(proxy, ['example.com', 'https://a.com/x', '*.internal']);

    assert.match(source, /^[\x00-\x7F]+$/, 'PAC 只能包含 ASCII 字符');
  });
});

describe('代理地址输入', () => {
  const address = { host: '127.0.0.1', port: 7890 };

  it('接受 host:port，并容忍协议头与首尾空白', () => {
    assert.deepEqual(parseProxyInput('127.0.0.1:7890'), address);
    assert.deepEqual(parseProxyInput('  127.0.0.1:7890 '), address);
    assert.deepEqual(parseProxyInput('http://127.0.0.1:7890/'), address);
    assert.deepEqual(parseProxyInput('LOCALHOST:8080'), { host: 'localhost', port: 8080 });
  });

  it('端口缺失或越界一律拒绝', () => {
    assert.equal(parseProxyInput(''), null);
    assert.equal(parseProxyInput('127.0.0.1'), null);
    assert.equal(parseProxyInput('127.0.0.1:0'), null);
    assert.equal(parseProxyInput('127.0.0.1:70000'), null);
    assert.equal(parseProxyInput('127.0.0.1:abc'), null);
  });

  it('中文域名转成 Punycode，保证 PAC 是 ASCII', () => {
    assert.deepEqual(parseProxyInput('例子.com:7890'), { host: 'xn--fsqu00a.com', port: 7890 });
  });
});

describe('排除条目输入', () => {
  it('完整链接做规范化后保存', () => {
    assert.equal(normalizeExcludeInput('https://Example.com/a?b=1#c'), 'https://example.com/a?b=1#c');
    assert.equal(normalizeExcludeInput(' https://example.com '), 'https://example.com/');
    assert.equal(normalizeExcludeInput('https://a.com/*.json'), 'https://a.com/*.json');
  });

  it('域名去掉前导点、末尾斜杠并转小写', () => {
    assert.equal(normalizeExcludeInput('EXAMPLE.com'), 'example.com');
    assert.equal(normalizeExcludeInput('.example.com'), 'example.com');
    assert.equal(normalizeExcludeInput('example.com/'), 'example.com');
    assert.equal(normalizeExcludeInput('*.example.com'), '*.example.com');
    assert.equal(normalizeExcludeInput('192.168.1.1'), '192.168.1.1');
  });

  it('无法识别的内容返回 null，交给界面提示', () => {
    assert.equal(normalizeExcludeInput(''), null);
    assert.equal(normalizeExcludeInput('   '), null);
    assert.equal(normalizeExcludeInput('example.com/path'), null);
    assert.equal(normalizeExcludeInput('javascript:alert(1)'), null);
    assert.equal(normalizeExcludeInput('https://'), null);
  });

  it('中文域名与中文路径转成 PAC 能承载的 ASCII 形式', () => {
    assert.equal(normalizeExcludeInput('例子.com'), 'xn--fsqu00a.com');
    assert.equal(normalizeExcludeInput('https://例子.com/x'), 'https://xn--fsqu00a.com/x');
    assert.equal(normalizeExcludeInput('https://a.com/中文'), 'https://a.com/%E4%B8%AD%E6%96%87');
  });

  it('通配链接里夹带中文无法转义，直接拒绝', () => {
    assert.equal(normalizeExcludeInput('https://例子.com/*'), null);
  });

  it('条目在列表里带一句匹配方式说明', () => {
    assert.equal(describeExclude('example.com'), '整站');
    assert.equal(describeExclude('*.example.com'), '按域名通配');
    assert.equal(describeExclude('https://a.com/x'), '按链接前缀');
    assert.equal(describeExclude('https://a.com/*'), '按链接通配');
  });
});
