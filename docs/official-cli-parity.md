# 官方 easyeda-client-cli 对照表 / Official CLI parity

Pi EDA Bridge v0.2.0 与官方 **easyeda-client-cli** 的能力对照。目的是让
云端 AI 在网页版/桌面版嘉立创 EDA 上获得与官方桌面 CLI 相当的工具面，
而不是复制官方 CLI 本体。

## 官方现状（对照基准）

- 官方仓库 easyeda-client-cli（Apache-2.0）只有四份文档：
  `README.md`、`cli-for-ai.md`、`easyeda-cli.md`、`easyeda-format.md`，
  仓库内没有 CLI 本体代码。
- CLI 与本地桥内置于**桌面客户端 V4.1.70+**；**网页版不支持
  session/本地桥**。这正是本项目补的位：插件主动外连云端中继，
  网页版也能被云端 AI 驱动。
- 官方能力面：开/建工程、多窗口 session、`invoke` 执行 JS 调任意
  扩展 API、`doc` 查询 API 参考与 `.eprj3` 格式参考、统一 JSON 信封
  `{ok, ...}`、MCP server 模式。
- **官方文档故意不写死命令表**：命令发现靠 `--help`、
  `--search <keyword>`、`<cmd> --help`，以桌面端实际 `--help` 输出
  为准。下表只列已知的命令/能力（`doctor`、`session open`、
  `invoke --ext-uuid eda`、`doc` 命令族、`--mcp` 等），未列出的
  官方命令不代表不存在。

## 对照表

| 官方命令/能力 | 官方有 | 我们有 | 实现方式 | 差距/备注 |
|---|---|---|---|---|
| `doctor` 诊断 | ✅ 桌面 CLI | ✅ `doctor` | 插件转发：插件/编辑器版本与版本类型、写开关、当前工程 | 官方查本地桥/客户端安装；我们查插件↔中继链路与编辑器状态，检查项不同 |
| `session open` | ✅ 桌面多窗口 | ✅ `session_open` | 插件转发：在已连接编辑器中打开工程 | 我们是单连接单编辑器打开工程，不是新开窗口 |
| `session list` | ✅ 桌面多窗口 | ⚠️ `session_list` | 插件转发：列打开的文档/当前工程 | **多窗口 session 是桌面客户端专属**；我们一个插件连接对应一个编辑器实例，列的是文档而非窗口 |
| `session close` | ✅ 桌面多窗口 | ❌ | — | 无多窗口可关；断开靠插件面板/撤销设备令牌（中继侧立即断开） |
| 多窗口并行 session | ✅ 桌面 V4.1.70+ | ❌ | — | 桌面专属能力；云端中继按账号路由到在线插件，多设备路由在路线图上 |
| `invoke --ext-uuid eda` 执行 JS 调任意扩展 API | ✅ | ✅ `invoke` | 插件转发：JS 在编辑器内执行，`eda.*` 全 API 在 scope，Promise await，`return` 取值；中继超时随 `timeoutMs` 放宽（+10s、上限 130s） | 官方可指定任意扩展 uuid；我们固定在自家插件上下文执行（`eda` 本体）。写操作受插件「允许写操作」开关门控（见安全模型） |
| `doc` API 参考查询 | ✅ | ✅ `doc_api` | **中继本地**：索引由 `relay/gen_api_index.py` 从 `@jlceda/pro-api-types` 0.4.33（Apache-2.0）生成 `relay/api-index.json`（140 命名空间/184 类/2191 方法/136 枚举），渐进查询 classes→class→method，另有 search/enum | 插件离线也能查；索引随 pro-api-types 版本更新需重新生成。接口/类型别名未索引（签名中按名引用） |
| `doc` 格式参考（`.eprj3` 等） | ✅ `easyeda-format.md` | ✅ `doc_format` | **中继本地**：内置官方格式要点转述（epro2/eprj2/eprj3、日志文档 DOCTYPE、`||` 分隔外层 `{type,id,ticket}` 与内层数据、最终一致性、删除空字符串/`DELETE_DOC`、单位原理图 10mil/PCB mil、颜色 `#RRGGBB`、布尔 1/0），可按关键词过滤 | 速查版，细节以官方 `easyeda-format.md` 及官方格式参考 easyeda-format-skill、easyeda-eprj3-format 为准 |
| `--help` 命令发现 | ✅ | ✅ `help_search`（无 keyword） | 中继本地：列全部 18 工具名+一句话+插件/本地归属 | MCP 客户端另有标准 `tools/list`（含完整 inputSchema） |
| `--search <keyword>` | ✅ | ✅ `help_search`（带 keyword） | 中继本地：按工具名/描述过滤 | — |
| `<cmd> --help` 单命令帮助 | ✅ | ⚠️ | `tools/list` 的 description+inputSchema 即单工具帮助；`help_search` 给一句话版 | 无独立的逐工具 help 工具，靠 MCP 协议本身 |
| `--mcp` MCP server 模式 | ✅ 本地 stdio/本地桥 | ✅ 云端 MCP | Streamable HTTP MCP：`POST /eda-mcp`，Bearer 账号令牌，initialize/tools/list/tools/call | 官方是本机进程；我们是云端端点，ChatGPT/Claude 网页版等云端 AI 可直连，本地零安装 Node、不用开端口 |
| 统一 JSON 信封 `{ok, ...}` | ✅ | ✅ | `tools/call` 结果 text 为 `{"ok":true,"value":...,"durationMs":n}`，失败 `{"ok":false,"error":...}` + `isError` | 与官方信封同形，字段名略有扩展（value/durationMs） |
| 打开工程 | ✅ | ✅ `session_open` / `document_open` | 插件转发：按 UUID 打开工程/文档 | — |
| 新建工程 | ✅ | ✅ `project_create` | 插件转发；写操作，需写开关开 | — |
| 新建文档（原理图/PCB/面板等） | ✅（经 invoke/API） | ✅ `document_create` | 插件转发；写操作，需写开关开 | 官方未必有独立命令（文档不写死命令表），我们给一等工具 |
| 导出制造文件（Gerber/BOM/网表等） | ✅（经 invoke/API） | ✅ `export_file` | 插件转发，文件内容回传调用方；中继超时 120s | 大文件受消息上限（8MB 帧）约束，超大导出建议分拆/本地导出 |
| 下单 | ✅（编辑器内流程） | ⚠️ `order_open` | 插件转发：**只打开下单页** | **永不自动下单/付款/确认**，用户在编辑器里人工核对提交——这是刻意的安全差距，不是缺失 |
| 本地桥（桌面内置） | ✅ V4.1.70+ 内置 | ❌→云端中继 | 插件 WSS 主动外连中继（`/eda-ws`），中继转发 RPC | 官方桥只在本机、AI 须同机；我们换来云端 AI 可达，代价是多一跳中继与配对/令牌体系 |
| 网页版支持 | ❌ 官方 session/桥不支持网页版 | ✅ | 扩展跑在网页版/桌面版编辑器内均可外连中继 | 本项目的核心差异点；个别 API 在网页版的可用性以官方 `eda.*` 实际行为为准（`doctor` 可查环境） |
| 只读速查工具（账号/工程/器件/DRC） | ⚠️ 经 invoke 自行调用 | ✅ `ping`/`account_info`/`project_info`/`schematic_components`/`pcb_info`/`drc_run` | 插件转发，默认只读 | 官方靠 invoke 组合；我们给一等工具省 token、少出错 |

