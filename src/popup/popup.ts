import type { AppConfig, AppMode } from '../config.ts';
import { MODE_LABEL, PROXY_TYPE_LABEL } from '../config.ts';
import { PROXY_PLACEHOLDER } from '../pac.ts';
import type { PopupRequest, PopupResponse, PopupSnapshot } from '../runtime/messages.ts';
import { MODE_INITIAL } from '../runtime/badge.ts';
import { LATENCY_ENDPOINTS, gradeLatency, measureLatency, pageEndpoint } from '../latency.ts';
import { buildViewModel } from './view-model.ts';

const root = document.getElementById('app');
if (!root) throw new Error('popup 缺少 #app 容器');

const APP_MODES: readonly AppMode[] = ['direct', 'system', 'custom'];

/** chrome.tabs 的最小结构：省略回调时 MV3 返回 Promise，而 @types/chrome 仍以回调签名为主 */
interface TabsLike {
  query(info: { active: boolean; currentWindow: boolean }): Promise<Array<{ url?: string }>>;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  if (text !== undefined) node.textContent = text;
  return node;
}

async function send(request: PopupRequest): Promise<PopupResponse | null> {
  try {
    return (await chrome.runtime.sendMessage(request)) as PopupResponse;
  } catch {
    return null;
  }
}

let current: PopupSnapshot | null = null;
/** 当前标签页的域名：用作「加入排除」的目标，拿不到就禁用入口 */
let currentHost: string | null = null;
/** 当前标签页的链接：延迟测试的目标，拿不到就退回公网轻量站点 */
let currentPageUrl: string | null = null;
/** 上一次真正渲染出来的模式：用来判断这次是不是「切换」 */
let renderedMode: AppMode | null = null;
/** 点了但还没拿到响应的目标模式：滑块先滑，避免等一个来回 */
let pendingMode: AppMode | null = null;

/** 延迟测试的状态：重绘后仍要保留结果，所以放在渲染函数外面 */
type LatencyState =
  | { status: 'idle' }
  | { status: 'running' }
  | { status: 'done'; ms: number; endpoint: string; url: string }
  | { status: 'error'; message: string };

let latency: LatencyState = { status: 'idle' };
let latencyAbort: AbortController | null = null;
/** 指向最新一次渲染的延迟行：异步结果回来时更新它而不是已经脱离文档的旧节点 */
let repaintLatency: (() => void) | null = null;

/** 出口标签：让「当前模式」一眼看出流量去了哪里 */
function routeTag(config: PopupSnapshot['config']): string {
  if (config.mode === 'direct') return 'DIRECT';
  const proxy = config.proxy;
  if (proxy === null) return config.mode === 'custom' ? '未配置' : 'SYSTEM';
  return config.excludes.length > 0 ? 'PAC' : PROXY_TYPE_LABEL[proxy.type];
}

