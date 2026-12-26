# 目标验收表 / Acceptance checklist

对照官方 easyeda-client-cli 能力面逐项验收（细节与差距见
[official-cli-parity.md](official-cli-parity.md)）。状态截至 v0.3.0，
2026-12-26 真机（嘉立创 EDA 专业版网页版 V4.1.140）验证。

| 目标 | 验收方式 | 状态 |
|---|---|---|
| 插件导入与配对绑定 | 扩展管理器导入 .eext、开外部交互、填配对码连接 | ✅ 真机通过 |
| 嘉立创账号一对一绑定 | 同账号绑第二账号被拒、未绑定调 MCP 被拦、解绑可重绑 | ✅ 单测+公网实测 |
| MCP 认证 | 无令牌/假令牌 401，令牌可撤销 | ✅ |
| doctor 诊断 | 云端调 `doctor` 返回插件/编辑器版本与工程 | ✅ 真机通过 |
| invoke 执行 JS | 只读 `getCurrentProjectInfo()` 返回工程结构 | ✅ 真机通过 |
| 原理图/PCB 只读速查 | 示例工程 58 器件、PCB 33 器件、DRC 1 错误 | ✅ 真机通过 |
| doc_api / doc_format / help_search | 2191 方法索引查询、格式速查、工具搜索 | ✅ |
| session/document 打开 | `session_list` 列文档；`document_open` 按 UUID 打开 | ⚠️ list 真机通过，open 待真机复验 |
| 建工程/建文档 | 写开关开后 `project_create`/`document_create` | ⚠️ 已实现，待真机复验 |
| 导出制造文件 | `export_file` 12 种文件回传 | ⚠️ 已实现，待真机复验 |
| 下单只开页 | `order_open` 只回下单页 URL，永不付款 | ⚠️ 已实现，待真机复验 |
| 写工程工具（原理图放件/连线/改/删、PCB 放件/布线/过孔/铺铜/焊盘/丝印/改/删、保存/同步/改名/自动布线） | mock 59 项（写开关关拒绝、开成功）+ 真机测试工程验证 | ⚠️ mock 通过，真机验证中 |
| 库搜索 library_search | mock + 真机搜器件 | ⚠️ mock 通过，真机验证中 |
| 自托管一键部署 | Docker Compose / python 直起 + mock 配对 | ✅ python 路径通过，Docker 待验 |
| 多窗口 session | 桌面客户端专属 | ❌ 明确差距，见对照表 |

模型使用说明：本项目工具面与云端 AI 配合使用，演示与测试中使用的
模型、版本、样例与运行命令见 examples/README.md 与演示视频简介；
工具本身不绑定特定模型厂商，任何支持远程 MCP 的客户端均可接入。
