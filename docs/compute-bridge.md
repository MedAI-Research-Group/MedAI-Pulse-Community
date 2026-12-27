# Pulse 与算力平台免登联调

在 Linux 上准备两个独立检出目录，确保 PATH 中有 Go 1.25+ 和 python3（Python 3.11+）。在 Pulse 根目录运行，参数指向包含 server/ 和 web/ 的算力仓库根目录。

```sh
python3 scripts/test_compute_bridge.py ../MedAI-Compute
```

脚本在算力仓库的 `server/` 中运行 `TestMedAIPulseSSO/Pulse_HTTP_issuer`，通过 `MEDAI_TEST_PULSE_ISSUER` 指向当前 Pulse 的 `tests/compute_sso_bridge.py`。两端使用临时数据库、回环端口和测试密钥，无需部署服务或提供凭据。

联调检查登录码兑换、重放拒绝、角色权限和停用后的会话失效。只有指定子测试明确通过且 Go 命令成功时才返回 0。跳过、未匹配或执行失败均返回非零。

## #89 双服务验收（#60 A4–A6、C4）

使用包含 Compute `69fb903a1dd95741b732122b89b35f7ba7e9cdc8` 的版本。旧版 Go 测试不支持导入历史记录。隔离 Linux 环境需预装 go.mod 所需工具链和模块缓存，系统时钟晚于北京时间 2026-11-02 00:30。以下命令从 Pulse 根目录运行，两个仓库可分别由归档解压得到。无需真实账号、外部通知配置、容器引擎、GPU 或训练任务。

```sh
export GOMAXPROCS=4 CGO_ENABLED=0 GOPROXY=off GOTOOLCHAIN=local PYTHONDONTWRITEBYTECODE=1
python3 scripts/test_compute_bridge.py ../MedAI-Compute
(
  cd tests
  python3 -m unittest test_report_tasks.WeeklyReportTests.test_compute_weekly_summary
  python3 -m unittest test_compute_sso.ComputeSSOTests.test_report_scope_checks_service_teacher_and_workspace_by_subject test_output_experiments.OutputExperiments test_report_schedule.ScheduleHTTP.test_managers_reopen_a_just_closed_week_for_late_submissions
)
```

周报模块在导入时设置临时库路径，因此分进程执行。双服务测试通过匿名管道请求 Go 测试写入合成历史，没有新增 HTTP 写入入口。预期结果如下。

- 学生先看到空周报。两张虚拟卡各从周日 23:30 使用到周一 00:30，本周共 1 卡时。刷新两次仅有一个成功批次。其他工作区、缺失工作区、过期会话版本和错误密钥不能获得受限数据。
- 普通导师最初无法查看学生明细或导出。管理员授予报表权限后，导师看到 1 卡时、利用率未知和 CSV 中的两个设备。报表授权不允许打开成果回链。另授实验权限再撤销报表权限后，旧报表和 CSV 均被拒绝，回链仍可用。撤销实验权限后，旧链接的打开与下载请求均返回 403。学生解除关联后旧链接失效。这里验证的是 Pulse 回链授权，模型字节校验另见 Compute 测试。
- 补交测试只向本地临时接收端发送一次周报预览请求。收到 503 后仍能在管理员重开的窗口提交手写内容，已批阅周报保持锁定。

| 范围 | 其他可复核用例 | 核对内容 |
| --- | --- | --- |
| A4 | Compute `TestTrainingScalars`、`TestResumeAfterPartialWriteAndReplayedSteps`、`TestExperimentSeries`、`TestExperimentLaunchSnapshot`、`service/checkpoint`、`comparison.spec.js`、`series.spec.js` | 六类指标、断写续读、无 Git、比较、最优方向与同分、损坏和不完整模型、写入时 ENOSPC、校验值、导出与重载 |
| A5 | Compute `TestGPUUsageScope`、`TestTrainingProgressScope`、`TestMentorReservationWindow`、`TestStorageTrend` | 缺样、跨周、方向、失败和重试、取消、七天预约、存储趋势和导出 |
| A6 | Pulse `frontend/src/pages/reports.test.tsx`、`tests/test_output_experiments.py` | 编辑、排除、刷新去重、离线提交和关联隔离 |
| C4 | Compute `TestWorkspaceFiles`、`TestTensorBoardGrantIsolation`、`TestKernelChannelRevoked`、`TestNoticeDelivery`、`TestTrainingNoticeRetry` | 目录边界、会话隔离、受控通知接收端、解绑、退订、重试去重、站内兜底和消息脱敏 |

### 开发验证记录

2026-12-26，Pulse 基线 `46e6e56`，Compute 基线 `2b757f1`。Windows、Go 1.26.8、Python 3.12.14。检查点包通过，写入最后一个字节前注入 ENOSPC 得到预期存储错误。上述 6 个 Pulse HTTP 用例通过。另用本地模拟接收端核对了新增 Pulse 流程。临时接收端和测试数据库已清理，包括首次混合导入测试模块时创建的空库。

双服务 Linux 命令、其余表中用例和浏览器流程仍待集成验证。记录运行时请附两端实际 SHA、工具版本、退出码、失败步骤和临时目录清理结果。未进行实体磁盘耗尽、真实训练进程重启、GPU、客户端或真实飞书投递验证，镜像摘要和真实设备编号不适用。不要将回链、消息脱敏和模拟续读结果当作真实模型下载、全量日志审计或训练恢复证据。
