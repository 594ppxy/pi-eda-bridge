# Pi EDA Bridge · 嘉立创 EDA 云端 MCP 桥接

> 让云端 AI 直接操控你本地的嘉立创 EDA 专业版——本地零安装 Node、不用开端口。
> Let cloud AI drive your local EasyEDA Pro (JLCEDA) over MCP — no local Node, no open ports.

[![M8ven Score](https://m8ven.ai/badge/mcp/594ppxy-pi-eda-bridge-276a8q?v=9a2d6417b55ff389a88283c2be5caece)](https://m8ven.ai/mcp/594ppxy-pi-eda-bridge-276a8q?s=readme)

**状态 / Status：v0.3.0，托管版已开放（免申请，登录绑定即可用），自托管版可直接部署使用。**

本项目参加嘉立创EDA AI生态热身赛（工具生态赛道）。#嘉立创EDA AI生态热身赛

## 为什么 / Why

市面已有的 EasyEDA MCP 桥基本都是本地方案：本地装 Node 起 stdio MCP 服务，插件连 `ws://127.0.0.1`，AI 必须和 EDA 在同一台电脑上。ChatGPT / Claude 网页版这类云端 AI 用不了。

Pi EDA Bridge 反过来：**插件主动外连云端中继**。你在 Pi 站登录生成配对码，插件填码绑定账号；云端 AI 通过 HTTPS MCP 端点 + 账号级令牌调用工具，中继把 RPC 转发给在线的插件，插件在本地调用官方 `eda.*` API 执行并回结果。

Existing EasyEDA MCP bridges are local-only (stdio + `ws://127.0.0.1`), so the AI must run on the same machine as the editor. Pi EDA Bridge flips it: the extension dials out to a cloud relay, and cloud AI clients reach your local editor through an HTTPS MCP endpoint.

## 架构 / Architecture

```
云端 AI (ChatGPT / Claude / Muse ...)
        │  HTTPS MCP (JSON-RPC, Bearer 账号令牌)
        ▼
┌─────────────────────────────┐
│  Pi 中继 ppx945.cc.cd        │
│  POST /eda-mcp   工具调用     │
│  WSS  /eda-ws    插件长连接   │
│  配对码 / 设备令牌 / MCP 令牌  │
└──────────────┬──────────────┘
               │ WSS（插件主动外连，断线重连）
               ▼
┌─────────────────────────────┐
│  嘉立创 EDA 专业版 + 本插件    │
│  官方 easyeda-api-sdk 扩展    │
│  eda.* API（写开关门控）        │
└─────────────────────────────┘
```

基于官方生态 / Built on the official ecosystem:

- 扩展用官方 [easyeda-api-sdk](https://github.com/easyeda/easyeda-api-sdk) 规范构建（`extension.json` + `src/index.ts`，产物 `.eext`）。
- 工具命名与 JSON 信封参考官方 easyeda-client-cli 风格：结果统一 `{ "ok": true, "value": ..., "durationMs": n }`。
- 嘉立创账号信息走官方 `eda.sys_Environment.getUserInfo()`，只取昵称/用户名/头像等非敏感字段。

## 工具面 / Tools

工具面与官方 easyeda-client-cli 对齐（doctor / session / invoke / doc /
--help / --search / --mcp），逐项对照见
[docs/official-cli-parity.md](docs/official-cli-parity.md)。官方 CLI 与
本地桥只在桌面客户端 V4.1.70+、网页版不支持 session/桥；本桥插件主动
外连云端中继，网页版也能用。

插件工具（转发到已连接的嘉立创 EDA 插件执行）：

| 工具 | 说明 |
|---|---|
| `ping` | 连通性检查 |
| `account_info` | 当前嘉立创账号昵称/用户名/头像（官方 API，只读） |
| `project_info` | 当前工程与打开的文档（只读） |
| `schematic_components` | 原理图器件列表（只读） |
| `pcb_info` | PCB 器件数与列表摘要（只读） |
| `drc_run` | 运行原理图/PCB DRC，返回错误摘要（只读） |
| `doctor` | 链路诊断：插件/编辑器版本、写开关、当前工程（对齐官方 `doctor`） |
| `invoke` | 在编辑器内执行 JS，调任意官方 `eda.*` API（对齐官方 `invoke --ext-uuid eda`）；写调用需插件写开关开 |
| `session_list` | 列打开的文档/当前工程（多窗口 session 为桌面专属，见对照表） |
| `session_open` | 在已连接编辑器中打开工程 |
| `project_create` | 新建工程（写操作，需写开关） |
| `document_create` | 新建原理图/PCB/面板等文档（写操作，需写开关） |
| `document_open` | 按 UUID 打开已有文档 |
| `export_file` | 导出 Gerber/BOM/网表等制造/设计文件并回传内容 |
| `library_search` | 库搜索器件/封装/符号（只读，拿 uuid 供放置） |
| `sch_place_component` | 原理图放器件/网络标志/网络端口/跨页连接符（写，需写开关） |
| `sch_wire` / `sch_text` | 原理图连线 / 放文本（写，需写开关） |
| `sch_modify` / `sch_delete` | 原理图图元改属性/位置 / 删除（写，需写开关） |
| `pcb_place_component` | PCB 放封装/器件（写，需写开关） |
| `pcb_track` / `pcb_via` | PCB 布线（折线多段）/ 放过孔（写，需写开关） |
| `pcb_pour` / `pcb_rebuild_pour` | PCB 铺铜并重建 / 重建铺铜（写，需写开关） |
| `pcb_pad` / `pcb_text` | PCB 放焊盘 / 丝印文本（写，需写开关） |
| `pcb_modify` / `pcb_delete` | PCB 图元改属性/位置 / 删除（写，需写开关） |
| `document_save` | 保存原理图/PCB（写，需写开关） |
| `import_changes` | 原理图↔PCB 同步（更新 PCB / 反向）（写，需写开关） |
| `project_modify` / `document_rename` | 工程改名改描述 / 文档改名（写，需写开关） |
| `auto_route` | 官方自动布线/自动布局（PCB/原理图）（写，需写开关） |
| `order_open` | 只打开下单页——**永不自动下单/付款**，人工核对提交 |

中继本地工具（插件离线也能用，对齐官方 `doc` / `--help` / `--search`）：

| 工具 | 说明 |
|---|---|
| `doc_api` | 官方 `eda.*` API 参考渐进查询（classes→class→method，另有 search/enum）；索引由 `@jlceda/pro-api-types` 生成 |
| `doc_format` | 官方工程格式要点速查（epro2/eprj2/eprj3、日志、单位等），可按关键词过滤 |
| `help_search` | 列全部工具一句话说明，或按关键词过滤（`--help` / `--search`） |

结果统一 JSON 信封 `{ "ok": true, "value": ..., "durationMs": n }`，
失败为 `{ "ok": false, "error": ... }`。

## 快速开始 / Quick start

两种用法，同一套代码：**Pi 托管版**开箱即用；**自托管版**自己跑中继，
数据全在自己手里。绑定规则两边一致：每个嘉立创账号只能绑定一个账号，
使用 MCP 前必须先绑定。

### A. Pi 托管版 / Hosted

1. 在 [Pi 站](https://ppx945.cc.cd) 登录（GitHub 或邮箱验证码），到账号页生成**配对码**（10 分钟有效，一次性）。
2. 嘉立创 EDA 专业版 → 高级 → 扩展管理器 → 导入 `pi-eda-bridge_v0.3.0.eext`，开启「允许外部交互」。
3. 菜单「Pi 云端桥接」填入配对码（服务器默认 `wss://ppx945.cc.cd/eda-ws`），连接成功即绑定。之后自动重连。
4. 在 AI 客户端添加自定义连接器，URL 只填 `https://ppx945.cc.cd/eda-mcp`，
   按提示跳转 Pi 登录并点「允许连接」即完成 OAuth 授权（见下）。

### B. 自托管版 / Self-hosted（通用版）

三步：

```bash
# 1. 起中继（单用户模式；ADMIN_TOKEN 留空自动生成，见数据卷 admin-token.txt）
cp .env.example .env   # 按需改 PUBLIC_URL / PORT
docker compose up -d
# 不用 Docker 也可以：cd relay && python3 server.py
```

2. 嘉立创 EDA 导入 `.eext` 并开启「允许外部交互」（同上）。
3. 生成配对码并在插件面板填入，**服务器地址改成你的中继**
   `wss://你的域名/eda-ws`：

```bash
curl -X POST https://你的域名/api/eda/pair-code -H "Authorization: Bearer <ADMIN_TOKEN>"
curl -X POST https://你的域名/api/eda/mcp-token -H "Authorization: Bearer <ADMIN_TOKEN>"
```

对外暴露前请把中继放到 HTTPS/WSS 反代后面（Caddy / Nginx /
Cloudflare Tunnel）：插件需要 `wss://`，MCP 客户端需要 `https://`。
管理接口（配对码/令牌/状态/撤销与解绑）都需 `ADMIN_TOKEN`；
解绑嘉立创账号：`POST /api/eda/revoke {"kind":"binding","id":"..."}`，
绑定列表看 `GET /api/eda/status`。

## MCP 客户端配置 / MCP client config

Streamable HTTP MCP 端点：托管版 `https://ppx945.cc.cd/eda-mcp`，
自托管换成你的域名。

**自定义连接器（推荐，OAuth）**：ChatGPT / Claude 网页版等支持自定义
连接器的客户端，只需添加远程 MCP 服务器并填入端点 URL，认证保持默认。
客户端会通过 `/.well-known/oauth-protected-resource` 发现授权服务器，
动态注册后跳转到 Pi 登录授权页（托管版用 Pi 账号登录，自托管版输入
`ADMIN_TOKEN`），点「允许连接」即完成 OAuth 2.1 + PKCE 授权，
不用改配置、不用手动填令牌。访问令牌 1 小时过期、刷新令牌轮换。

**手动令牌（备选）**：不支持 OAuth 的客户端可用账号页生成的
`pi_eda_` 令牌，请求头 `Authorization: Bearer <MCP 令牌>`：

Claude Code：

```bash
claude mcp add --transport http pi-eda https://ppx945.cc.cd/eda-mcp \
  --header "Authorization: Bearer <你的 MCP 令牌>"
```

Codex（`~/.codex/config.toml`）：

```toml
[mcp_servers.pi-eda]
url = "https://ppx945.cc.cd/eda-mcp"
http_headers = { Authorization = "Bearer <你的 MCP 令牌>" }
```


通用 JSON 形态：

```json
{
  "mcpServers": {
    "pi-eda": {
      "url": "https://ppx945.cc.cd/eda-mcp",
      "headers": { "Authorization": "Bearer <你的 MCP 令牌>" }
    }
  }
}
```

插件离线时工具调用会返回明确错误，提示先打开嘉立创 EDA 并连接插件。

## 安全模型 / Security

官方本地 CLI 是「本机可信」模型；云端中继不是，所以多三层门（差异详见
[对照表](docs/official-cli-parity.md#安全模型差异)）：

- **不匿名**：OAuth 授权与手动 MCP 令牌都绑定实例账号（托管版为 Pi 登录账号，自托管为管理员账号）；
  无有效令牌一律 401 并带 `WWW-Authenticate` 指向发现文档（中继本地 doc/help 工具同样要认证）。
  OAuth 走授权码 + PKCE S256，动态客户端注册，访问令牌短期有效、刷新令牌轮换且复用即吊销整族。
- **嘉立创账号一对一绑定**：每个嘉立创账号只能绑定一个账号
  （身份取官方 `getUserInfo()` 的 uuid，无 uuid 时用 username，
  服务端只存哈希）。已被其他账号绑定的嘉立创账号配对/连接会被拒绝，
  需先在原账号页解绑。插件连接时 EDA 未登录嘉立创账号也会被拒绝。
- **使用前必须绑定**：账号未绑定任何嘉立创账号时，MCP 全部工具
  （含 doc/help 文档工具）调用都会被拦截并提示先绑定；`tools/list` 仍可见。
- 配对码与 OAuth 授权码一次性、10 分钟过期；设备令牌、MCP 令牌与 OAuth 令牌在服务端只存哈希，可随时撤销。
- **写开关**：插件面板「允许写操作」默认关。全部写工具（`invoke` 的写调用、
  建工程/文档、原理图与 PCB 增删改、保存同步、自动布线等）在开关关时
  被插件拒绝；只读工具与 doc/help 查询不受影响。38 个工具均带 MCP
  annotations（readOnly/destructive/idempotent/openWorld 四个 hint），
  客户端可在调用前按破坏性提示用户。
- **下单只开页**：`order_open` 仅打开下单页面，永不自动下单、付款或确认，
  提交永远由用户在编辑器里人工完成。
- 中继日志不记录工程内容、工具参数与工具结果，只记事件类型与邮箱哈希。
- 插件只外连你配置的服务器地址、本地不开端口；自托管中继见 `relay/`。

## 仓库结构 / Layout

```
extension/   嘉立创 EDA 扩展（官方 SDK 工程，npm run build 产出 .eext）
relay/       云端中继核心 eda_relay.py（与宿主无关）+ 独立服务
             server.py（单用户自托管）+ Dockerfile；含
             gen_api_index.py 与生成的 api-index.json
docker-compose.yml  自托管一键启动
docs/        官方对照表、目标验收表、演示视频大纲
examples/    三个可运行测试案例（mock 配对 / doc_api / 真机 invoke）
tests/       顶层离线测试（38 工具注册表 / annotations 四 hint / doc 工具）
```

构建扩展 / Build the extension:

```bash
cd extension && npm install && npm run build
# 产物 build/dist/pi-eda-bridge_v0.3.0.eext
```

运行离线测试 / Offline tests（无需插件与网络，覆盖全部 38 个工具的
annotations 四 hint、工具注册表与 doc 工具离线调用）：

```bash
python3 -m unittest discover -s tests -v
python3 -m unittest discover -s relay/tests -v
# 或 / or: python3 -m pytest tests/ relay/tests/ -v
```

## 路线图 / Roadmap

- [x] 官方 CLI 工具面对齐：doctor / invoke / session / 建工程建文档 /
      导出 / 下单开页 / doc 查询 / help 搜索（v0.2.0，见对照表）
- [ ] 真机验证与扩展商店上架
- [ ] 写操作本地逐次确认（在写开关之上再加一层）
- [ ] 多设备 / 多工程路由
- [x] 自托管中继一键部署（Docker Compose / python 直起，单用户模式）
- [x] 嘉立创账号一对一绑定 + 使用前必须绑定（v0.2.1）

## 许可证 / License

MIT。扩展脚手架与 API 索引来自官方 easyeda-api-sdk / @jlceda/pro-api-types（Apache-2.0），见 NOTICE。
