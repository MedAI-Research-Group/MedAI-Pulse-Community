# 科研成果关联实验（#85，#89 联调）

成果详情的「关联实验」按已结束的批次选择，实验编号按 #75 分组。一个成果最多关联 50 个批次。Pulse 只持久化成果、原工作区、原所有者和批次 UUID 的关联及随机链接编号。删除成果时级联删除。升级由 init_db 新建 output_experiments 表，回退可保留该表。备份应包含此表。普通成果详情、编辑和导出均不依赖 Compute。

## Pulse

对 /api/outputs/{成果 id}/experiments 发送带会话、CSRF 和 X-Workspace-ID 的 JSON POST。请求 action 可取以下值。

- choices 返回 items，传 before 为上一页最后的 cursor 可取更早批次。只有成果编辑者能为所有者挑选实验。
- link 传 runs UUID 数组，提交时重新核验所有批次并去重。unlink 传 id 解除单条链接，可离线操作。成功返回 ok 为 true。
- list 返回 items，每项带关联 id。不可用项只向编辑者返回 id 供解除。
- open 和 download 只接受已关联的 id，分别实时请求摘要。成功直接返回 run、experimentId、status 和 finishedAt。前端将 download 响应保存为 JSON。回链在详情内打开受控摘要，不提供原始文件或模型地址。

## Compute 内部接口

对 ZHIXING_COMPUTE_INTERNAL_URL 下的 /base/sso/output-experiments 发送 JSON POST，使用与 sync-user 相同的 X-MedAI-SSO-Secret。请求上限 4096 字节，禁止跟随跳转。示例请求如下。

~~~json
{"viewer":"medai-pulse:user:42","owner":"medai-pulse:user:21","viewerVersion":1,"ownerVersion":3,"workspace":"7","runs":["ddaaa5cf-536f-40c0-ad11-60cdb8992ebe"]}
~~~

省略 runs 列出最近 50 个已结束批次，可传整数 before。成功返回 code 为 0，data 是数组。每项包含 run UUID、experimentId（64 位小写十六进制）、status、finishedAt（RFC 3339）和分页用 cursor。请求无效返回 400，授权不匹配返回 403，缺失或异工作区批次不返回。Pulse 仅接受 32 KiB 以内响应。

用已同步的成员和导师，在同一工作区为成员准备有 #81 启动快照的两个已结束批次。先仅授予 GPU 报表权限，导师不得查看摘要。单独授予 ExperimentGrant 后验证查看和下载。撤销后重用原 id 应被拒绝。再验证清理批次、切换空间、关闭算力服务和离线解除。无工作区快照的历史批次不可补推归属。
