<a name="top"></a>

<div align="center">

<img src="docs/assets/banner.svg" alt="dsh-marvis-beacon" width="100%" />

<br />

<img src="icon.svg" width="72" height="72" alt="Marvis" />

# dsh-marvis-beacon

**让 Marvis 请求穿过风控**

腾讯 Marvis 的独立接入 · Beacon uskey 版 · 给 DeepSeek Harness 用

<sub>带侧边栏面板：多账号管理 · QQ / 微信扫码登录 · 续期 · 串行切换 · 风控探针</sub>

<br />

[![Version](https://img.shields.io/badge/version-1.0.0-2ee6b0?style=flat-square)](package.json)
[![Platform](https://img.shields.io/badge/platform-DeepSeek%20Harness-2ee6b0?style=flat-square)](#install)
[![Node](https://img.shields.io/badge/node-%E2%89%A524.0.0-2ee6b0?style=flat-square)](https://nodejs.org)
[![License](https://img.shields.io/badge/license-MIT-ffb547?style=flat-square)](#license)

<br />

[**❓ 问题**](#question) · [**🏗 架构**](#architecture) · [**⚙️ 安装**](#install) · [**🛡 风控策略**](#throttling) · [**⚠️ 限制**](#limits)

</div>

---

<a name="question"></a>

## ❓ 它解决什么问题

Marvis 的对话端点（`/v1/chat/completions`）会拒绝 `Ual-Access-MarvisExt` 头里**没有有效 uskey** 的请求：

```
HTTP 403
{
  "code": "4100404",
  "message": "请求被风控拦截"
}
```

### uskey 不是随机串

它是腾讯 Beacon SDK 用**客户端身份 + 设备参数**签发的票据。很多第三方接入用随机字节伪造，于是每个请求都被拦 —— 而错误码看着像「风控」，实际是「票据无效」。

<table>
<tr>
<td width="50%" valign="top">

#### ❌ 伪造 uskey

```diff
- 随机字节 / 固定串
- 每请求必被拦
- 错误码误导排查方向
- 看起来像「被风控」
```

</td>
<td width="50%" valign="top">

#### ✅ 真票据

```diff
+ 腾讯 Beacon SDK 签发
+ 请求正常通过
+ 身份 + 设备参数
+ beacon_napi.node
```

</td>
</tr>
</table>

本插件用腾讯自己的 Beacon SDK（`beacon_napi.node`）签真票据，因此请求能正常通过。

---

<a name="architecture"></a>

## 🏗 架构

```mermaid
flowchart TB
    A["DSH / pi-ai<br/>OpenAI 兼容请求"]
    B["本机 shim<br/>127.0.0.1 · 随机端口<br/>补真 uskey + qimei36"]
    C["Marvis 云端<br/>/v1/chat/completions"]

    A --> B --> C

    style B fill:#0d2420,stroke:#2ee6b0,stroke-width:2px,color:#e9fff8
    style C fill:#2a2010,stroke:#ffb547,stroke-width:2px,color:#fff4e0
    style A fill:#11161f,stroke:#2a3245,color:#e9edf5
```

> shim 用 OpenAI 线格式说话，所以 SSE 解析交给 pi-ai 的 `openai-completions`。
> 本插件**不自己实现流协议** —— 那是随宿主版本最容易漂移的一层。

### 模块职责

| 模块 | 职责 |
|:---|:---|
| `index.js` | 插件入口：启 shim、注册 provider、挂 HTTP 接口、起探针定时器 |
| `lib/beacon.js` | Beacon SDK 封装：签发 uskey、组装请求头 |
| `lib/shim.js` | 本地 OpenAI 兼容端点 + 节流 + 风控熔断 + 串行选号 |
| `lib/adapter.js` | DSH 适配器（pi-ai 事件 → StreamChunk） |
| `lib/accounts.js` | 账号存取（读凭据库、新增、续期、删除） |
| `lib/login.js` | QQ / 微信扫码登录（CDP 截停回调） |
| `lib/refresh.js` | access_token 续期 |
| `lib/probe.js` | 风控探针（定时单次探测） |
| `lib/settings.js` | 持久化设置（当前账号、节流、用尽记录） |
| `lib/api.js` | 面板用的 HTTP 接口 |
| `client.js` | 侧边栏面板（React） |

---

<a name="install"></a>

## ⚙️ 安装

把本目录作为 bundle 装进 DSH profile：

```
Plugins → Add plugin → 选择本目录
```

或通过 `plugin_manager` 的 `install_bundle` 指定包目录。

### 前置条件

<table>
<tr>
<td width="33%" valign="top">

#### 1️⃣ Beacon 组件

`~/.dsh/marvis-native/` 必须存在：

- `beacon_napi.node`
- `beacon_sdk.dll`
- `beacon_wrapper.dll`
- `client_extension_v2.dll`
- `qimei.dll`

<sub>来自腾讯 Marvis 客户端安装目录。可用 `MARVIS_BEACON_ADDON` 指向别处。</sub>

</td>
<td width="33%" valign="top">

#### 2️⃣ 账号

凭据库里要有 `MARVIS_ACCOUNT_*`。

首次使用请在**面板里扫码登录**。

<sub>QQ / 微信均可。</sub>

</td>
<td width="33%" valign="top">

#### 3️⃣ 浏览器

扫码登录需要 **Chrome 或 Edge**（Chromium 内核）。

找不到时可用 `MARVIS_LOGIN_CHROME` 指向浏览器 exe。

</td>
</tr>
</table>

---

<a name="storage"></a>

## 🔐 账号存储

凭据落在 `~/.dsh/.credentials.yaml` 的 `refs.MARVIS_ACCOUNT_<ID>`，与 **Jet Hub 完全同构**：

- 那边登录过的账号 → 这边能直接复用
- 这边登录的账号 → 那边也看得到（若 Jet Hub 的 marvis 渠道重新启用）

> [!CAUTION]
> **本仓库不含任何凭据。**

---

<a name="throttling"></a>

## 🛡 节流与风控策略

> 这三条来自真实事故的结论：**同一分钟内 8 个账号轮换 ⇒ 8 个全部被拦**。

<table>
<tr>
<td width="33%" valign="top">

### ① 串行使用

**固定一个账号，用完再换**

风控按**机器**判定，换号换不来干净账号，只会把请求密度放大。

只有真正的「这个号不能用了」（额度耗尽 / 凭据失效）才换。

</td>
<td width="33%" valign="top">

### ② 留间隔

**默认最小间隔 4 秒**
**每分钟最多 6 次**

面板可调。

</td>
<td width="33%" valign="top">

### ③ 立即停手

**命中风控立刻退避**

期间新请求本地直接拒绝：

```
HTTP 429
Retry-After: <秒>
```

不再打上游。

</td>
</tr>
</table>

### 退避链

<div align="center">

| 触发 | 第 1 次退避 | 第 2 次退避 | 第 3 次退避 | 上限 |
|:---:|:---:|:---:|:---:|:---:|
| `4100404` | 30s | 60s | 120s | **300s** |

</div>

**风控探针**默认每 20 分钟发**一次**最小请求（`max_tokens: 8`）判断是否解除，命中后退避 30m → 60m → 120m。

---

<a name="limits"></a>

## ⚠️ 已知限制

| 限制 | 说明 |
|:---|:---|
| **依赖 Beacon SDK 内部行为** | `BEACON_APP_KEY`、`busInfo` 字段顺序、`osVersion` 格式。腾讯侧一改就会失效 —— 这是逆向接入的固有成本。 |
| **面板接口走会话认证** | HTTP 接口走 DSH 的会话认证，只能在已登录的 DSH 页面里使用。 |
| **图片输入未接入** | 会降级为占位文本。 |

---

## 📁 仓库结构

```
dsh-marvis-beacon/
├─ index.js              插件入口
├─ client.js             侧边栏面板（React）
├─ cordis.patch.yml      加载器补丁
├─ icon.svg              图标
├─ locale/
│  ├─ zh.json
│  └─ en.json
├─ lib/                  后端模块（11 个）
└─ docs/assets/banner.svg
```

---

<a name="license"></a>

## 📄 许可

[MIT](LICENSE)

<br />

<div align="center">

**[⬆ 回到顶部](#top)**

<sub>用真票据，走正门 · dsh-marvis-beacon</sub>

</div>
