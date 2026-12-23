import type { ChromeActionLike, ChromeProxyLike, StorageAreaLike } from './runtime/adapters.ts';
import { chromeBadgeApi } from './runtime/adapters.ts';
import type { PopupRequest } from './runtime/messages.ts';
import { createRuntime } from './runtime/runtime.ts';
import { createMessageHandler } from './background/handlers.ts';
import type { AuthRequiredApi } from './auth.ts';
import { registerProxyAuth } from './auth.ts';

/**
 * Service Worker 入口。
 *
 * 这里的 cast 是有意的：我们按「Promise 风格」声明了最小接口（MV3 在省略回调时返回 Promise），
 * 而 @types/chrome 仍以回调签名为准。把不一致收敛在这一处，其余代码保持可测。
 */
const runtime = createRuntime({
  storageArea: chrome.storage.local as unknown as StorageAreaLike,
  proxy: chrome.proxy as unknown as ChromeProxyLike,
  badge: chromeBadgeApi(chrome.action as unknown as ChromeActionLike),
});

// 代理账号密码不能写进代理配置，只能在 407 挑战时补上（webRequestAuthProvider）
const authApi = chrome.webRequest?.onAuthRequired as unknown as AuthRequiredApi | undefined;
if (authApi) {
  registerProxyAuth({
    api: authApi,
    loadProxy: async () => (await runtime.store.load()).config.proxy,
  });
}

const handle = createMessageHandler({
  load: async () => (await runtime.store.load()).config,
  save: (config) => runtime.store.save(config),
  apply: (options) => runtime.apply(options),
  getState: () => runtime.controller.getState(),
});

/** 安装 / 浏览器启动时重新生效一次：SW 会被回收，不能假设内存里有状态 */
chrome.runtime.onInstalled.addListener(() => {
  void runtime.apply();
});

chrome.runtime.onStartup.addListener(() => {
  void runtime.apply();
});

chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
  if (typeof message !== 'object' || message === null) return false;
  const type = (message as { type?: unknown }).type;
  if (typeof type !== 'string') return false;

  handle(message as PopupRequest)
    .then((response) => {
      sendResponse(response);
    })
    .catch((error: unknown) => {
      sendResponse({ ok: false, message: error instanceof Error ? error.message : String(error) });
    });

  // 异步 sendResponse 必须返回 true，否则通道会提前关闭
  return true;
});
