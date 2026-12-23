import type { Authority } from './types.ts';

/** chrome.proxy.settings 的 levelOfControl → 有限权威状态 */
export function classifyAuthority(levelOfControl: string | undefined | null): Authority {
  switch (levelOfControl) {
    case 'controlled_by_this_extension':
      return 'self';
    case 'controllable_by_this_extension':
      return 'available';
    case 'controlled_by_other_extensions':
      return 'other';
    case 'not_controllable':
      return 'locked';
    default:
      return 'unknown';
  }
}

export interface AuthorityCopy {
  /** 出口卡主文案 */
  label: string;
  /** 副文案，解释为什么 */
  detail: string;
  /**
   * 是否需要用户显式点击「接管」才写入。
   * 注意 `other` 在 Chrome 里其实写得进去（后写者胜），这里要求显式接管是产品选择：
   * 不静默抢别人的配置。
   */
  requiresTakeOver: boolean;
}

export const AUTHORITY_COPY: Record<Authority, AuthorityCopy> = {
  self: {
    label: '正在生效',
    detail: '当前代理配置由本扩展控制',
    requiresTakeOver: false,
  },
  available: {
    label: '可以接管',
    detail: '当前没有其他扩展控制代理配置',
    requiresTakeOver: false,
  },
  other: {
    label: '被其他扩展接管',
    detail: '写入会覆盖对方配置，需要显式接管',
    requiresTakeOver: true,
  },
  locked: {
    label: '被企业策略锁定',
    detail: '策略不允许修改代理配置，本扩展只读',
    requiresTakeOver: true,
  },
  unknown: {
    label: '状态未知',
    detail: '读取代理配置失败，无法判断当前出口',
    requiresTakeOver: true,
  },
};

/** 非致命代理错误时浏览器会自动回退直连，界面需要如实说明 */
export function describeProxyError(fatal: boolean): string {
  return fatal ? '代理不可用：浏览器已停止使用该代理' : '代理暂时不可用：浏览器已临时回退直连';
}
