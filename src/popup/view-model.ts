import type { AppConfig, AppMode, ProxyType } from '../config.ts';
import { MODE_LABEL, formatProxyEndpoint, isProxyType } from '../config.ts';
import type { ControllerState } from '../controller/types.ts';
import { AUTHORITY_COPY, describeProxyError } from '../controller/authority.ts';
import { describeExclude } from '../pac.ts';

export interface ExcludeRow {
  pattern: string;
  /** 这条排除的匹配方式（整站 / 按链接前缀 / 通配） */
  detail: string;
}

export interface PopupViewModel {
  authorityLabel: string;
  authorityDetail: string;
  /** 冲突态：需要用户点「接管」才写入 */
  requiresTakeOver: boolean;
  mode: AppMode;
  /** 当前模式的友好名称 */
  modeLabel: string;
  /** 三态开关是否可点（企业策略锁定时只读） */
  disabled: boolean;
  /** 代理配置回填到表单的四个值 */
  proxyType: ProxyType;
  proxyAddress: string;
  proxyUsername: string;
  proxyPassword: string;
  proxyConfigured: boolean;
  excludes: ExcludeRow[];
  alerts: string[];
}

/** popup 的纯视图模型：不碰 DOM，便于单测 */
export function buildViewModel(
  config: AppConfig,
  state: ControllerState,
  warnings: readonly string[] = [],
): PopupViewModel {
  const copy = AUTHORITY_COPY[state.authority];

  const alerts = [...warnings];
  if (state.proxyError) alerts.push(describeProxyError(state.proxyError.fatal));
  if (state.lastError && state.lastError.code !== 'proxy_error') alerts.push(state.lastError.message);
  if (state.authority === 'unknown') alerts.push(copy.detail);

  const proxy = config.proxy;

  return {
    authorityLabel: copy.label,
    authorityDetail: copy.detail,
    requiresTakeOver: copy.requiresTakeOver,
    mode: config.mode,
    modeLabel: MODE_LABEL[config.mode],
    disabled: state.authority === 'locked',
    proxyType: proxy !== null && isProxyType(proxy.type) ? proxy.type : 'http',
    proxyAddress: proxy === null ? '' : formatProxyEndpoint(proxy),
    proxyUsername: proxy?.username ?? '',
    proxyPassword: proxy?.password ?? '',
    proxyConfigured: proxy !== null,
    excludes: config.excludes.map((pattern) => ({ pattern, detail: describeExclude(pattern) })),
    alerts,
  };
}
