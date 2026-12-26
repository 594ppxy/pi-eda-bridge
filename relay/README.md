# EDA 桥接 · 云端中继（relay/）

纯 Python 标准库实现，无第三方依赖。`eda_relay.py` 是与宿主无关的
核心（WebSocket + MCP + 配对/令牌/嘉立创账号绑定），两种跑法：

- **自托管（通用版）**：`server.py` 单用户独立服务，
  `docker compose up -d`（仓库根目录）或 `python3 relay/server.py`。
  环境变量：`HOST` / `PORT` / `DATA_DIR` / `ADMIN_TOKEN`（留空自动
  生成存 `DATA_DIR/admin-token.txt`）/ `PUBLIC_URL` / `EDA_ACCOUNT_URL`。
  管理接口需 `Authorization: Bearer <ADMIN_TOKEN>`。
- **托管实例**：宿主应用 import `eda_relay` 并接自己的登录适配层
  （Pi 站即如此：session 登录 + 账号页，`EDA_ACCOUNT_URL` 指向其
  账号页）。核心不写死任何宿主逻辑。

绑定规则（两种跑法一致）：每个嘉立创账号只能绑定一个实例账号
（uuid 优先、username 兜底，只存哈希）；EDA 未登录时插件连接被拒；
账号未绑定嘉立创时 MCP 全部工具调用被拦截。

## 文件

- `eda_relay.py` — RFC6455 WebSocket 服务端（握手/掩码/分片/ping-pong/close/
  大帧）、设备注册表、RPC 转发（id 匹配、按工具超时）、配对码与令牌
  （sqlite `auth.db` 新表 `eda_pair_codes` / `eda_devices` / `eda_mcp_tokens`，
  只存哈希）、MCP-over-HTTP 处理（v0.2.0）、中继本地 doc/help 工具。
- `gen_api_index.py` — 从 `extension/node_modules/@jlceda/pro-api-types/
  index.d.ts`（0.4.33，Apache-2.0）生成 API 索引：eda 命名空间→类映射、
  每类 public 方法签名、枚举成员。`python3 relay/gen_api_index.py` 即可，
  pro-api-types 升级后重跑。
- `api-index.json` — 生成的索引（当前 140 命名空间 / 184 类 / 2191 方法 /
  136 枚举，约 300KB）。**部署时必须与 `eda_relay.py` 同目录**，
  `doc_api` 按 `__file__` 同目录加载；缺失时 `doc_api` 友好报错、
  其余工具不受影响。
- `mock_plugin.py` — 标准库 WS 客户端，模拟 EDA 插件做全链路测试。

## 路由与鉴权

| 路由 | 鉴权 | 说明 |
|---|---|---|
| `GET /eda-ws` | 配对码或 device_token（hello 帧） | 插件 WebSocket，JSON 文本帧 |
| `POST /eda-mcp` | `Authorization: Bearer pi_eda_…` | MCP JSON-RPC：initialize/ping/tools/list/tools/call/notifications/* |
| `GET /eda-mcp` | 无 | 服务信息 JSON（不含任何用户数据） |
| `POST /api/eda/pair-code` | 登录 session（`pi_session` cookie） | 生成 8 位 `XXXX-XXXX` 配对码，10 分钟、一次性 |
| `POST /api/eda/mcp-token` | 登录 session | 生成 `pi_eda_` 令牌，明文仅此一次返回 |
| `GET /api/eda/status` | 登录 session | 在线设备、嘉立创昵称/头像、令牌/设备列表（脱敏） |
| `POST /api/eda/revoke` | 登录 session | body `{kind:"token"\|"device", id}`，撤销并断开在线设备 |

未登录调 `/api/eda/*` 一律 401；`/eda-mcp` 无令牌/错令牌 401，绝不匿名。

## 协议

插件连上先发 hello（配对码或 device_token + client + account），中继回
`paired`（含新 device_token）/ `ready` / `error`。中继发
`{"type":"rpc","id","tool","args"}`，插件回
`{"type":"rpc_result","id","ok","result"|"error"}`。心跳：WS ping/pong
控制帧与 JSON `ping`/`pong` 双向支持；90 秒无帧断开。

工具（v0.2.0 共 18 个，与官方 easyeda-client-cli 对照见
`../docs/official-cli-parity.md`）：

- 插件只读：`ping`、`account_info`、`project_info`、
  `schematic_components`（可选 `limit`）、`pcb_info`、
  `drc_run`（`scope` 枚举 `all|schematic|pcb`）、`doctor`、`session_list`。
- 插件导航/写：`invoke`（执行 JS 调 `eda.*`，写调用需插件写开关）、
  `session_open`、`project_create`、`document_create`、`document_open`、
  `export_file`（导出制造/设计文件）、`order_open`（只开下单页、永不付款）。
- 中继本地（插件离线也能用，不走插件在线检查）：`doc_api`
  （`action` 枚举 `classes|class|method|search|enum`，读 `api-index.json`）、
  `doc_format`（官方格式要点，可选 `query` 过滤）、`help_search`
  （可选 `keyword`，对齐官方 `--help`/`--search`）。

RPC 超时按工具选：`invoke` 用 `args.timeoutMs/1000+10` 秒（上限 130s，
缺省 timeoutMs 30000）、`export_file` 120s、其余 30s。

`tools/call` 结果 content text 为 JSON 信封
`{"ok":true,"value":...,"durationMs":n}`；插件离线时 `isError=true`，
error 说明去嘉立创 EDA 打开插件连接。

日志只记事件类型、工具名与用户邮箱哈希，不记工程内容/工具参数/工具结果
（`invoke` 的代码同样不入日志）。无令牌一律 401，本地 doc/help 工具也不例外。

## 部署（Altare 沙盒）

```bash
SSH="ssh -p 26135 -i ~/workspace/altare-homepage/ssh/id_ed25519 root@sg-sgp11.altare.global"
SCP="scp -P 26135 -i ~/workspace/altare-homepage/ssh/id_ed25519"

# 1. 备份
$SSH 'cp /root/mcp/server.py /root/mcp/server.py.bak-eda'
# 2. 上传中继 + 打过补丁的 server.py + 页面（account.html / mcp.html -> /root/homepage/site/）
$SCP relay/eda_relay.py relay/api-index.json root@sg-sgp11.altare.global:/root/mcp/
$SCP server_new.py      root@sg-sgp11.altare.global:/root/mcp/server.py
$SCP account.html mcp.html root@sg-sgp11.altare.global:/root/homepage/site/
# 3. 重启后端（不要杀 cloudflared）
$SSH "pkill -f '^python3 -u /root/mcp/server.py'; sleep 1; setsid nohup python3 -u /root/mcp/server.py > /root/mcp/server.log 2>&1 < /dev/null & sleep 2; curl -s http://127.0.0.1:8080/eda-mcp"
```

server.py 补丁是最小的：import `eda_relay` 并 `init("/root/homepage/auth.db")`，
GET 加 `/eda-ws`、`/eda-mcp`、`/api/eda/status`，POST 加 `/eda-mcp`、
`/api/eda/pair-code|mcp-token|revoke`。回滚 = 还原 `server.py.bak-eda` 并重启
（eda_* 表留着无害）。

## 测试

```bash
# 本地起 server 后，或直接公网（需先在 /account 生成配对码与令牌）
python3 relay/mock_plugin.py --url wss://ppx945.cc.cd/eda-ws --code XXXX-XXXX --duration 60
curl -X POST https://ppx945.cc.cd/eda-mcp \
  -H "Authorization: Bearer pi_eda_…" -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"project_info","arguments":{}}}'
```
