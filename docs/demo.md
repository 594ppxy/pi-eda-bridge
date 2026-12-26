# 演示视频脚本大纲 / Demo video outline

话题：#嘉立创EDA AI生态热身赛（视频标题/简介须完整保留）

1. 痛点开场（30s）：官方 CLI 本地桌面端、云端 AI 用不了；本桥插件外连中继。
2. 配对绑定（1min）：Pi 站登录生成配对码 → EDA 导入 .eext → 开外部交互 → 填码连接，账号页显示嘉立创绑定。
3. 云端 AI 操控（2min）：ChatGPT/Claude 网页版连 MCP，依次调 doctor、account_info、schematic_components、pcb_info、drc_run，展示真实工程数据回传。
4. invoke 与 doc（1min）：doc_api 查签名 → invoke 只读调用；写开关关时写调用被拒（异常处理演示）。
5. 自托管（30s）：docker compose up 起自己的中继，插件改填自有地址。
6. 安全收尾（30s）：一对一绑定、令牌撤销、下单只开页永不付款。

录制要求：真实操作、结果可核验、评审期间视频可正常查看。
