# 工单管理

本项目的工单和规格统一存放在 [MedAI-Research-Group/MedAI-Pulse-Community 的 GitHub Issues](https://github.com/MedAI-Research-Group/MedAI-Pulse-Community/issues)。技能要求发布规格时创建工单，要求获取任务时读取对应工单及评论。

## 确认目标仓库

在项目目录中运行 `gh repo view --json nameWithOwner --jq .nameWithOwner`，预期结果为 `MedAI-Research-Group/MedAI-Pulse-Community`。以下命令显式指定目标仓库。操作前核对目标，避免把内容发到其他仓库。公开工单中只使用脱敏信息，敏感漏洞通过仓库的私密漏洞报告入口提交。

## 常用操作

将占位符替换为实际值。多行正文可用 `--body-file` 从文件读取。

```sh
gh issue list --repo MedAI-Research-Group/MedAI-Pulse-Community --state open --json number,title,labels,assignees
gh issue view <编号> --repo MedAI-Research-Group/MedAI-Pulse-Community --json number,title,body,labels,comments
gh issue create --repo MedAI-Research-Group/MedAI-Pulse-Community --title "<标题>" --body-file <正文文件>
gh issue edit <编号> --repo MedAI-Research-Group/MedAI-Pulse-Community --remove-label "<原状态>" --add-label "<新状态>"
gh issue comment <编号> --repo MedAI-Research-Group/MedAI-Pulse-Community --body "<处理说明>"
gh issue close <编号> --repo MedAI-Research-Group/MedAI-Pulse-Community
```

按[工单分类](triage-labels.md)选择状态。关闭前先说明处理结果。只需补充信息时直接评论。

## 子任务与依赖

- 创建子任务时加 `--parent <父工单号>`。无法使用原生子任务时，在正文首行注明 `Part of #<父工单号>`，并在父工单列出子任务。
- 创建有前置依赖的工单时加 `--blocked-by <前置工单号>`。已有工单用 `gh issue edit <编号> --repo MedAI-Research-Group/MedAI-Pulse-Community --add-blocked-by <前置工单号>`。无法使用原生依赖时，在正文顶部写明 `Blocked by: #<前置工单号>`。
- 用 `gh api repos/MedAI-Research-Group/MedAI-Pulse-Community/issues/<编号> --jq .issue_dependencies_summary.blocked_by` 查询尚未关闭的前置工单数。若使用正文记录依赖，需逐一核实。所有前置工单关闭后才能开始任务。

## Pull requests as a triage surface

**PRs as a request surface: no.**

## 使用 Wayfinder 时

用 `wayfinder:map` 标记总工单，将决策任务关联为子工单，按类型使用 `wayfinder:research`、`wayfinder:prototype`、`wayfinder:grilling` 或 `wayfinder:task`。按总工单中的顺序选择尚未分配且无未完成依赖的开放任务。认领后指派给负责的开发者，完成后在子工单记录结论并关闭，再把结论和链接补到总工单。