## 安全模型差异

| 维度 | 官方本地 CLI/桥 | Pi EDA Bridge |
|---|---|---|
| 信任边界 | 本机可信：能跑 CLI 的进程即可驱动编辑器 | 云端不可信默认：配对码绑定 Pi 账号 + 设备令牌 + MCP 令牌（服务端只存哈希，可撤销），无令牌一律 401，绝不匿名 |
| 写操作 | 本机调用即执行 | 插件面板「允许写操作」开关默认关；`invoke` 的写调用、`project_create`/`document_create` 需开关开才执行 |
| 下单/付款 | 编辑器内人工流程 | `order_open` 只开页，永不下单/付款/确认 |
| 日志 | 本机日志 | 中继日志只记事件类型与邮箱哈希，不记工程内容/工具参数/结果 |
| 暴露面 | 本地端口/进程 | 插件只外连配置的中继地址，本地不开端口；中继可自托管（见 `relay/`） |

## 复用与许可证说明

- easyeda-client-cli 仓库为 **Apache-2.0** 且**本就无代码**（只有四份
  文档），因此不存在复制 CLI 本体代码一事。
- 本项目的复用方式：① 引用/转述官方文档的能力面与格式要点
  （`doc_format` 注明来源）；② 用官方 `@jlceda/pro-api-types`
  （Apache-2.0）类型定义生成 API 索引供 `doc_api` 查询
  （`relay/gen_api_index.py` → `relay/api-index.json`）；③ 工具命名与
  JSON 信封参考官方风格。插件本体基于官方 easyeda-api-sdk 规范构建。
- 官方命令面以桌面客户端 V4.1.70+ 的 `--help` / `--search` 实际输出
  为准；本表随官方演进可能滞后，发现差异以官方为准并欢迎指正。
