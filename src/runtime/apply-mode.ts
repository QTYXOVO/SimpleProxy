import type { AppConfig, ConfigStore } from '../config.ts';
import type { ApplyResult, ApplyStatus } from '../controller/types.ts';
import type { ProxyController } from '../controller/proxy-controller.ts';
import { resolveSetting } from '../pac.ts';

export interface ApplyModeOptions {
  /** 用户在弹窗里确认过的显式接管：忽略「被其他扩展/策略控制」的只读判断 */
  takeOver?: boolean;
}

export interface ApplyModeResult {
  status: ApplyStatus;
  config: AppConfig;
  applied: ApplyResult;
  /** 模式没完全按配置生效的原因（如排除清单缺代理地址），由界面显示 */
  warnings: string[];
}

/**
 * 存储 → 生效 的唯一入口：把配置翻译成一个 chrome.proxy 设置。
 *
 * hash 由 resolveSetting 算出（含代理地址与排除清单），所以同一份配置重复应用是
 * unchanged，Service Worker 每次唤醒都可以放心调用；而改了排除清单一定会重新写入。
 */
export async function applyMode(
  store: ConfigStore,
  controller: ProxyController,
  options: ApplyModeOptions = {},
): Promise<ApplyModeResult> {
  const loaded = await store.load();

  // 旧格式顺手写回新结构；写不进去也不该挡住这次生效，下次 load 仍会算出一致的结果
  if (loaded.legacy) {
    try {
      await store.save(loaded.config);
    } catch {
      // 忽略：配置会在下次成功写入时自然收敛
    }
  }

  const resolved = resolveSetting(loaded.config);
  const input = { profile: loaded.config.mode, hash: resolved.hash, setting: resolved.setting };
  const applied = options.takeOver ? await controller.takeOver(input) : await controller.apply(input);

  return {
    status: applied.status,
    config: loaded.config,
    applied,
    warnings: resolved.warnings,
  };
}
