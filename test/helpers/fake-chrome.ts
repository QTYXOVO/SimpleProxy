import type { ProxyErrorDetails, ProxySettingsApi } from '../../src/controller/types.ts';
import type { ConfigStorage } from '../../src/config.ts';
import type { BadgeApi, ChromeProxyLike, StorageAreaLike } from '../../src/runtime/adapters.ts';

/** 内存版配置存储：供 ConfigStore 与计数版本复用 */
export function createMemoryStorage(initial: Record<string, unknown> = {}): ConfigStorage {
  const data = new Map<string, unknown>(Object.entries(initial));
  return {
    async get(key: string): Promise<unknown> {
      return data.get(key);
    },
    async set(key: string, value: unknown): Promise<void> {
      data.set(key, value);
    },
    async remove(key: string): Promise<void> {
      data.delete(key);
    },
  };
}

export class FakeProxySettings implements ProxySettingsApi {
  value: unknown;
  levelOfControl: string;
  writes: unknown[] = [];
  clears = 0;
  failNextWrite: Error | null = null;
  failRead: Error | null = null;
  afterWriteLevel: string | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(initial: { value?: unknown; levelOfControl?: string } = {}) {
    this.value = initial.value ?? { mode: 'system' };
    this.levelOfControl = initial.levelOfControl ?? 'controllable_by_this_extension';
  }

  readonly onChange = {
    addListener: (listener: () => void): void => {
      this.listeners.add(listener);
    },
    removeListener: (listener: () => void): void => {
      this.listeners.delete(listener);
    },
  };

  async get(): Promise<{ value: unknown; levelOfControl: string }> {
    if (this.failRead) throw this.failRead;
    return { value: this.value, levelOfControl: this.levelOfControl };
  }

  async set(details: { value: unknown }): Promise<void> {
    if (this.failNextWrite) {
      const error = this.failNextWrite;
      this.failNextWrite = null;
      throw error;
    }
    if (this.levelOfControl === 'not_controllable') {
      throw new Error('This setting is not controllable.');
    }
    this.value = details.value;
    this.writes.push(details.value);
    this.levelOfControl = this.afterWriteLevel ?? 'controlled_by_this_extension';
    this.afterWriteLevel = null;
  }

  async clear(): Promise<void> {
    this.clears += 1;
  }

  emitChange(): void {
    for (const listener of [...this.listeners]) listener();
  }

  get listenerCount(): number {
    return this.listeners.size;
  }
}

export class FakeProxyErrors {
  private readonly listeners = new Set<(details: ProxyErrorDetails) => void>();

  addListener(listener: (details: ProxyErrorDetails) => void): void {
    this.listeners.add(listener);
  }

  removeListener(listener: (details: ProxyErrorDetails) => void): void {
    this.listeners.delete(listener);
  }

  emit(details: ProxyErrorDetails): void {
    for (const listener of [...this.listeners]) listener(details);
  }

  get listenerCount(): number {
    return this.listeners.size;
  }
}

export class FakeBadge implements BadgeApi {
  texts: string[] = [];
  colors: string[] = [];
  titles: string[] = [];

  setText(details: { text: string }): void {
    this.texts.push(details.text);
  }

  setBackgroundColor(details: { color: string }): void {
    this.colors.push(details.color);
  }

  setTitle(details: { title: string }): void {
    this.titles.push(details.title);
  }

  get lastText(): string {
    return this.texts.at(-1) ?? '';
  }
}

export class FakeStorageArea implements StorageAreaLike {
  readonly data = new Map<string, unknown>();

  async get(keys: string | string[] | null): Promise<Record<string, unknown>> {
    if (keys === null) return Object.fromEntries(this.data);
    const list = Array.isArray(keys) ? keys : [keys];
    const out: Record<string, unknown> = {};
    for (const key of list) {
      if (this.data.has(key)) out[key] = this.data.get(key);
    }
    return out;
  }

  async set(items: Record<string, unknown>): Promise<void> {
    for (const [key, value] of Object.entries(items)) this.data.set(key, value);
  }

  async remove(keys: string | string[]): Promise<void> {
    const list = Array.isArray(keys) ? keys : [keys];
    for (const key of list) this.data.delete(key);
  }
}

export function createFakeChrome(initial: { levelOfControl?: string } = {}): {
  storageArea: FakeStorageArea;
  settings: FakeProxySettings;
  errors: FakeProxyErrors;
  badge: FakeBadge;
  proxy: ChromeProxyLike;
} {
  const settings = new FakeProxySettings(initial);
  const errors = new FakeProxyErrors();
  return {
    storageArea: new FakeStorageArea(),
    settings,
    errors,
    badge: new FakeBadge(),
    proxy: { settings, onProxyError: errors },
  };
}

/** 统计写入次数的存储：用来断言「链路上不会偷偷落盘」 */
export function countingStorage(initial: Record<string, unknown> = {}): {
  storage: ConfigStorage;
  stats: { writes: number; reads: number };
} {
  const base = createMemoryStorage(initial);
  const stats = { writes: 0, reads: 0 };
  return {
    stats,
    storage: {
      async get(key: string): Promise<unknown> {
        stats.reads += 1;
        return base.get(key);
      },
      async set(key: string, value: unknown): Promise<void> {
        stats.writes += 1;
        await base.set(key, value);
      },
      async remove(key: string): Promise<void> {
        await base.remove(key);
      },
    },
  };
}
