# 工单分类

[GitHub Issues](issue-tracker.md) 使用以下五种分类状态。分类时保留已有的类型、模块等其他标签。

| 技能中的角色 | GitHub 标签 | 使用时机 |
| --- | --- | --- |
| `needs-triage` | `needs-triage` | 需要维护者评估新请求 |
| `needs-info` | `needs-info` | 等待提交者补充信息或复现步骤 |
| `ready-for-agent` | `ready-for-agent` | 范围与验收条件清楚，可交给代理独立实现 |
| `ready-for-human` | `ready-for-human` | 需要开发者亲自处理 |
| `wontfix` | `wontfix` | 已决定不处理，关闭前说明原因 |

新请求通常先标为 `needs-triage`。收到所需信息后，将 `needs-info` 改回 `needs-triage`。状态变化时替换旧的分类标签，避免同时保留多个状态。
