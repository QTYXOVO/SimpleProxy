# SimpleProxy 浏览器代理扩展 · 设计文档

> 版本：v0.1（构思稿）
> 日期：2026-12-21
> 依据：[本地代理与浏览器插件横向对比研究报告](./本地代理与浏览器插件横向对比研究报告.md) 第 9、10 章
> 状态：待评审（P0 未开工）

---

## 1. 范围

本文档定义 SimpleProxy 的**产品定位、架构路线、数据模型、PAC 编译策略、权限边界、验收标准与里程碑**。不包含 UI 视觉稿与具体代码实现。

一句话定位：**一个说清楚“流量到底走哪”的浏览器内代理控制器**——扩展只负责把意图编译成 PAC 并写进浏览器代理配置，不代理任何流量，不引入任何本地进程。

---

## 2. 背景与路线结论

研究报告第 10 章已对“浏览器代理工具”做过架构对照（SwitchyOmega / ZeroOmega 路线 vs Rayburst / Motrix 路线），结论可直接迁移：

1. **`chrome.proxy` 在 MV3 中没有被削弱**，被削弱的是常驻后台与 blocking `webRequest`。纯扩展切代理这条路依然成立。
2. **切换类需求不值得引入本地进程**：一旦引入，就要背上回环端口、secret、Origin 白名单、宿主清单、扩展 ID 白名单与版本协商（研究报告第 2、9 章的全部成本）。
3. **真正的痛点不是“能不能切”，而是“切完到底谁生效”**。研究报告 10.6 指出“分流只能有一个权威”，而现有产品恰恰在这一点上最模糊。

因此本项目的护城河不在功能数量，而在**可解释性**。

### 2.1 目标用户

| 用户 | 场景 | 关键诉求 |
| --- | --- | --- |
| 开发者 | 需要在“直连 / 抓包代理 / 测试环境代理”之间高频切换 | 切换快、状态准、不误判 |
| 自建 Clash/mihomo 用户 | 客户端已有规则，浏览器只想指定出口 | 只做端口切换，不与客户端抢规则 |
| 多环境办公用户 | 内网域名走公司代理，其余直连 | 规则可读可维护、可导入导出 |

### 2.2 明确不做

- 不改写请求头、Cookie、TLS 指纹（MV3 无 blocking `webRequest`）。
- 不代理、不解密、不抓包任何流量。
- 不支持 SOCKS5 用户名密码认证（Chrome 本身不支持，无法绕过）。
- 不管理本地客户端（不读 Clash `external-controller`，不替用户改客户端配置）。
- 不静默接管已有代理配置。

---

## 3. 差异化设计

### 3.1 出口权威可视化

popup 顶部固定一张「出口卡」，同时展示：

- 期望出口：当前 `activeProfile`。
- 实际出口：`chrome.proxy.settings.get()` 的返回值（注意这是**有效配置**，可能来自其他扩展或企业策略）。
- 权威判定：`levelOfControl` 四个取值对应文案：

| `levelOfControl` | 界面表现 | 行为 |
| --- | --- | --- |
| `controlled_by_this_extension` | 正常态，「SimpleProxy 正在生效」 | 可编辑、可切换 |
| `controllable_by_this_extension` | 正常态 | 切换时写入 |
| `controlled_by_other_extensions` | 警告态，「被其他扩展接管」 | 只读，提供「接管」按钮写入本扩展配置 |
| `not_controllable` | 警告态，「被企业策略锁定」 | 只读，隐藏切换入口 |

冲突时不猜测、不重试、不覆盖，只呈现事实——这是本项目与“又一个开关”的核心分野。

### 3.2 可测试的分流

离线「规则测试器」：输入一个 URL，输出这一条链路的完整判定：

```text
输入 URL    https://api.example.com/v1/items
命中规则    #12 hostGlob "*.example.com"  → profile "office"
bypass 命中 未命中
PAC 返回    PROXY 127.0.0.1:7890
最终结果    api.example.com → office(127.0.0.1:7890)
```

测试器直接执行**编译后的 PAC 函数**（在扩展页的沙箱里跑同一份脚本），保证“看到的”与“浏览器执行的”完全一致，而不是另写一套匹配逻辑。

### 3.3 配置即代码

