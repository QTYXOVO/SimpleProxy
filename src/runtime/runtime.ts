import type { AppMode } from '../config.ts';
import { ConfigStore } from '../config.ts';
import { ProxyController } from '../controller/proxy-controller.ts';
import type { ControllerState } from '../controller/types.ts';
import type { BadgeApi, ChromeProxyLike, StorageAreaLike } from './adapters.ts';
import { chromeProxyApi, chromeStorageAdapter } from './adapters.ts';
import type { ApplyModeOptions, ApplyModeResult } from './apply-mode.ts';
import { applyMode } from './apply-mode.ts';
import { badgeFor } from './badge.ts';

export interface RuntimeDeps {
  /** chrome.storage.local（或 .sync，由调用方决定） */
  storageArea: StorageAreaLike;
  proxy: ChromeProxyLike;
  /** chrome.action；缺省时不更新角标 */
  badge?: BadgeApi;
}

export interface Runtime {
  store: ConfigStore;
  controller: ProxyController;
  /** 完整链路：load → apply → 刷新角标 */
  apply(options?: ApplyModeOptions): Promise<ApplyModeResult>;
  syncBadge(state?: ControllerState): Promise<void>;
  dispose(): void;
}

/**
 * Service Worker 的装配层：把 store / controller 接起来，并把 ControllerState 映射成角标。
 * 重复调用 apply() 是安全的（controller 按 hash 去重）。
 */
export function createRuntime(deps: RuntimeDeps): Runtime {
  const store = new ConfigStore(chromeStorageAdapter(deps.storageArea));
  const proxyApi = chromeProxyApi(deps.proxy);
  const controller = new ProxyController({
    settings: proxyApi.settings,
    ...(proxyApi.onProxyError ? { onProxyError: proxyApi.onProxyError } : {}),
  });

  let mode: AppMode | null = null;

  const syncBadge = async (state: ControllerState = controller.getState()): Promise<void> => {
    if (!deps.badge) return;
    const spec = badgeFor(state, mode);
    await deps.badge.setText({ text: spec.text });
    await deps.badge.setBackgroundColor?.({ color: spec.color });
    await deps.badge.setTitle?.({ title: spec.title });
  };

  // 外部改动（其他扩展写入、用户在系统里切换）也会让角标跟着变；
  // 但首次 apply 之前还不知道模式，先不刷，避免闪一个错误的徽标
  const unsubscribe = controller.subscribe((state) => {
    if (mode === null) return;
    void syncBadge(state);
  });

  const apply = async (options: ApplyModeOptions = {}): Promise<ApplyModeResult> => {
    const result = await applyMode(store, controller, options);
    mode = result.config.mode;
    await syncBadge(result.applied.state);
    return result;
  };

  return {
    store,
    controller,
    apply,
    syncBadge,
    dispose(): void {
      unsubscribe();
      controller.dispose();
    },
  };
}
