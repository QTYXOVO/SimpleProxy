# SimpleProxy 隐私政策 / Privacy Policy

最后更新：2026-12-22 · Last updated: 2026-12-22

## 中文

### 一句话说明

SimpleProxy 不收集、不上传、不分享任何个人数据。它只在你本机的浏览器里读写代理配置。

### 我们不收集什么

- 不收集浏览历史、访问过的网址、页面内容。
- 不收集设备标识、账号信息、位置信息。
- 没有统计埋点、没有崩溃上报、没有广告 SDK。
- 扩展不包含任何远程代码，所有逻辑都打包在安装包内。

### 我们只在本机保存什么

为记住你的选择，扩展使用浏览器提供的 `chrome.storage.local` 在本机保存以下内容：

| 内容 | 用途 |
| --- | --- |
| 当前模式（直连 / 系统代理 / 自定义） | 下次打开时恢复你的选择 |
| 代理类型、主机、端口 | 切到自定义代理时使用 |
| 代理用户名、密码（可选） | 代理要求认证时自动填写 |
| 排除链接清单 | 决定哪些站点始终直连 |

这些数据只存在于你的设备上，不会同步到云端，也不会发送给开发者或任何第三方。删除扩展或清除扩展数据即彻底删除。

### 代理账号密码如何处理

浏览器不允许把代理凭据写进代理配置，因此扩展只在你访问的请求收到代理服务器返回的 407 认证挑战时，通过 `webRequestAuthProvider` 在内存中补上你填写的凭据。凭据只发往你自己配置的代理服务器，不经过开发者服务器，也不会被记录。

### 扩展申请的权限及其用途

- `proxy`：读取并写入浏览器代理配置，这是扩展的唯一核心功能。
- `storage`：在本机保存上述设置。
- `activeTab`：点击「把当前站点加入排除」时读取当前标签页的域名。
- `webRequest` + `webRequestAuthProvider`：应答代理认证挑战。
- `<all_urls>`：代理认证挑战可能发生在任意站点，扩展需要能观察到该请求的挑战；扩展不读取网页内容。

### 第三方

不向任何第三方共享、出售或转让数据，因为扩展根本没有收集数据。

### 儿童

扩展不面向儿童，也不收集任何人的数据。

### 政策变更

如本政策变更，将更新本页面顶部的日期，并在扩展更新说明中注明。

### 联系方式

如有疑问，请联系：`<在此填写你的支持邮箱>`

## English

### Summary

SimpleProxy does not collect, upload, or share any personal data. It only reads and writes the proxy configuration inside your own browser.

### What we do not collect

- No browsing history, visited URLs, or page content.
- No device identifiers, accounts, or location data.
- No analytics, telemetry, crash reporting, or advertising SDKs.
- No remote code: all logic ships inside the installed package.

### What is stored locally on your device

To remember your choices, the extension uses `chrome.storage.local`:

| Data | Purpose |
| --- | --- |
| Current mode (direct / system / custom) | Restore your selection next time |
| Proxy type, host, port | Used when the custom proxy is active |
| Optional proxy username and password | Answered when the proxy asks for authentication |
| Bypass list | Decides which sites always go direct |

This data stays on your device. It is not synced to the cloud and is not sent to the developer or any third party. Removing the extension or clearing its data deletes it permanently.

### How proxy credentials are handled

Browsers do not allow credentials to be embedded in the proxy configuration. The extension therefore supplies the credentials you entered, in memory, only when a request receives an HTTP 407 authentication challenge from your proxy, using `webRequestAuthProvider`. The credentials are sent only to the proxy server you configured, never to the developer, and are never logged.

### Permissions and why they are needed

- `proxy`: read and apply the browser proxy configuration, which is the core purpose of the extension.
- `storage`: keep the settings listed above on your device.
- `activeTab`: read the hostname of the active tab when you press "add this site to the bypass list".
- `webRequest` + `webRequestAuthProvider`: answer proxy authentication challenges.
- `<all_urls>`: an authentication challenge can occur on any host, so the extension must be able to observe the challenge for that request. No page content is read.

### Third parties

No data is shared, sold, or transferred to third parties, because none is collected.

### Children

The extension is not directed to children and collects no data from anyone.

### Changes

If this policy changes, the date at the top of this page will be updated and the change will be noted in the extension release notes.

### Contact

Questions? Contact: `<your support email here>`
