import type { AppMode } from '../config.ts';
import { MODE_LABEL } from '../config.ts';
import type { ControllerState } from '../controller/types.ts';

export interface BadgeSpec {
  text: string;
  color: string;
  title: string;
}

/** 角标配色：正常/告警/失败/空闲。中性态不做主题适配，Chrome 角标只有这一层 */
export const BADGE_COLORS = {
  normal: '#1B6E3C',
  warning: '#A25B00',
  danger: '#A32019',
  idle: '#5F6368',
} as const;

/** 角标只放出口的首字母：工具栏上再多一个字都挤 */
export const MODE_INITIAL: Record<AppMode, string> = {
  direct: 'D',
  system: 'S',
  custom: 'C',
};

/**
 * 角标只回答一个问题：「现在到底是什么状态」。
 * 顺序有意为之：先报冲突（配置没生效），再报故障（生效但不可用），最后才是正常模式。
 */
export function badgeFor(state: ControllerState, mode: AppMode | null): BadgeSpec {
  if (state.authority === 'locked') {
    return { text: 'L', color: BADGE_COLORS.warning, title: 'SimpleProxy · 被企业策略锁定' };
  }

  if (state.authority === 'other') {
    return { text: '!', color: BADGE_COLORS.warning, title: 'SimpleProxy · 被其他扩展接管' };
  }

  if (state.authority === 'unknown') {
    return { text: '?', color: BADGE_COLORS.idle, title: 'SimpleProxy · 无法读取代理配置' };
  }

  if (state.proxyError?.fatal) {
    return {
      text: 'ERR',
      color: BADGE_COLORS.danger,
      title: `SimpleProxy · 代理不可用：${state.proxyError.error}`,
    };
  }

  if (mode === null) {
    return { text: '', color: BADGE_COLORS.idle, title: 'SimpleProxy · 尚未读取配置' };
  }

  const text = MODE_INITIAL[mode];

  return {
    text,
    color: BADGE_COLORS.normal,
    title: `SimpleProxy · ${MODE_LABEL[mode]}`,
  };
}
