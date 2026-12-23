import { classifyAuthority } from './authority.ts';
import type {
  ApplyInput,
  ApplyResult,
  ControllerError,
  ControllerState,
  ProxyControllerDeps,
  ProxyErrorDetails,
  ProxyMode,
  ProxySetting,
  StateListener,
} from './types.ts';

export type ChromeSettingScope = 'regular' | 'incognito_persistent' | 'incognito_session_only';

export interface ProxyControllerOptions {
  /** P0 只处理常规窗口；隐身窗口的 scope 行为仍在设计文档的未决项里 */
  scope?: ChromeSettingScope;
}

interface LastGood {
  setting: ProxySetting;
  hash: string;
  profile: string;
}

const PROXY_MODES: readonly ProxyMode[] = ['direct', 'auto_detect', 'pac_script', 'fixed_servers', 'system'];

/**
 * 代理配置控制器。
 *
 * 只做三件事：写 chrome.proxy、读回有效配置、把「谁在管」翻译成有限状态。
 * 不编译、不存储、不渲染——编译归 pac-compiler，编排归上层。
 *
 * 关键约束（对应设计文档 3.1 / 9）：
 * - 不静默抢其他扩展的配置：非 force 时遇到 other/locked 直接返回 blocked。
 * - 不覆盖可用配置：写入失败时回滚到 last-known-good，而不是留下半成品。
 * - 不一致必须可见：写入成功但读回不是自己，返回 stolen 而不是假装成功。
 */
export class ProxyController {
  private readonly deps: ProxyControllerDeps;
  private readonly scope: ChromeSettingScope;
  private readonly listeners = new Set<StateListener>();
  private lastGood: LastGood | null = null;
  private state: ControllerState = {
    authority: 'unknown',
    desiredProfile: null,
    appliedProfile: null,
    appliedHash: null,
    appliedAt: null,
    effectiveMode: null,
    lastError: null,
    proxyError: null,
  };

  constructor(deps: ProxyControllerDeps, options: ProxyControllerOptions = {}) {
    this.deps = deps;
    this.scope = options.scope ?? 'regular';
    deps.settings.onChange?.addListener(this.handleSettingsChange);
    deps.onProxyError?.addListener(this.handleProxyError);
  }

  getState(): ControllerState {
    return { ...this.state };
  }

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** 只读刷新：读取有效配置与权威状态，不写入 */
  async refresh(): Promise<ControllerState> {
    try {
      const snapshot = await this.deps.settings.get({});
      this.state.authority = classifyAuthority(snapshot.levelOfControl);
      this.state.effectiveMode = readMode(snapshot.value);
    } catch (error) {
      this.state.authority = 'unknown';
      this.state.effectiveMode = null;
      this.state.lastError = { code: 'read_failed', message: messageOf(error) };
    }
    this.emit();
    return this.getState();
  }

  /** 应用一份已编译的配置；幂等，重复应用同一 hash 不会重复写入 */
  async apply(input: ApplyInput): Promise<ApplyResult> {
    this.state.desiredProfile = input.profile;

    const current = await this.refresh();
    if (current.authority === 'unknown') {
      return { status: 'failed', state: current, error: current.lastError };
    }

    if (!input.force && (current.authority === 'other' || current.authority === 'locked')) {
      return { status: 'blocked', state: current, error: null };
    }

    if (
      current.authority === 'self' &&
      this.state.appliedHash === input.hash &&
      this.state.appliedProfile === input.profile
    ) {
      return { status: 'unchanged', state: current, error: null };
    }

    try {
      await this.deps.settings.set({ value: input.setting, scope: this.scope });
    } catch (error) {
      return await this.rollbackAfter(error);
    }

    this.lastGood = { setting: input.setting, hash: input.hash, profile: input.profile };
    this.state.appliedHash = input.hash;
    this.state.appliedProfile = input.profile;
    this.state.appliedAt = this.now();
    this.state.lastError = null;

    const after = await this.refresh();
    if (after.authority !== 'self') {
      return { status: 'stolen', state: after, error: null };
    }
    return { status: 'applied', state: after, error: null };
  }

  /** 显式接管：用户在出口卡上确认后才调用 */
  async takeOver(input: Omit<ApplyInput, 'force'>): Promise<ApplyResult> {
    return this.apply({ ...input, force: true });
  }

  /** 放弃 claim，把代理配置还给浏览器默认（对应 revertOnDisable） */
  async release(): Promise<ControllerState> {
    if (!this.deps.settings.clear) {
      return this.getState();
    }
    try {
      await this.deps.settings.clear({ scope: this.scope });
      this.lastGood = null;
      this.state.appliedHash = null;
      this.state.appliedProfile = null;
      this.state.appliedAt = null;
    } catch (error) {
      this.state.lastError = { code: 'write_failed', message: messageOf(error) };
      this.emit();
      return this.getState();
    }
    return this.refresh();
  }

  dispose(): void {
    this.deps.settings.onChange?.removeListener(this.handleSettingsChange);
    this.deps.onProxyError?.removeListener(this.handleProxyError);
    this.listeners.clear();
  }

  private async rollbackAfter(error: unknown): Promise<ApplyResult> {
    const failure: ControllerError = { code: 'write_failed', message: messageOf(error) };
    this.state.lastError = failure;

    const lastGood = this.lastGood;
    if (!lastGood) {
      this.emit();
      return { status: 'failed', state: this.getState(), error: failure };
    }

    try {
      await this.deps.settings.set({ value: lastGood.setting, scope: this.scope });
    } catch (rollbackError) {
      const combined: ControllerError = {
        code: 'rollback_failed',
        message: `${failure.message}；回滚同样失败：${messageOf(rollbackError)}`,
      };
      this.state.lastError = combined;
      this.emit();
      return { status: 'failed', state: this.getState(), error: combined };
    }

    this.state.appliedHash = lastGood.hash;
    this.state.appliedProfile = lastGood.profile;
    const after = await this.refresh();
    return { status: 'rolled_back', state: after, error: failure };
  }

  private readonly handleSettingsChange = (): void => {
    // 只读刷新，不会反向触发 onChange，因此没有自激循环
    void this.refresh();
  };

  private readonly handleProxyError = (details: ProxyErrorDetails): void => {
    const record = {
      fatal: details.fatal !== false,
      error: details.error ?? 'unknown',
      details: details.details ?? '',
    };
    this.state.proxyError = record;
    if (record.fatal) {
      this.state.lastError = {
        code: 'proxy_error',
        message: record.details === '' ? record.error : `${record.error}：${record.details}`,
      };
    }
    this.emit();
  };

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private emit(): void {
    if (this.listeners.size === 0) return;
    const snapshot = this.getState();
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch {
        // 单个订阅者出错不应影响其他订阅者与控制器状态
      }
    }
  }
}

export function createProxyController(
  deps: ProxyControllerDeps,
  options?: ProxyControllerOptions,
): ProxyController {
  return new ProxyController(deps, options);
}

function readMode(value: unknown): ProxyMode | null {
  if (typeof value !== 'object' || value === null) return null;
  const mode = (value as { mode?: unknown }).mode;
  if (typeof mode !== 'string') return null;
  return (PROXY_MODES as readonly string[]).includes(mode) ? (mode as ProxyMode) : null;
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return String(error);
}
