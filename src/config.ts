/**
 * 这个扩展做三件事：直连、跟随系统代理、或走自定义代理；外加让排除清单里的站点始终直连。
 *
 * 排除清单没法直接叠加在「跟随系统代理」上（Chrome 的 system 模式不允许按链接绕过），
 * 所以在有代理地址之后，分流会升级成 PAC：排除清单走直连，其余走该地址。
 * 这就是 proxy 字段的用途。
 */

export const CONFIG_SCHEMA_VERSION = 4;

/** 沿用旧键，老用户升级后不需要重新选择 */
export const CONFIG_STORAGE_KEY = 'simpleproxy.config';

export type AppMode = 'direct' | 'system' | 'custom';

export type ProxyType = 'http' | 'https' | 'socks4' | 'socks5';

export interface ProxyEndpoint {
  type: ProxyType;
  host: string;
  port: number;
  /** 空串表示该代理不需要认证 */
  username: string;
  password: string;
}

export interface AppConfig {
  schemaVersion: typeof CONFIG_SCHEMA_VERSION;
  mode: AppMode;
  /** 自定义出口；null 表示还没填 */
  proxy: ProxyEndpoint | null;
  /** 排除链接：域名（整站）、host 通配，或带 * 的 URL 通配 / URL 前缀 */
  excludes: string[];
}

/** 用户可见的名称：弹窗、角标、提示共用一份，避免各处措辞漂移 */
export const MODE_LABEL: Record<AppMode, string> = {
  direct: '直连',
  system: '系统代理',
  custom: '自定义',
};

export const PROXY_TYPE_LABEL: Record<ProxyType, string> = {
  http: 'HTTP',
  https: 'HTTPS',
  socks4: 'SOCKS4',
  socks5: 'SOCKS5',
};

export function isAppMode(value: unknown): value is AppMode {
  return value === 'direct' || value === 'system' || value === 'custom';
}

export function isProxyType(value: unknown): value is ProxyType {
  return value === 'http' || value === 'https' || value === 'socks4' || value === 'socks5';
}

export function isProxyEndpoint(value: unknown): value is ProxyEndpoint {
  if (typeof value !== 'object' || value === null) return false;
  const { type, host, port, username, password } = value as Record<string, unknown>;
  return (
    isProxyType(type) &&
    typeof host === 'string' &&
    host.trim() !== '' &&
    typeof port === 'number' &&
    Number.isInteger(port) &&
    port >= 1 &&
    port <= 65535 &&
    typeof username === 'string' &&
    typeof password === 'string'
  );
}

export function formatProxyEndpoint(proxy: ProxyEndpoint): string {
  return `${proxy.host}:${String(proxy.port)}`;
}

export function createDefaultConfig(): AppConfig {
  return { schemaVersion: CONFIG_SCHEMA_VERSION, mode: 'direct', proxy: null, excludes: [] };
}

/** 存储适配器：扩展侧是 chrome.storage.local，测试侧是内存实现 */
export interface ConfigStorage {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface LoadedConfig {
  config: AppConfig;
  /** 存储里是旧格式（v3 的 profiles/activeProfile、v2/v1 的极简结构或无法解析的内容），需要顺手写回 */
  legacy: boolean;
}

/**
 * 配置仓库：读取时兼容旧格式，写入前校验。
 *
 * `load()` 不抛错：读失败或内容损坏时退回默认的「直连」。
 * 这是有意的——直连不动用户代理设置，是唯一安全的兜底。
 */
export class ConfigStore {
  private readonly storage: ConfigStorage;

  constructor(storage: ConfigStorage) {
    this.storage = storage;
  }

  async load(): Promise<LoadedConfig> {
    let raw: unknown;
    try {
      raw = await this.storage.get(CONFIG_STORAGE_KEY);
    } catch {
      // 存储读不出来时不要假装知道用户的选择，也不要写回（写入大概率同样失败）
      return { config: createDefaultConfig(), legacy: false };
    }
    return migrate(raw);
  }

  async save(config: AppConfig): Promise<void> {
    if (!isAppMode(config.mode)) {
      throw new Error(`未知的代理模式：${String(config.mode)}`);
    }
    if (config.proxy !== null && !isProxyEndpoint(config.proxy)) {
      throw new Error('代理地址无效：需要类型、主机名与 1-65535 之间的端口');
    }
    if (!config.excludes.every((pattern) => typeof pattern === 'string' && pattern.trim() !== '')) {
      throw new Error('排除链接不能为空');
    }

    const proxy = config.proxy;
    await this.storage.set(CONFIG_STORAGE_KEY, {
      schemaVersion: CONFIG_SCHEMA_VERSION,
      mode: config.mode,
      proxy:
        proxy === null
          ? null
          : { type: proxy.type, host: proxy.host, port: proxy.port, username: proxy.username, password: proxy.password },
      excludes: [...config.excludes],
    });
  }

  async clear(): Promise<void> {
    await this.storage.remove(CONFIG_STORAGE_KEY);
  }
}

function migrate(raw: unknown): LoadedConfig {
  if (raw === undefined || raw === null) {
    return { config: createDefaultConfig(), legacy: false };
  }

  if (!isRecord(raw)) {
    // 存的是字符串之类：当作没配过，并让调用方覆盖掉这条坏数据
    return { config: createDefaultConfig(), legacy: true };
  }

  return {
    config: {
      schemaVersion: CONFIG_SCHEMA_VERSION,
      mode: modeOf(raw),
      proxy: proxyOf(raw.proxy),
      excludes: excludesOf(raw.excludes),
    },
    legacy: raw.schemaVersion !== CONFIG_SCHEMA_VERSION,
  };
}

function modeOf(raw: Record<string, unknown>): AppMode {
  if (isAppMode(raw.mode)) return raw.mode;

  // 更早的配置：出口写在 activeProfile / profiles 里，规则集已不再支持。
  // 只保留能一一对应的「系统代理」，其余一律直连。
  const activeProfile = typeof raw.activeProfile === 'string' ? raw.activeProfile : null;
  const profiles = isRecord(raw.profiles) ? raw.profiles : null;
  const active = activeProfile !== null && profiles !== null ? profiles[activeProfile] : undefined;

  return activeProfile === 'system' || (isRecord(active) && active.type === 'system') ? 'system' : 'direct';
}

function proxyOf(raw: unknown): ProxyEndpoint | null {
  if (!isRecord(raw)) return null;
  if (isProxyEndpoint(raw)) {
    return {
      type: raw.type,
      host: raw.host.toLowerCase(),
      port: raw.port,
      username: raw.username,
      password: raw.password,
    };
  }

  // v2 只有 host/port，按 HTTP 代理处理
  const { host, port } = raw;
  if (typeof host === 'string' && host.trim() !== '' && typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535) {
    return { type: 'http', host: host.toLowerCase(), port, username: '', password: '' };
  }
  return null;
}

function excludesOf(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === 'string' && item.trim() !== '');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
