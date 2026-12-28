# 测试案例 / Examples

三个可运行案例，从零验证到真实编辑器。每个都写清安装、运行与预期结果。

## 案例 1：自托管中继 + mock 插件配对（无需嘉立创 EDA）

安装：Python 3.10+，无第三方依赖。

```bash
# 终端 A：起中继（单用户模式）
cd relay && ADMIN_TOKEN=demo-admin PORT=8080 python3 server.py

# 终端 B：生成配对码与 MCP 令牌
curl -s -X POST http://127.0.0.1:8080/api/eda/pair-code -H "Authorization: Bearer demo-admin"
curl -s -X POST http://127.0.0.1:8080/api/eda/mcp-token -H "Authorization: Bearer demo-admin"

# 终端 C：mock 插件用配对码连接（把 XXXX-XXXX 换成上一步的码）
python3 relay/mock_plugin.py --url ws://127.0.0.1:8080/eda-ws --code XXXX-XXXX

# 终端 B：用 MCP 令牌调 ping（把 <TOKEN> 换成生成的令牌）
curl -s -X POST http://127.0.0.1:8080/eda-mcp \
  -H "Authorization: Bearer <TOKEN>" -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"ping","arguments":{}}}'
```

预期结果：mock 插件打印 paired/ready；`ping` 返回
`{"ok":true,"value":{"pong":true,...}}`。未绑定嘉立创账号前调工具会被
`lceda_binding_required` 拦截，mock 配对成功即完成绑定（mock 账号）。

## 案例 2：doc_api 查询官方 API（插件离线可用）

前置：案例 1 的中继与 MCP 令牌（已完成绑定）。

```bash
curl -s -X POST http://127.0.0.1:8080/eda-mcp \
  -H "Authorization: Bearer <TOKEN>" -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"doc_api","arguments":{"search":"getRatlines"}}}'
```

预期结果：返回含 `getRatlines` 的命名空间/类/方法签名索引
（来源 `@jlceda/pro-api-types`，Apache-2.0）。再用
`{"className":"PCB_Document"}` 类参数可渐进查单个类的全部方法。

## 案例 3：真实编辑器只读 invoke（需嘉立创 EDA 专业版）

安装：按主 README 导入 `pi-eda-bridge_v0.3.0.eext`、开启「允许外部交互」、
填配对码连接（托管版或自托管均可），打开任意工程。

```bash
curl -s -X POST https://ppx945.cc.cd/eda-mcp \
  -H "Authorization: Bearer <TOKEN>" -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"invoke","arguments":{"code":"eda.dmt_Project.getCurrentProjectInfo()"}}}'
```

预期结果：返回当前工程的 name/friendlyName/uuid 与文档结构，
`allowWrite:false`（只读模式下写调用会被插件拒绝）。同法可调
`doctor`、`schematic_components`、`pcb_info`、`drc_run` 做只读巡检。
