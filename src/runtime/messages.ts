import type { AppConfig } from '../config.ts';
import type { ControllerState } from '../controller/types.ts';

/** popup 与 Service Worker 之间的消息契约 */
export interface PopupSnapshot {
  /** load 有兜底，所以配置一定完整可渲染 */
  config: AppConfig;
  state: ControllerState;
  /** 配置没完全生效的原因（如排除清单缺代理地址） */
  warnings: string[];
}

export type PopupRequest =
  /** 让后台确保配置已生效（SW 被回收后再打开弹窗也能自愈） */
  | { type: 'apply' }
  | { type: 'getSnapshot' }
  /** 切换模式。来自扩展外的消息不受类型保护，所以这里收 string 由后台校验 */
  | { type: 'setMode'; mode: string }
  /** 设置代理：地址为空表示清除；类型与账号密码始终整体提交 */
  | { type: 'setProxy'; proxyType: string; address: string; username: string; password: string }
  /** 新增排除条目：完整 URL、域名或通配符 */
  | { type: 'addExclude'; pattern: string }
  | { type: 'removeExclude'; pattern: string }
  /** 显式接管被其他扩展控制的代理配置 */
  | { type: 'takeOver' };

export type PopupResponse = { ok: true; snapshot: PopupSnapshot } | { ok: false; message: string };
