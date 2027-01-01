# CommandCode Session Header for SillyTavern

为 **SillyTavern 的 Chat Completion → Custom (OpenAI-compatible)** 增加 CommandCode Provider 官方要求的会话请求头 `CommandCode-Session-Id`。这是 [dakkidaze/sillytavern-opencode-header](https://github.com/dakkidaze/sillytavern-opencode-header) 的独立 CommandCode 改写版，不是 OpenCode 的兼容层。

> 状态：已完成代码、安装说明和离线自动化校验。未在真实 SillyTavern 中加载，未向 CommandCode 发起任何请求，未验证真实账号、网络、模型或流式响应。符合文档和已核对的宿主接入源码，不等于已经真实联调。

## 它做什么

| 场景 | 行为 |
| --- | --- |
| Custom 补齐地址为 `https://api.commandcode.ai/provider/v1` | 在本次生成的请求中发送 `CommandCode-Session-Id`。 |
| 同一聊天的下一条消息、重试、重新生成、切换 swipe、继续、静默生成等 | 使用同一个 UUID。 |
| 两个不同聊天，或 SillyTavern 创建的普通分支 / checkpoint | 各自使用自己的 UUID；回到原聊天时恢复原 ID。 |
| 用户在 Custom Headers 中已有此头（任意大小写） | 手动值优先；不覆盖、不删除、不另分配自动 ID。 |
| Custom Headers 有普通自定义头，或为 YAML 对象序列 | 在本次请求副本中追加会话头，原有头保留。 |
| 关闭插件开关，但未手动填写会话头 | 不自动注入；仍按 SillyTavern 原规则使用 Custom Headers。 |
| 切换到其他 Provider、其他 URL，或使用了不可安全追加的 Custom Headers | 不注入，不改写该请求，ST 日志可能提示原因。 |

**只新增官方的 `CommandCode-Session-Id`。** 文档将它列为首选会话头；真实 UUID 是合法的可打印 ASCII。没有照搬旧插件的 `x-opencode-session`、`x-opencode-request`、`x-opencode-client`，也不伪造 `User-Agent`、不注入提示词正文中的 `session_id`、不注水自定义请求体。特别地，OpenCode 会回退的 `x-session-id` 不是本扩展主动发送的官方头。用户自己写的其他头保持原样。

## 安装（交付时尚未安装到 ST）

将完整交付包解压后，把 `sillytavern-commandcode-header` 整个目录放进**实际运行该账号的 SillyTavern 扩展目录**：

```text
<SillyTavern 的用户数据目录>/extensions/sillytavern-commandcode-header/
├── manifest.json
├── index.js
├── style.css
├── src/…
└── LICENSE / README.md
```

- 本机参考配置是多账号，数据根为 `data`。安装时使用已登录账号的 `data/<账号>/extensions/`；单账号常见位置为 `data/default-user/extensions/`。不要假设每位用户都读同一个目录。
- SillyTavern 会把用户目录下的扩展作为 `third-party/sillytavern-commandcode-header` 提供。不要直接把扩展文件散放进 `public/scripts/extensions/third-party/`；那里是全局位置，且不要解压成覆盖现有扩展的 `third-party/` 层。
- 例如本机单账号场景的**目标路径示例**是 `/Users/mcj/SillyTavern-Launcher/SillyTavern/data/default-user/extensions/sillytavern-commandcode-header`。该处的 `extensions` 目前为空；交付物位于工作区的独立目录，没有自动复制到目标路径。
- 解压后保留 `manifest.json` 的 `js: index.js`、`css: style.css`，并保留 `src/` 的相对位置。**浏览器不需要 npm install**；`package.json`、`package-lock.json`、`scripts/` 和 `test/` 仅用于离线开发检查。直接复制源码时不要复制 `node_modules/`。

随后由用户自行在 SillyTavern 中重载页面或按界面提示重新扫描/启用扩展（若扩展列表中有需要启用的开关）。本交付没有操作真实 ST，也不修改其 `config.yaml`、已保存的设置、聊天或任何原有扩展。

## 首次配置

1. 打开 **API → Chat Completion**，API 选择 **Custom (OpenAI-compatible)**，不要选专用 OpenCode Provider。
2. **Custom URL** 填 Provider v1 基础地址：`https://api.commandcode.ai/provider/v1`。插件容错保留地址末尾斜杠，但建议不留斜杠。不要填完整的 `/chat/completions`、`/responses`、`/messages` 或 `/models`；也不要填别的域名、HTTP 地址、带查询参数的地址来期待自动注入。
3. 在 SillyTavern 的 API Key 处填自己的 **CommandCode Studio API Key**，不要把密钥贴到 Custom Headers。插件不读取、记录或发送密钥；Authorization 仍由 ST 原有逻辑设置。不要把密钥包含在对话截图或日志、问题报告中；本交付没有请求任何密钥。
4. **Custom Headers 默认留空或只保留用户已有的自定义头。** 不需要手动填 `CommandCode-Session-Id`，更不需要复制旧 `x-opencode-*` 模板。若用户已经写入官方会话头，插件尊重该值。
5. 在 Extensions 中打开 **CommandCode Session Header** 面板。默认启用；需要关闭时只切换面板开关。面板连接检查只判断当前 Custom URL 是否为官方基础地址，不测试网络或 API Key 有效性。
6. 打开或新建一个聊天，发送第一条实际生成。插件在该请求的 `CHAT_COMPLETION_SETTINGS_READY` 阶段分配 UUID，显示在面板中；面板的“查看 / 分配当前聊天的 ID”也可提前为当前聊天分配。不会因单纯切换聊天就批量生成 ID。
7. 该扩展指向 OpenAI Chat Completions 兼容的 Custom 来源。模型请从 CommandCode 当前模型列表中选择与 Chat Completions 兼容的模型、遵守自己套餐的 API 权限和计费规则；不要用此插件把 Claude 等只支持 `/messages` 的模型当成已支持。

**官方依据：** [CommandCode Provider 文档：Session ID 与 Headers accepted](https://commandcode.ai/docs/provider#session-id)、[完整 Provider 文档（包含端点、模型与错误表）](https://commandcode.ai/docs/provider)。资料中提到自 2026-12-23 00:00 UTC 起无会话头的部分套餐请求可能返回 HTTP 400 / `session_id_required`；本插件面向该会话头要求，不承诺所有模型或免费额度可用。

`x-cmd-zdr: 1` 是官方可选的零数据保留设置；本插件不擅自启用它。有需要时由用户明确配置并自行承担相应模型限制。

## 状态与持久化

| 面板状态 | 含义 |
| --- | --- |
| 尚未分配 | 当前聊天还没有自动 ID；首次实际请求或主动点击按钮才生成。 |
| 自动会话 ID | 当前 UUID 来自此聊天的 `chatMetadata`，每次请求复用。 |
| 待重新分配 | metadata 中自动 ID 不符合文档，或当前聊天有新 integrity 而继承了另一聊天的自动 ID；下一次实际请求会生成新 UUID。 |
| Custom Headers（已有官方会话头…） | 手动配置优先，面板显示手动值；即使值不符合规范也不会被插件覆盖。请自行修正。 |
| 无法安全追加 | 原 YAML 有语法错误、是标量、含不支持的映射键，或有重复/仅大小写不同的官方会话头；不冒险覆盖。请用户手动修复。 |
| 已关闭自动注入 | 此开关关闭，不生成自动 ID。 |

本扩展只在 ST 的插件设置中使用命名空间 `commandcode_header.enabled`，只在当前聊天 metadata 中使用 `commandcode_header_session_id`，并可能记录 `commandcode_header_chat_integrity` 以区分 SillyTavern 原生分支。它不新建独立数据库或全局会话表，不写已有 Custom Headers 文本。UUID 优先用浏览器 `crypto.randomUUID()`，不存在时用安全 `crypto.getRandomValues()` 构建 UUID v4；没有安全随机源时不发送伪造 ID。

ST 的原生 `saveMetadata()` 触发聊天落盘；首次新分配等待这次保存 Promise 完成（或拒绝）后才继续该次事件派发。已有 ID 的请求不因保存而额外等待，没有网络写文件或自行拼聊天存档路径。ST 可能吞吐部分存档错误，所以成功 Promise 不是磁盘持久性的绝对保证；保存拒绝或 metadata 写失败时面板会提示。已写入内存的合法自动 ID 在重试时继续使用，不会每次重试换值；不发送未写入的候选 ID。

### 原生分支与 checkpoint

已核对参考版 ST 的分支和 checkpoint 实现：它们用新的 `chat_metadata.integrity` 创建新聊天，同时继承原聊天 metadata。因此仅有旧自动 ID 不足以保证新分支独立。本扩展在分配自动 ID 时另存当时的 `integrity` 指纹；只要两者都存在且不相等，就把继承来的自动 ID 视为另一个聊天所有，未分配状态不会发送它。新的分支在第一次实际请求或手动分配时得到独立 UUID，原聊天仍用原 UUID。带同指纹的重新加载、回滚和正常重试继续复用；早期已保存、没有该指纹的合法自动 ID 向后兼容，不会无故更换；手动官方头始终优先于这些自动规则。如果 ST 的导入/迁移复制了整个 metadata 且保留同一 `integrity`，插件不能仅凭这两项识别它是否为复制聊天；不要在副本上刻意保留原聊天同一指纹后又期望自动 UUID 不同。若确实需要共用或强制指定，手动填写官方头即可。

## 对话范围与边界（请先读）

- **支持核心发送路径**：常规聊天生成、重试 / swipe / regenerate、continue / impersonate / quiet 等所有经 `public/scripts/openai.js` 的 `sendOpenAIRequest`、由“主 API 为 Chat Completion、来源 Custom、目标为官方 V1”创建的请求；包括面板的 Test Message（其内部也走 `sendOpenAIRequest('quiet', …)`）。
- **不代表任意集成自动支持**：其它扩展若自己用 `fetch`、SDK 或 ST 的 Connection Profile / 非 Custom 来源访问 CommandCode，或打开独立 `generateRaw` 自定义 `api` 模板，可能不走这个生成事件。本扩展不 monkey-patch `window.fetch`、不覆写 ST、不往自定义 HTTP 请求注入凭据或 ID。不要假定同一 ST 中所有入口都自动兼容。
- ST 的“Custom URL 配置 / 连接校验 / 模型列表刷新”是独立的请求，不等同于对话生成；本扩展只处理实际生成的 `CHAT_COMPLETION_SETTINGS_READY`。若那些辅助请求受服务端约束，请依 ST 界面为准；本交付没有真实服务测试它们。若在某个已支持的 ST 版本中感叹官方 Chat Completion 预设没有提供预期的会话头，检查是否确实走上述 Custom 生成路径。
- 这是会话头插件，不是 CommandCode 完整协议适配器。Responses / Anthropic Messages、推理、工具、视觉、流式解析、套餐计费等由 CommandCode 服务及 ST 的支持情况决定。未做真实兼容性结论。
- ST 升级可能更改宿主事件或内部接口。交付按本机参考版 `1.19.0` 源码核对（不是运行测试）：`public/scripts/openai.js:3140–3149`、`public/lib/eventemitter.js:130–153`、`public/script.js:541–548, 7395–7475, 9408–9438`、`public/scripts/extensions.js:89–112, 781–840`、`public/script.js:7665–7666`、`public/scripts/bookmarks.js:188–202, 278–290`、`src/util.js:844–864`、`src/endpoints/backends/chat-completions.js:2242, 2394–2410, 2671–2680`、`src/endpoints/extensions.js:513–527`。

## 合并规则和容错

1. Custom Headers 若有任何官方会话头（不区分大小写，包括对象序列中后出现的定义或同义 YAML 解析结果），立即原样返回；不规范化用户拼写或序列化格式，不判断其业务有效性来替换它。
2. 对可追加的 YAML 对象/对象序列，用 ST 同款 `yaml` 的保留注释方式加入唯一官方键。它同时处理注释、块/流 YAML、引号、列表、布尔/数字/null 值等；字符串形式的会话 ID 由库按需引用，确保多是数字字符串、空格、引号也不会被解析改变类型或值。
3. 重新解析输出并比对合并前后的实际生效头：仅多了且正好多了最终官方键/值才算成功，防止无效序列化、重复键或覆盖已有头。异常 fail-closed 返回原请求，不中断其他 ST 监听器、不联网。
4. 无法识别的 YAML、重复键、不合法头部、缺少安全 metadata/随机源等不会伪造“成功”；ST 仍按它自己的逻辑处理，所以“原请求未改”不等于该次 ST 外部调用就必然成功。
5. 自定义头是**保存在 ST 里的配置**，插件不改写它；实际发往 ST 服务端的本次生成请求副本才含自动头。服务器解析该副本时再按 ST 原生方式发往 Provider。有些 ST 自定义界面功能可能另读设置快照，不保证它们显示自动头；合法手动配置优先时不需要插件改写配置。

## 文件清单（交付源码与验证）

| 路径（相对交付目录） | 用途 |
| --- | --- |
| `manifest.json` | ST 扩展清单：入口、样式与显示名；无外部扩展依赖。 |
| `index.js` | ST 入口：取当前账号/聊天上下文，注册事件，挂载设置面板。 |
| `style.css` | 命名空间隔离 `commandcode-header-*` 的样式，适配 ST 主题变量。 |
| `src/runtime.js` | `CHAT_COMPLETION_SETTINGS_READY` 最后监听，派发前准备头并等待本次新 ID 的保存；切换聊天时刷新面板。 |
| `src/controller.js` | 作用域、UUID 持久化与恢复、分支隔离、合并衔接、错误提示、开关注册。 |
| `src/session.js` | 官方地址判定、ID 校验/UUID 生成、YAML 安全处理与原值比对。 |
| `src/view.js` | 设置面板 DOM 控件（静态模板写入，运行时只设置文本、状态与属性），不执行自定义头的 HTML。 |
| `README.md` | 本使用、边界与设计说明。 |
| `LICENSE` | 上游原 AGPLv3 全文，未改。 |
| `package.json` / `package-lock.json` | 仅离线开发/测试工具 `yaml@2.8.3` 与 `npm run check`；不是浏览器运行依赖。 |
| `scripts/check-package.mjs` | 静态核对清单、交付文件、宿主模块路径与相对导入、JS 语法、CSS 基本结构和可选 zip 内容。 |
| `test/helpers.mjs` | 不连接网络的模型上下文、YAML 合并/请求头模拟器；回退只读引用本机 ST 的 Node `yaml` 库供测试。 |
| `test/session.test.mjs` | ID 范围、安全 UUID、URL 严格范围、YAML 原值保真、特殊字符/错误 YAML 的 fail-closed 用例。 |
| `test/controller.test.mjs` | 聊天复用/隔离/分支/恢复/手动优先、保存失败、禁用、无上下文等行为。 |
| `test/runtime.test.mjs` | 在内存事件总线中核对事件顺序、等待条件、暂停失败不阻断派发等。 |

若在交付目录内直接离线开发检查（Node ≥ 22 建议用现代 Node；已在本机 Node 26 验证），需已有 dev `node_modules` 或执行一次 `npm ci --ignore-scripts`，再 `npm run check`。运行的是自建测试与模拟事件总线，不是 SillyTavern 或任何线上 API。测试会读参考 ST 的 YAML 依赖作回退，但不写入其任何文件。交付压缩包只用白名单文件，不带 `node_modules`、依赖缓存或日志。不提供无需用户操作的自动安装脚本。

## 授权与来源

上游 [dakkidaze/sillytavern-opencode-header](https://github.com/dakkidaze/sillytavern-opencode-header) 为 AGPL-3.0-or-later；本独立改写保留原作者署名与 [AGPLv3 全文](LICENSE)，公开分发或网络部署时应遵守相应许可。参考上游 v2.0.0、提交 `4ede23df43b2f9317a414ec66ff799bf7ac3ca16`。原插件的 OpenCode 专有请求头/UA/独立会话实现未搬入本版，改写了会话机制、接入方式、YAML 合并保护和 UI。参考端点资料来自：[CommandCode 官方 Provider 文档](https://commandcode.ai/docs/provider#session-id)；[用户提供的官方账号帖](https://x.com/commandcodeai/status/2133754013237780734)在本环境未能获取正文，不作已验证证据使用。功能判定以可直接读到的官方 Provider 文档与其已列出的会话头约定为准。