function render(snapshot: PopupSnapshot | null, error: string | null): void {
  if (!root) return;
  const entering = !root.classList.contains('app--entered');
  root.replaceChildren();

  if (!snapshot) {
    root.removeAttribute('data-mode');
    root.append(el('p', { class: 'empty' }, error ?? '正在读取状态…'));
    return;
  }

  const view = buildViewModel(snapshot.config, snapshot.state, snapshot.warnings);
  root.dataset.mode = view.mode;

  // 模式变了才播「切换」动画：首帧走统一的入场，普通重绘不抖
  const switched = renderedMode !== null && renderedMode !== view.mode;
  const index = APP_MODES.indexOf(view.mode);
  // 乐观滑动已经到位时，别再从旧位置重滑一遍
  const fromIndex = pendingMode === view.mode || renderedMode === null ? index : APP_MODES.indexOf(renderedMode);

  /* 头部 ---------------------------------------------------------- */
  const head = el('header', { class: 'head' });
  const brand = el('div', { class: 'brand' });
  // 图标就用出口首字母：D / S / C，一眼看出现在走哪条路
  brand.append(
    el('span', { class: 'brand-mark', title: view.modeLabel, 'aria-hidden': 'true' }, MODE_INITIAL[view.mode]),
  );
  brand.append(el('h1', { class: 'title' }, 'SimpleProxy'));
  head.append(brand);
  head.append(el('span', { class: `state state--${snapshot.state.authority}` }, view.authorityLabel));
  root.append(head);

  /* 当前模式 ------------------------------------------------------ */
  const hero = el('section', { class: `hero${switched ? ' hero--switch' : ''}` });
  hero.append(el('p', { class: 'eyebrow' }, '当前模式'));
  const modeLine = el('p', { class: 'hero-mode' });
  modeLine.append(el('span', { class: 'hero-mode-text' }, view.modeLabel));
  modeLine.append(el('span', { class: 'hero-route' }, routeTag(snapshot.config)));
  hero.append(modeLine);
  hero.append(el('p', { class: 'hero-hint' }, view.authorityDetail));
  root.append(hero);

  /* 三态开关 ------------------------------------------------------ */
  const segmented = el('div', {
    class: `segmented${view.disabled ? ' segmented--locked' : ''}`,
    role: 'group',
    'aria-label': '代理模式',
  });
  segmented.style.setProperty('--index', String(fromIndex));
  if (fromIndex !== index) {
    // 先以旧位置绘制一帧，再滑到新位置，这样外部改动也有过渡而不是瞬移
    requestAnimationFrame(() => {
      segmented.style.setProperty('--index', String(index));
    });
  }

  const selectMode = (mode: AppMode): void => {
    if (mode === view.mode) return;
    pendingMode = mode;
    // 乐观更新：滑块和配色立刻响应，不必等后台写代理配置
    segmented.style.setProperty('--index', String(APP_MODES.indexOf(mode)));
    root.dataset.mode = mode;
    void act({ type: 'setMode', mode });
  };

  for (const mode of APP_MODES) {
    const on = view.mode === mode;
    const button = el(
      'button',
      {
        type: 'button',
        class: 'seg',
        'aria-pressed': on ? 'true' : 'false',
      },
      MODE_LABEL[mode],
    );
    button.disabled = view.disabled || on;
    button.addEventListener('click', () => {
      selectMode(mode);
    });
    segmented.append(button);
  }
  root.append(segmented);

  /* 冲突时先给「接管」，其余配置在下面都能改 ----------------------- */
  if (view.requiresTakeOver && !view.disabled) {
    const button = el('button', { class: 'primary', type: 'button' }, '接管代理配置');
    button.addEventListener('click', () => {
      void act({ type: 'takeOver' });
    });
    root.append(button);
  }

  /* 代理配置：类型 + 地址 + 账号密码 ------------------------------- */
  const proxyField = el('section', { class: 'field' });
  proxyField.append(el('label', { class: 'label', for: 'proxy-address' }, '自定义代理'));

  const proxyGrid = el('div', { class: 'proxy-grid' });
  const typeSelect = el('select', { class: 'input select', id: 'proxy-type', 'aria-label': '代理类型' });
  for (const [value, text] of Object.entries(PROXY_TYPE_LABEL)) {
    typeSelect.append(el('option', { value }, text));
  }
  typeSelect.value = view.proxyType;

  const proxyInput = el('input', {
    class: 'input',
    id: 'proxy-address',
    type: 'text',
    value: view.proxyAddress,
    placeholder: PROXY_PLACEHOLDER,
    spellcheck: 'false',
    autocomplete: 'off',
  });
  proxyGrid.append(typeSelect, proxyInput);
  proxyField.append(proxyGrid);

  const authGrid = el('div', { class: 'auth-grid' });
  const userInput = el('input', {
    class: 'input',
    type: 'text',
    value: view.proxyUsername,
    placeholder: '用户名',
    'aria-label': '代理用户名',
    spellcheck: 'false',
    autocomplete: 'off',
  });
  const passInput = el('input', {
    class: 'input',
    type: 'password',
    value: view.proxyPassword,
    placeholder: '密码',
    'aria-label': '代理密码',
    autocomplete: 'new-password',
  });
  authGrid.append(userInput, passInput);
  proxyField.append(authGrid);

  // 四个字段整体提交：改任意一个都带着其余三个，避免局部更新产生中间态
  const submitProxy = (): void => {
    const next = {
      proxyType: typeSelect.value,
      address: proxyInput.value.trim(),
      username: userInput.value.trim(),
      password: passInput.value,
    };
    if (
      next.proxyType === view.proxyType &&
      next.address === view.proxyAddress &&
      next.username === view.proxyUsername &&
      next.password === view.proxyPassword
    ) {
      return;
    }
    void act({ type: 'setProxy', ...next });
  };
  for (const node of [typeSelect, proxyInput, userInput, passInput]) {
    node.addEventListener('change', submitProxy);
  }

  proxyField.append(el('p', { class: 'hint' }, '地址留空表示不使用自定义代理；账号密码仅保存在本机'));
  root.append(proxyField);

  /* 延迟测试 ------------------------------------------------------ */
  const latencySection = el('section', { class: 'latency' });
  latencySection.append(el('p', { class: 'label' }, '网络延迟'));
  const latencyValue = el('span', { class: 'latency-value', 'aria-live': 'polite' });
  const latencyButton = el('button', { class: 'ghost latency-btn', type: 'button' });

  const paintLatency = (): void => {
    latencyValue.className = 'latency-value';
    latencyValue.removeAttribute('title');
    if (latency.status === 'done') {
      latencyValue.textContent = `${String(latency.ms)} ms`;
      latencyValue.classList.add(`latency-value--${gradeLatency(latency.ms)}`);
      latencyValue.title = `测试站点：${latency.endpoint} · ${latency.url}`;
    } else if (latency.status === 'running') {
      latencyValue.textContent = '测试中…';
      latencyValue.classList.add('latency-value--running');
    } else if (latency.status === 'error') {
      latencyValue.textContent = latency.message;
      latencyValue.classList.add('latency-value--error');
    } else {
      latencyValue.textContent = '未测试';
      latencyValue.title =
        currentPageUrl === null ? '当前页面不可测，将访问公网轻量站点' : '经当前出口访问当前页面，测一次往返耗时';
    }
    latencyButton.textContent = latency.status === 'running' ? '测试中…' : latency.status === 'idle' ? '测试' : '重测';
    latencyButton.disabled = latency.status === 'running';
  };

  latencyButton.addEventListener('click', () => {
    if (latency.status === 'running') return;
    latencyAbort?.abort();
    const controller = new AbortController();
    latencyAbort = controller;
    latency = { status: 'running' };
    paintLatency();

    // 优先测当前页面；chrome:// 等页面测不了，才退回公网轻量站点
    const page = currentPageUrl === null ? null : pageEndpoint(currentPageUrl);
    void measureLatency({
      signal: controller.signal,
      endpoints: page === null ? LATENCY_ENDPOINTS : [page],
    }).then((result) => {
      if (controller.signal.aborted) return;
      latencyAbort = null;
      latency = result.ok
        ? { status: 'done', ms: result.ms, endpoint: result.endpoint, url: result.url }
        : { status: 'error', message: page === null ? result.message : '当前页面无法访问，请检查网络或代理' };
      repaintLatency?.();
    });
  });

  repaintLatency = paintLatency;
  paintLatency();
  latencySection.append(latencyValue, latencyButton);
  root.append(latencySection);

  /* 排除链接 ------------------------------------------------------ */
  const excludes = el('section', { class: 'excludes' });
  const sectionHead = el('div', { class: 'section-head' });
  sectionHead.append(el('p', { class: 'label' }, '排除链接'));
  if (view.excludes.length > 0) {
    sectionHead.append(el('span', { class: 'count' }, String(view.excludes.length)));
  }
  excludes.append(sectionHead);

  if (view.excludes.length === 0) {
    const empty = el('div', { class: 'empty-box' });
    empty.append(el('strong', {}, '还没有排除链接'));
    empty.append(el('span', {}, '排除的站点始终直连，其余走代理'));
    excludes.append(empty);
  } else {
    const rows = el('ul', { class: 'rows' });
    for (const row of view.excludes) {
      const item = el('li', { class: 'row' });
      item.append(el('span', { class: 'row-name', title: row.pattern }, row.pattern));
      item.append(el('span', { class: 'row-tag' }, row.detail));
      const remove = el(
        'button',
        { class: 'row-del', type: 'button', 'aria-label': `移除 ${row.pattern}`, title: '移除' },
        '×',
      );
      remove.addEventListener('click', () => {
        void act({ type: 'removeExclude', pattern: row.pattern });
      });
      item.append(remove);
      rows.append(item);
    }
    excludes.append(rows);
  }

  const addRow = el('div', { class: 'add' });
  const addInput = el('input', {
    class: 'input',
    type: 'text',
    placeholder: 'example.com 或 https://example.com',
    'aria-label': '新增排除链接',
    spellcheck: 'false',
    autocomplete: 'off',
  });
  const addButton = el('button', { class: 'primary', type: 'button' }, '添加');
  const submit = (): void => {
    const value = addInput.value.trim();
    if (value === '') return;
    void act({ type: 'addExclude', pattern: value });
  };
  addButton.addEventListener('click', submit);
  addInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') submit();
  });
  addRow.append(addInput, addButton);
  excludes.append(addRow);

  const here = el('button', { class: 'ghost', type: 'button' });
  if (currentHost === null) {
    here.disabled = true;
    here.append(el('span', {}, '当前页面无法加入排除'));
  } else {
    here.append(el('span', {}, '把'));
    here.append(el('span', { class: 'ghost-host', title: currentHost }, currentHost));
    here.append(el('span', {}, '加入排除'));
    here.addEventListener('click', () => {
      void act({ type: 'addExclude', pattern: currentHost ?? '' });
    });
  }
  excludes.append(here);
  root.append(excludes);

  /* 提示 ---------------------------------------------------------- */
  const alerts = [...view.alerts];
  if (error !== null) alerts.push(error);
  if (alerts.length > 0) {
    const list = el('ul', { class: 'alerts' });
    for (const alert of alerts) list.append(el('li', { class: 'alert' }, alert));
    root.append(list);
  }

  // 首帧之后再更新就不重播入场动画
  if (entering) root.classList.add('app--entered');
  renderedMode = view.mode;
  pendingMode = null;
}