- 规则集以 YAML 存储与导入导出，可进 Git、可 review、可 diff。
- `schemaVersion` 显式迁移，旧备份可导入（ZeroOmega 靠 version 2 接住 MV2 老用户，这一点值得抄）。
- 备份默认**剔除全部凭据**（反例：研究报告 2.6 记录的 Rayburst 备份含 secret）。

### 3.4 临时规则

针对“当前站点，一次性例外”：

- 在当前站点右键 → 「此站直连 10 分钟」/「此站走 <profile> 10 分钟」。
- 实现为内存态 + 独立的小规则集，重编译 PAC 时插到最前面；到期或浏览器重启即失效，不污染规则库。
- popup 显示倒计时，可一键撤销。

---

## 4. 架构

### 4.1 组成（MV3，纯扩展）

```text
┌─────────────────── 扩展（MV3）────────────────────┐
│  popup          options         side panel        │
│  出口卡/切换     规则编辑/测试器/诊断               │
│        └──────────────┬──────────────┘            │
│                 Service Worker                     │
│    状态机 · PAC 编译器 · alarms 订阅刷新            │
│        └──────────────┬──────────────┘            │
│         IndexedDB（规则、编译缓存）                 │
│         storage.local（当前 profile、临时规则）     │
└───────────────────────┬────────────────────────────┘
                        │ chrome.proxy.settings.set
                ┌───────▼────────┐
                │  chrome.proxy  │  → 浏览器网络栈（逐请求执行 PAC）
                └───────┬────────┘
                        ▼
              本地代理客户端（用户自备，如 127.0.0.1:7890）
```

关键约束：

- 扩展**不发起任何 HTTP 请求**，不直连本地客户端端口，因此不受 Local Network Access 演进影响。
- 全部配置写入与 PAC 编译在 Service Worker / 扩展页完成，content script 不参与（研究报告 9.6）。
- 出口仍由浏览器网络栈转发，扩展不接触流量。

### 4.2 模块划分

| 模块 | 职责 | 依赖 |
| --- | --- | --- |
| `profile-store` | 配置读写、`schemaVersion` 迁移、校验 | IndexedDB / `storage.local` |
| `rule-parser` | gfwlist / AutoProxy / YAML → `Rule[]` | 无 |
| `pac-compiler` | `Config` → IR → PAC 源码，含去重与分桶 | 无（纯函数，可单测） |
| `proxy-controller` | 写 `chrome.proxy`、读 `levelOfControl`、`onProxyError` | `chrome.proxy` |
| `runtime-state` | 当前 profile、临时规则、last-known-good 指针 | `storage` |
| `diagnostics` | 规则测试、冲突检测、可导出脱敏报告 | 上述全部 |
| `ui` | popup / options / side panel | 上述全部 |

`pac-compiler` 必须是**无副作用的纯函数**，输入 `Config`、输出字符串，便于快照测试与规则测试器复用。

### 4.3 启动与切换时序

```text
扩展启动 / 配置变更
  → 校验 Config（失败则保留旧配置并报错）
  → 生成 IR，计算 hash
  → 命中编译缓存？是 → 复用；否 → 编译并缓存
  → chrome.proxy.settings.set({ mode:'pac_script', pacScript:{ data } })
  → 读回 settings.get() 校验 levelOfControl
  → 更新 badge（当前 profile 缩写）
  → 失败：回滚到 last-known-good 并给出可复制的诊断
```

---

## 5. 权限与清单

```json
{
  "manifest_version": 3,
  "minimum_chrome_version": "116",
  "permissions": [
    "proxy",
    "storage",
    "alarms",
    "tabs",
    "contextMenus",
    "webRequestAuthProvider"
  ],
  "host_permissions": [],
  "optional_host_permissions": ["<all_urls>"],
  "action": { "default_popup": "popup.html" },
  "options_ui": { "page": "options.html", "open_in_tab": true }
}
```

| 权限 | 必要性 | 说明 |
| --- | --- | --- |
| `proxy` | 必需 | 写代理配置，无替代 |
| `storage` | 必需 | 当前 profile、临时规则、设置 |
| `alarms` | 必需 | MV3 无常驻后台，订阅刷新只能用 `alarms` |
| `tabs` | 可选 | 仅用于读当前标签 URL 显示“当前站点”，不读页面内容 |
| `contextMenus` | 可选 | 右键临时规则入口 |
| `webRequestAuthProvider` | 可选 | 仅处理 407 代理认证，MV3 唯一可用拦截点 |
| `optional_host_permissions` | 按需 | 认证所需主机权限**按站点**申请，不常驻 |

