# dsh-marvis-beacon

腾讯 Marvis 的独立接入（Beacon uskey 版），给 DeepSeek Harness 用。

带侧边栏面板：多账号管理、QQ / 微信扫码登录、续期、串行切换、风控探针。

## 它解决什么问题

Marvis 的对话端点（`/v1/chat/completions`）会拒绝 `Ual-Access-MarvisExt` 头里
**没有有效 uskey** 的请求，返回 `HTTP 403 / 4100404「请求被风控拦截」`。

uskey 不是随便生成的随机串 —— 它是腾讯 Beacon SDK 用客户端身份 + 设备参数签发的
票据。很多第三方接入用随机字节伪造，于是每个请求都被拦，而错误码看着像「风控」，
实际是「票据无效」。

本插件用腾讯自己的 Beacon SDK（`beacon_napi.node`）签真票据，因此请求能正常通过。

## 架构

```
DSH / pi-ai
    │  OpenAI 兼容请求
    ▼
本机 shim (127.0.0.1, 随机端口)        ← 补真 uskey + qimei36
    │
    ▼
Marvis 云端 (/v1/chat/completions)
```

shim 用 OpenAI 线格式说话，所以 SSE 解析交给 pi-ai 的 `openai-completions`，
本插件不自己实现流协议 —— 那是随宿主版本最容易漂移的一层。

| 文件 | 职责 |
|---|---|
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

## 前置条件

1. **Beacon 组件**：`~/.dsh/marvis-native/beacon_napi.node` 必须存在，同目录还需要
   `beacon_sdk.dll`、`beacon_wrapper.dll`、`client_extension_v2.dll`、`qimei.dll`。
   这些来自腾讯 Marvis 客户端安装目录。

   可用 `MARVIS_BEACON_ADDON` 环境变量指向别处的 `beacon_napi.node`。

2. **账号**：凭据库里要有 `MARVIS_ACCOUNT_*`（见下）。首次使用请在面板里扫码登录。

3. **扫码登录需要 Chrome 或 Edge**（Chromium 内核）。找不到时可用
   `MARVIS_LOGIN_CHROME` 指向浏览器 exe。

## 安装

把本目录作为 bundle 装进 DSH profile：

```
Plugins → Add plugin → 选择本目录
```

或通过 `plugin_manager` 的 `install_bundle` 指定包目录。

## 账号存储

凭据落在 `~/.dsh/.credentials.yaml` 的 `refs.MARVIS_ACCOUNT_<ID>`，与 Jet Hub
完全同构 —— 所以那边登录过的账号这边能直接复用，这边登录的账号那边也看得到（
如果 Jet Hub 的 marvis 渠道被重新启用）。

**本仓库不含任何凭据。**

## 节流与风控策略

这三条来自真实事故的结论（同一分钟内 8 个账号轮换 ⇒ 8 个全部被拦）：

1. **固定一个账号，串行用完再换**。风控按机器判定，换号换不来干净账号，只会把
   请求密度放大。只有真正的「这个号不能用了」（额度耗尽 / 凭据失效）才换。
2. **请求之间留间隔**。默认最小间隔 4 秒、每分钟最多 6 次（面板可调）。
3. **命中风控立即停手**。`4100404` 后进入退避 30s → 60s → 120s → 最长 300s，
   期间新请求本地直接拒绝（HTTP 429 + `Retry-After`），不再打上游。

风控探针默认每 20 分钟发**一次**最小请求（`max_tokens: 8`）判断是否解除，
命中后退避 30m → 60m → 120m。

## 已知限制

- 依赖 Beacon SDK 的内部行为（`BEACON_APP_KEY`、`busInfo` 字段顺序、`osVersion`
  格式）。**腾讯侧一改就会失效** —— 这是逆向接入的固有成本。
- 面板的 HTTP 接口走 DSH 的会话认证，只能在已登录的 DSH 页面里使用。
- 图片输入尚未接入（会降级为占位文本）。

## 许可

MIT
