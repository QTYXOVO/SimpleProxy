# SimpleProxy

> 只做一件事：决定浏览器的流量从哪里出去。

一个 MV3 浏览器扩展（Chrome / Edge 116+），在**直连**、**系统代理**、**自定义代理**之间一键切换，支持按站点排除。扩展只把意图写进浏览器的代理配置，不代理、不转发、不读取任何流量，也不引入本地进程。

当前版本：`0.4.0`

## 功能

- **三种出口**：直连 / 系统代理 / 自定义代理（HTTP、HTTPS、SOCKS4、SOCKS5）
- **排除清单**：整站域名（`github.com`）、host 通配（`*.google.com`）、URL 前缀三种写法，命中的站点始终直连。排除与代理同时存在时自动升级为本地生成的 PAC 分流
- **代理认证**：填一次账号密码，浏览器遇到 407 代理认证挑战时由扩展应答，不再反复弹框
- **出口权威可见**：弹窗顶部说明当前代理配置由谁控制。被其他扩展或企业策略接管时**不静默覆盖**，必须点「接管」才写入
- **当前站点一键排除**：直接取当前标签页的域名加入清单
- **网络延迟测试**：从扩展页走当前生效的出口探测一次往返耗时
- **配置迁移**：`schemaVersion` 显式迁移，老版本配置升级后无需重新选择模式

## 快速开始

环境要求：Node.js、Chrome 或 Edge 116 及以上。

```bash
npm install
npm run build      # 产物输出到 dist/
```

然后在 `chrome://extensions`（Edge 为 `edge://extensions`）打开开发者模式，选择「加载已解压的扩展程序」，指向 `dist/` 目录。

其他命令：

```bash
npm run dev        # watch 模式，改 HTML/CSS 需重启
npm run package    # 打包 dist/ 为 artifacts/SimpleProxy-<版本>.zip
npm test           # node --test 跑单元测试
npm run typecheck  # tsc --noEmit
```

发布由 GitHub Actions 自动完成：给 `main` 打一个与 `manifest.json` 版本一致的标签（如 `v0.4.0`）并推送，会依次执行类型检查、单元测试、构建、打包，然后创建 Release 并上传 zip。

```bash
git tag v0.4.0 && git push origin v0.4.0
```

## 目录结构

```text
src/
  background.ts            Service Worker 入口
  background/handlers.ts   消息与认证挑战处理
  config.ts                配置模型、校验与旧格式迁移
  pac.ts                   配置 → chrome.proxy 设置（含 PAC 生成）
  auth.ts                  407 认证凭据匹配
  latency.ts               出口延迟探测
  controller/              代理配置写入、回读校验、权威判定
  runtime/                 统一应用链路、角标、消息协议、适配器
  popup/                   弹窗界面与视图模型
scripts/build.mjs          esbuild 构建脚本
test/                      单元测试（含 chrome API 假实现）
store/                     商店上架物料、截图与隐私政策
dist/                      构建产物（不纳入版本库）
```

## 设计原则

这些约束在改动代码时需要保持：

- **写入只有一条链路**：所有 `chrome.proxy` 写入都经过 `runtime/apply-mode.ts`，popup 不直接调用浏览器代理 API
- **写完必须回读**：写入后读回 `chrome.proxy.settings.get()` 校验 `levelOfControl`，避免「写成功但实际被其他扩展接管」
- **坏配置不落盘**：校验失败时不写入，保留 last-known-good；读配置失败时退回「直连」这一唯一天然安全的兜底
- **Service Worker 可能随时被回收**：popup 打开时补一次幂等的配置应用以实现自愈
- **PAC 脚本只含 ASCII**：非 ASCII 内容先转码为 Punycode 或百分号编码，否则 Chrome 会拒绝执行

## 权限说明

| 权限 | 用途 |
| --- | --- |
| `proxy` | 读写浏览器代理配置，扩展的核心功能 |
| `storage` | 本地保存模式、代理地址、凭据与排除清单，不同步、不外传 |
| `activeTab` | 取当前标签页域名，用于「加入排除」，仅在内存中使用 |
| `webRequest` + `webRequestAuthProvider` | 接收并应答 HTTP 407 代理认证挑战，不读取或修改请求内容 |
| `<all_urls>` | 407 挑战可能发生在任意站点，需要访问该 URL 才能观测到；不读取页面内容、DOM 或历史记录 |

## 隐私

扩展不收集、不上传任何数据，没有统计与账号体系。代理凭据仅保存在本机 `chrome.storage.local`，只用于本机代理认证。完整说明见 [隐私政策](store/privacy-policy.md)。

## 相关文档

- [SimpleProxy 浏览器代理扩展设计文档](SimpleProxy%20浏览器代理扩展设计文档.md) —— 定位、架构、数据模型、验收标准
- [本地代理与浏览器插件横向对比研究报告](本地代理与浏览器插件横向对比研究报告.md) —— 路线选择的依据
- [Microsoft Edge 上架物料](store/上架物料.md) —— 商店文案、权限理由、审核说明

## 明确不做

- 不改写请求头、Cookie 或 TLS 指纹（MV3 无 blocking `webRequest`）
- 不代理、不解密、不抓包任何流量
- 不支持 SOCKS5 用户名密码认证（Chrome 本身不支持）
- 不管理本地代理客户端，不读取其配置
- 不静默接管已有的代理配置
