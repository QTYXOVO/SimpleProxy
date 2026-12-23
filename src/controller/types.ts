/** 与 chrome.proxy.ProxyConfig.mode 同名字，收敛成有限集合 */
export type ProxyMode = 'direct' | 'auto_detect' | 'pac_script' | 'fixed_servers' | 'system';

/** 与 chrome.proxy.ProxyConfig 同构，字段名保持与 Chrome 一致 */
export interface ProxySetting {
  mode: ProxyMode;
  pacScript?: {
    url?: string;
    data?: string;
    mandatory?: boolean;
  };
  rules?: {
    singleProxy?: { scheme: string; host: string; port: number };
    bypassList?: string[];
  };
}

/**
 * 「出口权威」：谁在真正控制浏览器代理配置。
 * 对应 chrome.proxy.settings.get() 的 levelOfControl，但收敛成有限状态，
 * 让界面只做一次分支，而不是各自解释 string。
 */
export type Authority = 'self' | 'available' | 'other' | 'locked' | 'unknown';

export interface ChromeSettingSnapshot {
  value: unknown;
  levelOfControl: string | undefined;
}

/** 与 chrome.proxy.settings 的签名一致；依赖注入以便脱离浏览器单测 */
export interface ProxySettingsApi {
  get(details?: { incognito?: boolean }): Promise<ChromeSettingSnapshot>;
  set(details: {
    value: unknown;
    scope?: 'regular' | 'incognito_persistent' | 'incognito_session_only';
  }): Promise<void>;
  /** 放弃本扩展的 claim，让代理配置回到浏览器默认/更下层控制者 */
  clear?(details?: { scope?: 'regular' | 'incognito_persistent' | 'incognito_session_only' }): Promise<void>;
  onChange?: {
    addListener(listener: () => void): void;
    removeListener(listener: () => void): void;
  };
}

export interface ProxyErrorDetails {
  fatal: boolean;
  error?: string;
  details?: string;
}

export interface ProxyErrorApi {
  addListener(listener: (details: ProxyErrorDetails) => void): void;
  removeListener(listener: (details: ProxyErrorDetails) => void): void;
}

export interface ProxyControllerDeps {
  settings: ProxySettingsApi;
  onProxyError?: ProxyErrorApi;
  now?: () => number;
}

export type ControllerErrorCode = 'read_failed' | 'write_failed' | 'rollback_failed' | 'proxy_error';

export interface ControllerError {
  code: ControllerErrorCode;
  message: string;
}

export interface ProxyErrorRecord {
  fatal: boolean;
  error: string;
  details: string;
}

export interface ControllerState {
  authority: Authority;
  /** 期望出口（来自 Config，编译失败时仍然是它） */
  desiredProfile: string | null;
  /** 最近一次成功写入的出口 */
  appliedProfile: string | null;
  appliedHash: string | null;
  appliedAt: number | null;
  /** 浏览器当前实际生效的代理模式，可能来自其他扩展或企业策略 */
  effectiveMode: ProxyMode | null;
  lastError: ControllerError | null;
  /** 最近一次 proxy.onProxyError（非致命时浏览器会自动回退直连） */
  proxyError: ProxyErrorRecord | null;
}

export interface ApplyInput {
  profile: string;
  hash: string;
  setting: ProxySetting;
  /** 显式接管：忽略「被其他扩展/策略控制」的只读判断 */
  force?: boolean;
}

export type ApplyStatus = 'applied' | 'unchanged' | 'blocked' | 'stolen' | 'rolled_back' | 'failed';

export interface ApplyResult {
  status: ApplyStatus;
  state: ControllerState;
  error: ControllerError | null;
}

export type StateListener = (state: ControllerState) => void;
