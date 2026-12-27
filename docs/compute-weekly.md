# 周报算力摘要联调（#84、#89）

学生通过免登或算力密码登录时，Pulse 校验一次性授权码并返回整数 workspace_id。Compute 在首次分卡前按当前账号 UUID 保存工作区，训练启动时由 #81 重新确认。旧账目缺少历史归属时不回填。

Pulse 新周报草稿返回 compute_weekly=true 时，编辑器独立调用 GET /api/reports/compute-weekly?week_start=2026-01-05。只接受当前周报窗口选定的周一，补交沿用重新开放的周次。请求沿用登录会话和 X-Workspace-ID。成员和版本由 Pulse 决定，发送前后校验会话。不可用时可手写、保存和提交。

Pulse 向 ZHIXING_COMPUTE_INTERNAL_URL 下的 POST /base/sso/weekly-summary 发送 application/json，使用与 sync-user 相同的 X-MedAI-SSO-Secret。禁止重定向，请求上限 1024 字节，Compute 查询限时 1.5 秒，Pulse 连接与读取超时 2 秒、响应上限 64 KiB。

```json
{"sub":"medai-pulse:user:93","workspace_id":7,"session_version":3,"week_start":"2026-01-05"}
```

```json
{"code":0,"msg":"成功","data":{"card_hours":1,"runs":[{"id":"21","status":"成功"}]}}
```

按北京时间周一零点到下周一零点的半开区间，与分配和训练记录生命周期求交，本周截到查询时刻。每张卡分别累加。训练从登记或提交开始计，状态为查询时状态。最多 500 条，超限整个预览不可用。服务密钥、授权或范围不匹配返回 403。Pulse 仅返回校验后的 data，空结果为零卡时与空数组。浏览器保存勾选和修改，按运行编号去重。提交后文本作为原周报 summary 的一部分保存，编辑旧周报时不再拉取。
