# Pi EDA Bridge 插件 / Extension

嘉立创 EDA 专业版扩展：主动外连云端中继（默认 Pi 托管
`wss://ppx945.cc.cd/eda-ws`，面板里可改成自托管中继的 wss 地址），
把官方 `eda.*` API 以 MCP 工具形式提供给云端 AI。

- 基于官方 [easyeda-api-sdk](https://github.com/easyeda/easyeda-api-sdk)
  脚手架构建（Apache-2.0，见本目录 LICENSE 与根目录 NOTICE）。
- 构建：`npm install && npm run build`，产物
  `build/dist/pi-eda-bridge_v<版本>.eext`。
- 安装：嘉立创 EDA → 高级 → 扩展管理器 → 导入 .eext →
  开启「允许外部交互」→ 菜单「Pi 云端桥接」填服务器地址与配对码。
- 连接时上报当前嘉立创账号（昵称/用户名/头像 + uuid 仅供中继算绑定
  哈希）：每个嘉立创账号只能绑定一个账号，EDA 未登录会被中继拒绝。
- 写操作（invoke 写调用、创建工程/文档等）需面板开关开启，默认关。