设计原则：**不申请常驻 `<all_urls>`**（ZeroOmega 声明了它，但本项目的规则匹配发生在浏览器 PAC 层，不需要 host 权限）。

---

## 6. 数据模型

### 6.1 类型定义

```ts
type Config = {
  schemaVersion: 3;
  profiles: Record<string, Profile>;
  activeProfile: string;
  settings: Settings;
};

type Settings = {
  badge: boolean;                 // 图标显示当前 profile 缩写
  badgeShowHit: boolean;          // 图标显示本次请求命中结果（可选）
  quickSwitch: string[];          // 快捷切换集合
  startupProfile?: string;        // 启动时使用
  revertOnDisable: boolean;       // 停用扩展时还原代理
};

type Profile =
  | { type: 'direct' }
  | { type: 'fixed'; proxy: Endpoint; bypass: string[] }
  | { type: 'switch'; rules: Rule[]; defaultProfile: string }
  | { type: 'pac'; source: { kind: 'url' | 'inline'; value: string } }
  | { type: 'system' };

type Endpoint =
  | { scheme: 'http' | 'https'; host: string; port: number }
  | { scheme: 'socks4' | 'socks5'; host: string; port: number }
  | { scheme: 'quic'; host: string; port: number };

type Rule = {
  id: string;             // 稳定 ID，便于排序与 diff
  condition: Condition;
  target: string;         // 目标 profile 名
  note?: string;
  enabled: boolean;
};

type Condition =
  | { kind: 'hostGlob'; pattern: string }      // *.example.com / .example.com / example.com
  | { kind: 'urlGlob'; pattern: string }
  | { kind: 'urlRegex'; pattern: string }
  | { kind: 'hostRegex'; pattern: string }
  | { kind: 'cidr'; value: string }            // 192.168.0.0/16
  | { kind: 'keyword'; value: string };
```

### 6.2 规则集示例（YAML）

```yaml
schemaVersion: 3
activeProfile: office
profiles:
  direct:
    type: direct
  office:
    type: fixed
    proxy: { scheme: http, host: 127.0.0.1, port: 7890 }
    bypass: [127.0.0.1, localhost, "::1", "192.168.0.0/16"]
  auto:
    type: switch
    defaultProfile: direct
    rules:
      - { id: r-gh, condition: { kind: hostGlob, pattern: "*.github.com" }, target: office, enabled: true }
      - { id: r-lan, condition: { kind: cidr, value: "10.0.0.0/8" }, target: direct, enabled: true }
      - { id: r-api, condition: { kind: urlRegex, pattern: "^https://api\\.example\\.com/" }, target: office, enabled: true }
```

### 6.3 约束

- profile 名不可为 `null`/`undefined`/空串，`target` 必须指向存在的 profile（导入时做引用完整性校验）。
- `activeProfile` 必须是 `switch` 或可终结的 profile；**`switch` 不可自引用形成环**（导入时检测环）。
- 端口范围 1024–65535（与研究报告 8.4 一致）。

---

## 7. PAC 编译策略

### 7.1 为什么必须“编译”而不是“逐请求判断”

PAC 由浏览器网络栈在**每次请求**时执行，处于关键路径上。因此：

- 规则求值必须在 PAC 内部完成，扩展不参与任何一次请求。
- 匹配逻辑要按数据结构分桶，而不是一条条线性 `if`。

### 7.2 IR 与分桶

```ts
type PacIR = {
  suffixTable: Record<string, string>;  // "example.com" -> "office"
  hostGlobs: Array<{ regex: string; target: string }>;
  urlRules: Array<{ regex: string; target: string }>;
  cidrs: Array<{ base: number; mask: number; target: string }>;
  keywords: Array<{ text: string; target: string }>;
  defaultTarget: string;
  bypass: string[];
  endpoints: Record<string, string>;    // profile -> "PROXY 127.0.0.1:7890"
};
```

编译规则：

1. `hostGlob` 中可判定为“后缀匹配”的模式（`*.a.com`、`.a.com`、`a.com`）进入 `suffixTable`，其余转正则进入 `hostGlobs`。
2. 域名后缀查表按标签逐级回退（`a.b.example.com` → `b.example.com` → `example.com`），O(标签数)，不做正则。
3. `urlRegex` / `hostRegex` 单独成表，**设数量上限（默认 200）**，超限时界面告警并建议改用后缀规则。
4. CIDR 预转换为 `base/mask` 整数比较，避免在 PAC 里做字符串解析。
5. 规则按 `id` 顺序求值，桶内保持原相对顺序；临时规则插入最前。

