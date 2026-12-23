import type { AppConfig } from '../config.ts';
import { CONFIG_SCHEMA_VERSION, isAppMode, isProxyType } from '../config.ts';
import type { ControllerState } from '../controller/types.ts';
import { normalizeExcludeInput, parseProxyInput, resolveSetting } from '../pac.ts';
import type { ApplyModeOptions, ApplyModeResult } from '../runtime/apply-mode.ts';
import type { PopupRequest, PopupResponse, PopupSnapshot } from '../runtime/messages.ts';

export interface MessageHandlerDeps {
  load(): Promise<AppConfig>;
  save(config: AppConfig): Promise<void>;
  apply(options?: ApplyModeOptions): Promise<ApplyModeResult>;
  getState(): ControllerState;
}

export type MessageHandler = (request: PopupRequest) => Promise<PopupResponse>;

/**
 * popup 消息处理：只做「改配置 → 存 → 重新应用」，
 * 不直接碰 chrome.proxy，保证所有写入都经过同一套校验与回滚。
 */
export function createMessageHandler(deps: MessageHandlerDeps): MessageHandler {
  const snapshotOf = (config: AppConfig, warnings: readonly string[]): PopupSnapshot => ({
    config,
    state: deps.getState(),
    warnings: [...warnings],
  });

  /** 先落盘再应用：落盘失败时不写代理，避免「界面说改了、实际没改」 */
  const commit = async (config: AppConfig): Promise<PopupResponse> => {
    try {
      await deps.save(config);
    } catch (error) {
      return { ok: false, message: `保存失败：${messageOf(error)}` };
    }
    const applied = await deps.apply();
    return { ok: true, snapshot: snapshotOf(applied.config, applied.warnings) };
  };

  return async (request: PopupRequest): Promise<PopupResponse> => {
    switch (request.type) {
      case 'apply': {
        const applied = await deps.apply();
        return { ok: true, snapshot: snapshotOf(applied.config, applied.warnings) };
      }

      case 'getSnapshot': {
        const config = await deps.load();
        return { ok: true, snapshot: snapshotOf(config, resolveSetting(config).warnings) };
      }

      case 'setMode': {
        if (!isAppMode(request.mode)) {
          return { ok: false, message: `未知的代理模式：${request.mode}` };
        }
        const config = await deps.load();
        return commit({ ...config, schemaVersion: CONFIG_SCHEMA_VERSION, mode: request.mode });
      }

      case 'setProxy': {
        const address = request.address.trim();
        const username = request.username.trim();
        const config = await deps.load();

        if (address === '') {
          return commit({ ...config, proxy: null });
        }

        const parsed = parseProxyInput(address);
        if (parsed === null) {
          return { ok: false, message: '代理地址格式应为 主机:端口，例如 127.0.0.1:7890' };
        }
        if (!isProxyType(request.proxyType)) {
          return { ok: false, message: `未知的代理类型：${request.proxyType}` };
        }

        return commit({
          ...config,
          proxy: {
            type: request.proxyType,
            host: parsed.host,
            port: parsed.port,
            username,
            // 密码不 trim：首尾空格可能是密码的一部分
            password: request.password,
          },
        });
      }

      case 'addExclude': {
        const pattern = normalizeExcludeInput(request.pattern);
        if (pattern === null) {
          return { ok: false, message: '无法识别的链接：请输入完整 URL（含 https://）或域名，支持 * 通配符' };
        }

        const config = await deps.load();
        if (config.excludes.includes(pattern)) {
          // 重复添加不算错误，直接回快照让界面保持原样
          return { ok: true, snapshot: snapshotOf(config, resolveSetting(config).warnings) };
        }
        return commit({ ...config, excludes: [...config.excludes, pattern] });
      }

      case 'removeExclude': {
        const config = await deps.load();
        return commit({ ...config, excludes: config.excludes.filter((item) => item !== request.pattern) });
      }

      case 'takeOver': {
        const applied = await deps.apply({ takeOver: true });
        return { ok: true, snapshot: snapshotOf(applied.config, applied.warnings) };
      }
    }
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
