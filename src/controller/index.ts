export type {
  ApplyInput,
  ApplyResult,
  ApplyStatus,
  Authority,
  ChromeSettingSnapshot,
  ControllerError,
  ControllerErrorCode,
  ControllerState,
  ProxyControllerDeps,
  ProxyErrorApi,
  ProxyErrorDetails,
  ProxyErrorRecord,
  ProxyMode,
  ProxySetting,
  ProxySettingsApi,
  StateListener,
} from './types.ts';
export type { AuthorityCopy } from './authority.ts';
export { AUTHORITY_COPY, classifyAuthority, describeProxyError } from './authority.ts';
export type { ChromeSettingScope, ProxyControllerOptions } from './proxy-controller.ts';
export { ProxyController, createProxyController } from './proxy-controller.ts';