### 7.3 编译产物

- 输出 ES5 风格 `FindProxyForURL(url, host)`，不依赖 `URL` 对象、箭头函数等 PAC 环境不保证的特性。
- `endpoints` 预展开为 PAC 可返回的字符串（`PROXY host:port`、`SOCKS5 host:port`、`DIRECT`），求值时零拼接。
- 每个 `return` 路径唯一且可枚举，便于规则测试器输出“命中哪个分支”。

### 7.4 缓存与回滚

- 缓存键：`sha256(IR)`；IndexedDB 存最近 8 份编译产物。
- 每次只做一次 `chrome.proxy.settings.set`，不在运行期增量下发。
- **last-known-good**：写入前保留上一份成功生效的 PAC；新 PAC 编译失败或写入失败时回滚，并把失败原因（含行号）呈现在诊断卡片里。
- 体积与耗时采信实测值而非猜测：以“1 万条域名后缀 / 200 条正则”为基准压测编译耗时与首包延迟，结果写进 README。

### 7.5 明确的能力边界

| 边界 | 对策 |
| --- | --- |
| PAC 只决定“哪个 URL 用哪个代理” | UI 中不提供请求头/Cookie 相关选项 |
| 拿不到“系统代理”作为目标 | `system` profile 在规则 target 中置灰并给出说明 |
| SOCKS5 用户名密码不支持 | 选择 socks5 时提示“请让本地客户端提供无认证回环端口” |
| Firefox 对 PAC 内联有 AMO 限制 | Firefox 变体不依赖内联 PAC，见 10.2 |

---

## 8. 界面设计要点

### 8.1 popup（约 360×480）

1. **出口卡**：当前 profile、实际生效配置、`levelOfControl` 状态与冲突操作。
2. **快捷切换**：`quickSwitch` 中的 profile，点击即生效，失败原地报错不弹窗。
3. **当前站点**：域名 + 命中规则 + 一键临时规则（含倒计时）。
4. **底部**：诊断入口、选项入口、版本与官方来源说明。

### 8.2 options

| 页签 | 内容 |
| --- | --- |
| Profiles | profile 列表与编辑（fixed / switch / pac / direct / system） |
| Rules | 有序规则表，支持拖拽、启用开关、按条件类型筛选、批量导入 |
| Test | 规则测试器（URL → 命中链 → PAC 返回） |
| Subscribe | 订阅源、刷新周期（`alarms` 最小 30s）、上次刷新结果 |
| Backup | 导出/导入（YAML + JSON），导出默认剔除凭据 |
| Diagnostics | 权威状态、编译产物摘要、可复制的脱敏报告 |

### 8.3 诊断报告（脱敏）

固定包含：扩展版本、`levelOfControl`、当前 profile、PAC 编译 hash 与体积、规则条数分布、最近 5 次错误码。**不包含**：任何认证凭据、完整规则全文、浏览历史。

---

## 9. 失败与降级矩阵

| 场景 | 表现 | 处理 |
| --- | --- | --- |
| 被其他扩展接管 | 出口卡警告态 | 只读，提供「接管」；不自动抢 |
| 被企业策略锁定 | 出口卡警告态 | 只读，隐藏切换 |
| PAC 编译失败 | 红色诊断卡 | 回滚 last-known-good，不写入坏配置 |
| `settings.set` 失败（无权限/被锁定） | 同上 | 展示 `runtime.lastError` 原文 |
| `proxy.onProxyError` 致命错误 | 角标告警 | 提示“代理不可用，已回退直连”，并提供一键切直连 |
| SW 被回收 | 无感 | `onStartup` / `onInstalled` 重建 PAC |
| 订阅刷新失败 | 规则页标注“上次刷新失败” | 保留上一份规则，不覆盖 |
| 导入文件版本过旧 | 阻断并提示 | 走迁移器；无法迁移则拒绝导入 |

---

## 10. 兼容性与分发

### 10.1 Chromium 系（主目标）

Chrome / Edge，`minimum_chrome_version: 116`（覆盖 `webRequestAuthProvider`）。固定扩展 ID 仅在需要“可信 ID 白名单”类能力时使用；本项目没有本地宿主，**不需要**固定 ID。

