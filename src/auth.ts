import type { ProxyEndpoint } from './config.ts';

/**
 * 代理认证自动填充。
 *
 * Chrome 没有办法把账号密码写进代理配置（chrome.proxy 与 PAC 都没有凭据字段），
 * 唯一合法的补位点是「代理发起 407 认证挑战」这一刻：MV3 用 webRequestAuthProvider
 * 权限，在 onAuthRequired 里同步/异步回答凭据。
 */
export interface AuthDetails {
  /** true 表示这次挑战来自代理，而不是网站自身 */
  isProxy: boolean;
  challenger?: { host?: string; port?: number };
  scheme?: string;
}

export interface AuthResponse {
  authCredentials: { username: string; password: string };
}

export type AuthListener = (details: AuthDetails) => Promise<AuthResponse | undefined>;

export interface AuthRequiredApi {
  addListener(
    listener: AuthListener,
    filter: { urls: string[] },
    options?: string[],
  ): void;
  removeListener(listener: AuthListener): void;
}

/**
 * 决定要不要替这次挑战填凭据。
 * 只认「我们配置的那个代理 + 填了账号」的情况，其余一律袖手旁观，
 * 免得把密码发给别的服务器。
 */
export function answerAuthChallenge(
  details: AuthDetails,
  proxy: ProxyEndpoint | null,
): AuthResponse | undefined {
  if (!details.isProxy) return undefined;
  if (proxy === null || proxy.username === '') return undefined;

  const challenger = details.challenger?.host?.toLowerCase();
  if (challenger !== undefined && challenger !== proxy.host) return undefined;

  return { authCredentials: { username: proxy.username, password: proxy.password } };
}

export interface ProxyAuthOptions {
  api: AuthRequiredApi;
  loadProxy(): Promise<ProxyEndpoint | null>;
}

/** 注册自动填充；返回注销函数（测试与热重载用） */
export function registerProxyAuth(options: ProxyAuthOptions): () => void {
  const listener: AuthListener = async (details) => {
    try {
      return answerAuthChallenge(details, await options.loadProxy());
    } catch {
      // 读配置失败就交给 Chrome 弹框，不要卡住请求
      return undefined;
    }
  };

  options.api.addListener(listener, { urls: ['<all_urls>'] }, ['asyncBlocking']);

  return () => {
    options.api.removeListener(listener);
  };
}