/** 当前标签页的域名与链接；chrome:// 等页面拿不到，返回 null 由界面禁用入口 */
async function readCurrentPage(): Promise<{ host: string; url: string } | null> {
  try {
    const tabs = await (chrome.tabs as unknown as TabsLike).query({ active: true, currentWindow: true });
    const url = tabs[0]?.url;
    if (url === undefined) return null;
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.hostname === '' ? null : { host: parsed.hostname, url };
  } catch {
    return null;
  }
}

async function act(request: PopupRequest): Promise<void> {
  const response = await send(request);
  if (!response) {
    render(current, '扩展未响应，请重新打开弹窗');
    return;
  }
  if (!response.ok) {
    render(current, response.message);
    return;
  }
  const previous = current;
  current = response.snapshot;
  // 出口换了，旧的延迟结果不再代表当前线路，清掉避免误读
  if (previous !== null && !sameRoute(previous.config, current.config)) {
    latencyAbort?.abort();
    latencyAbort = null;
    latency = { status: 'idle' };
  }
  render(current, null);
}

/** 只比较决定流量走向的字段：账号密码不影响延迟 */
function sameRoute(a: AppConfig, b: AppConfig): boolean {
  if (a.mode !== b.mode) return false;
  if (a.proxy === null || b.proxy === null) return a.proxy === b.proxy;
  return a.proxy.type === b.proxy.type && a.proxy.host === b.proxy.host && a.proxy.port === b.proxy.port;
}

async function init(): Promise<void> {
  const [response, page] = await Promise.all([send({ type: 'apply' }), readCurrentPage()]);
  currentHost = page?.host ?? null;
  currentPageUrl = page?.url ?? null;

  if (!response) {
    render(null, '扩展未响应，请重新打开弹窗');
    return;
  }
  if (!response.ok) {
    render(null, response.message);
    return;
  }
  current = response.snapshot;
  render(current, null);
}

// 弹窗关闭时中止在途测试，别让请求悬挂
window.addEventListener('pagehide', () => {
  latencyAbort?.abort();
});

void init();