### 10.2 Firefox 变体（P2）

- `background.scripts` 而非 service worker；保留 `browser_specific_settings.gecko.id`。
- PAC 内联受 AMO 审核限制，优先评估 `proxy.onRequest` 逐请求决策路径（可完全避开内联 PAC，与规则测试器的“命中链”模型天然契合）。**该路径需先做可行性验证再定案。**
- 若 `proxy.onRequest` 不可用，退化为“导出 PAC 文件 + 用户手动指向”，并在界面明示能力降级。

### 10.3 分发

- 唯一官方来源为 Chrome Web Store / Edge Addons 条目与项目仓库 Releases。
- 扩展内“关于”页写明官方来源，并声明其他同名站点非官方（研究报告 10.8 的反面教训：原版 README 挂着已下架链接、第三方站点冒充官网）。

---

## 11. 验收标准

P0 必须全部满足：

1. 从“直连”切到“fixed 代理”，`chrome.proxy.settings.get()` 回读的 `levelOfControl` 为 `controlled_by_this_extension`，且 badge 与出口卡一致。
2. 被另一扩展接管时，界面进入只读警告态，不发生写入。
3. 故意构造语法错误的规则：编译失败 → 保留 last-known-good → 现网代理行为不变，诊断卡可见错误行号。
4. 规则测试器对同一 URL 的判定，与浏览器实际 `chrome.proxy` 行为一致（同一份 PAC）。
5. 导入合法 YAML 后规则顺序、启用状态、target 引用完全一致；导入含环的 switch 配置被拒绝。
6. 导出的备份不含任何凭据字段（用正则扫描测试断言）。
7. 1 万条域名后缀规则下，PAC 体积与编译耗时记录在案，且未出现首包明显延迟。
8. 停用扩展后，若 `revertOnDisable` 开启，代理配置恢复到接管前状态。

---

## 12. 里程碑

| 阶段 | 内容 | 出口条件 |
| --- | --- | --- |
| P0 可用闭环 | profiles、规则模型、PAC 编译器、切换、badge、出口权威、导入导出、last-known-good | 第 11 章 1–4、6、8 条通过 |
| P1 可诊断 | 规则测试器、订阅刷新、临时规则、gfwlist/AutoProxy 导入、诊断报告 | 第 11 章 5、7 条通过；规则测试器与实网一致 |
| P2 增强 | 407 认证（按站点授权）、口令派生密钥的加密同步、Firefox 变体 | 安全评审通过；Firefox 路径结论落地 |

---

## 13. 风险与未决项

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| 与 Clash 等客户端规则双重分流 | 用户无法判断谁生效 | 只告警不接管；诊断中显式标注“当前分流权威” |
| PAC 膨胀导致首包变慢 | 体验劣化 | 分桶 + 正则上限 + 压测基线 |
| 规则测试器与真实执行不一致 | 信任崩塌 | 测试器执行同一份编译产物，不写第二套匹配逻辑 |
| 407 认证在部分浏览器行为差异 | 认证失败 | 仅按站点授权，失败可降级为“不使用认证” |
| 商店对 `proxy` 权限审核 | 上架受阻 | 单一用途说明、最小权限、无远程代码 |

未决项：

1. Firefox 走 `proxy.onRequest` 还是导出 PAC（需实测）。
2. 是否支持按窗口/隐身窗口独立 profile（`scope: regular | incognito_*` 的边界需验证）。
3. 临时规则是否需要持久化（当前设计为“不持久化”，需确认用户预期）。
4. 加密同步的密钥派生方案（口令 → PBKDF2/Argon2）与后端选择。

---

## 14. 与原研究报告的对应关系

| 报告结论 | 本文档落地位置 |
| --- | --- |
| 10.8 优先纯扩展 + `chrome.proxy`，不引入本地进程 | 第 2、4 章 |
| 10.6 “分流只能有一个权威” | 3.1 出口权威可视化、第 9 章 |
| 10.4 编译式规则（profile → PAC），而非逐请求 IPC | 第 7 章 |
| 10.5 `schemaVersion` 迁移、增量同步、备份剔除凭据 | 3.3、6.1、8.2 |
| 10.3/10.8 `webRequestAuthProvider` 是 MV3 唯一认证拦截点 | 第 5 章 |
| 10.8 诊断应读 `levelOfControl` 并提示冲突 | 3.1、8.3 |
| 9.6 content script 不直连本地端口 | 4.1 |
