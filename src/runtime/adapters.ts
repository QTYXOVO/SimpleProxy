import type { ConfigStorage } from '../config.ts';
import type { ProxyErrorApi, ProxyErrorDetails, ProxySettingsApi } from '../controller/types.ts';

/* ------------------------------------------------------------------ */
/* storage                                                           */
/* ------------------------------------------------------------------ */

/** chrome.storage.StorageArea 的最小结构，避免为类型检查引入 @types/chrome */
export interface StorageAreaLike {
  get(keys: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

export function chromeStorageAdapter(area: StorageAreaLike): ConfigStorage {
  return {
    async get(key: string): Promise<unknown> {
      const items = await area.get(key);
      return items[key];
    },
    async set(key: string, value: unknown): Promise<void> {
      await area.set({ [key]: value });
    },
    async remove(key: string): Promise<void> {
      await area.remove(key);
    },
  };
}

/* ------------------------------------------------------------------ */
/* proxy                                                             */
/* ------------------------------------------------------------------ */

export type ChromeSettingScope = 'regular' | 'incognito_persistent' | 'incognito_session_only';

export interface ChromeProxySettingsLike {
  get(details: Record<string, unknown>): Promise<{ value?: unknown; levelOfControl?: string }>;
  set(details: { value: unknown; scope?: ChromeSettingScope }): Promise<void>;
  clear?(details: { scope?: ChromeSettingScope }): Promise<void>;
  onChange?: {
    addListener(listener: () => void): void;
    removeListener(listener: () => void): void;
  };
}

export interface ChromeProxyErrorListener {
  (details: { fatal?: boolean; error?: string; details?: string }): void;
}

export interface ChromeProxyLike {
  settings: ChromeProxySettingsLike;
  onProxyError?: {
    addListener(listener: ChromeProxyErrorListener): void;
    removeListener(listener: ChromeProxyErrorListener): void;
  };
}

export interface ChromeProxyApi {
  settings: ProxySettingsApi;
  onProxyError?: ProxyErrorApi;
}

/**
 * 把 chrome.proxy 包成 controller 依赖。
 * 两个易错点：`clear` 缺失时不能伪造一个空实现（否则 release 会假装成功）；
 * onProxyError 做了参数归一化，必须记录包装前后函数的对应关系，否则 removeListener 失效。
 */
export function chromeProxyApi(proxy: ChromeProxyLike): ChromeProxyApi {
  const settings: ProxySettingsApi = {
    async get(details) {
      const snapshot = await proxy.settings.get({ ...details });
      return { value: snapshot.value, levelOfControl: snapshot.levelOfControl };
    },
    async set({ value, scope }) {
      await proxy.settings.set(scope === undefined ? { value } : { value, scope });
    },
  };

  if (proxy.settings.clear) {
    const clear = proxy.settings.clear.bind(proxy.settings);
    settings.clear = async (details) => {
      await clear({ ...details });
    };
  }

  if (proxy.settings.onChange) {
    const onChange = proxy.settings.onChange;
    settings.onChange = {
      addListener(listener) {
        onChange.addListener(listener);
      },
      removeListener(listener) {
        onChange.removeListener(listener);
      },
    };
  }

  const result: ChromeProxyApi = { settings };

  if (proxy.onProxyError) {
    const source = proxy.onProxyError;
    const wrappers = new WeakMap<(details: ProxyErrorDetails) => void, ChromeProxyErrorListener>();
    result.onProxyError = {
      addListener(listener) {
        const wrapped: ChromeProxyErrorListener = (details) => {
          listener({
            fatal: details.fatal !== false,
            error: details.error ?? 'unknown',
            details: details.details ?? '',
          });
        };
        wrappers.set(listener, wrapped);
        source.addListener(wrapped);
      },
      removeListener(listener) {
        const wrapped = wrappers.get(listener);
        if (!wrapped) return;
        source.removeListener(wrapped);
        wrappers.delete(listener);
      },
    };
  }

  return result;
}

/* ------------------------------------------------------------------ */
/* badge                                                             */
/* ------------------------------------------------------------------ */

export interface BadgeApi {
  setText(details: { text: string }): void | Promise<void>;
  setBackgroundColor?(details: { color: string }): void | Promise<void>;
  setTitle?(details: { title: string }): void | Promise<void>;
}

/** chrome.action 的最小结构：注意方法名是 setBadgeText，不能与 BadgeApi 混用 */
export interface ChromeActionLike {
  setBadgeText(details: { text: string }): void | Promise<void>;
  setBadgeBackgroundColor?(details: { color: string }): void | Promise<void>;
  setTitle?(details: { title: string }): void | Promise<void>;
}

/** 把 chrome.action 映射成 BadgeApi；缺少可选方法时安静跳过，而不是把 undefined 当函数调用 */
export function chromeBadgeApi(action: ChromeActionLike): BadgeApi {
  return {
    async setText(details): Promise<void> {
      await action.setBadgeText(details);
    },
    async setBackgroundColor(details): Promise<void> {
      await action.setBadgeBackgroundColor?.(details);
    },
    async setTitle(details): Promise<void> {
      await action.setTitle?.(details);
    },
  };
}
