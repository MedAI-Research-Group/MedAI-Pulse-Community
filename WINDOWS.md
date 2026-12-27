# Windows 本机便捷启动

项目是通过浏览器使用的 Web 应用。以下启动器默认仅监听 `127.0.0.1:8765`，可按下文开启局域网访问；数据库、附件和日志统一保存在仓库的 `data/` 目录，不会提交到 Git。

首次配置（需已安装 Python 3.11+ 和 uv）：

```powershell
uv venv .venv --python 3.12
New-Item -ItemType Directory -Path data -Force | Out-Null
@{
    Teacher = (Get-Credential -UserName teacher -Message '设置教师初始密码，至少12位')
    Student = (Get-Credential -UserName student -Message '设置学生初始密码，至少12位')
} | Export-Clixml -Path data/windows-settings.xml
```

密码通过 Windows DPAPI 加密，仅供当前 Windows 用户在本机读取。初始密码仅用于首次创建数据库，已有账号的密码应在网页中修改。迁移电脑时需要重新生成此配置。

启动并打开浏览器：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/start-windows.ps1
```

停止服务（保留全部数据）：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/stop-windows.ps1
```

关闭浏览器不会停止服务。备份前先停止服务，再复制整个 `data/` 目录。不要删除 `.venv/` 和 `data/`，也不要把真实密码加入仓库。

## Windows 登录后自动启动

完成首次配置后，可以为当前 Windows 用户启用后台自动启动：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/autostart-windows.ps1
```

脚本在当前用户的“启动”文件夹写入 `MedAI Research Group.lnk`。每次登录 Windows 时会隐藏启动后台，不会自动弹出浏览器，沿用已保存的本机或局域网访问模式。电脑关机、注销后服务会停止；尚未登录 Windows 时也不会运行。移动项目文件夹后，应重新运行此脚本更新入口。

关闭自动启动（保留数据，也不会停止当前服务）：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/autostart-windows.ps1 -Disable
```

尚未开启自动启动时，电脑重启后需要手动运行启动器。

## 同一局域网的其他电脑或手机访问

在项目目录运行，开启局域网监听；已有服务会在需要时重启，保留数据库、附件与账号：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/start-windows.ps1 -Lan -NoBrowser
```

模式保存到不提交 Git 的 `data/windows-listen-address.txt`，以后普通启动和登录后自动启动都会沿用。局域网模式监听 `0.0.0.0:8765`。再以管理员身份打开 PowerShell，进入项目目录，配置防火墙：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/configure-windows-lan-firewall.ps1
```

规则只允许服务器 Python 运行时的 TCP 8765 入站，来源限制为 `LocalSubnet`，不关闭 Windows 防火墙。脚本自动识别 Windows 虚拟环境使用的基础 Python 解释器。使用 `ipconfig` 查看连接校园网或路由器的物理网卡 IPv4 地址，例如 `192.168.50.158`；同网络设备在浏览器打开 `http://192.168.50.158:8765/`，按自己的账号登录。不要使用 VPN、代理虚拟网卡地址，也不要在其他设备上输入 `127.0.0.1` 或 `0.0.0.0`。

电脑需保持开机、联网且不休眠。局域网 IP 可能随路由器重新分配而变化；可以在路由器设置 DHCP 地址保留。连接同一 Wi-Fi 仍可能被访客网络、无线客户端隔离或校园网策略阻断，需要网络管理员允许设备互访。此模式使用 HTTP，适用于受信任局域网；公网或正式长期使用请配置 HTTPS。

恢复仅本机访问：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/start-windows.ps1 -LocalOnly -NoBrowser
# 以下防火墙操作同样需要管理员 PowerShell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/configure-windows-lan-firewall.ps1 -Disable
```

## 成员分组与周报筛选

平台默认名称为 MedAI课题组，已部署的课题组名称可在“账号管理 → 课题组设置”中修改。

- 自定义分组：在“成员”页勾选成员，点击“设置分组”，输入组名并保存。相同组名归为同一小组，留空可移出小组；每位成员归属一个小组。也可以在编辑成员时单独设置所属小组。
- 修改组名：先按小组筛选成员，全选后点击“设置分组”，填写新名称即可。
- 周报筛选：可组合选择小组、成员、周次和批阅状态，也能只看未读消息。点击“清空筛选”恢复全部周报。
- 导出筛选结果：周报页的导出只包含当前显示的记录。
- 周报反馈：使用“待批阅 / 已批阅 / 需修改”、导师评语和学生回复，不再提供评分。

分组保存在 SQLite 数据库中，重启服务后会保留。

## 会议倒计时

在左侧“会议倒计时 → 关注会议”中输入会议简称（如 CVPR、MICCAI、BIBM、ICASSP），选择会议年份和投稿节点即可生成倒计时。支持全文投稿、摘要提交、作者答辩和录用通知，同一会议可关注多个轮次和节点。关注列表在本课题组内共享，成员可新增和管理自己添加的关注，教师/管理员管理本组全部关注。

自动日期来自 CCFDDL 的免登录公开 JSON 数据源 `https://ccfddl.com/conference/allconf.json`，源项目为 `https://github.com/ccfddl/ccf-deadlines`；不需要 API Key。它是社区维护的会议目录，页面提供会议官网链接、原始时间及原时区，并换算显示北京时间。数据源可能采用默认截止时刻/时区，临近截稿应核对会议官网。

倒计时每秒更新。打开页面时自动检查公开目录，后台缓存 6 小时；页面保持打开时会定期检查缓存是否过期。“同步公开会议库”可主动刷新（每分钟最多请求一次，避免重复访问上游）。缓存保存在数据库同目录的 `conference-cache.json`，断网时保留最近成功获取的数据和同步时间。未公布或无法确定时区的日期显示待公布/待确认，来源删除节点时保留添加时的快照并提示核对，不自动猜日期或换成下一届会议。

自动处理 AoE（UTC−12）、固定 UTC 偏移及 PT 夏令时；PT 夏令时切换造成不存在或重复的时刻不强行转换。会议日期按源文本展示，不把数据源推算的开幕时刻作为准确倒计时。

未收录的会议可切换“手动设置”，填写会议、年份、截止日期时刻和时区。手动日期由用户维护，自动与手动记录均随关注列表保存在数据库中，常规研究数据备份也包含关注记录。

验证：`.venv\Scripts\python.exe tests/test_conferences.py`、`node tests/test_conferences.cjs`。

## 组内共享资源

原“文献百宝箱”改为“组内共享资源”。先点击“新建项目”，填写自定义名称和说明，例如组会资料、论文阅读、实验工具、课程课件。选择项目后点击“上传共享资源”，填写资源名称、类型、说明，添加文件或在线链接并保存；上传时也可直接新建项目。

支持图片、PDF、Word、Excel、CSV、PowerPoint、TXT、Markdown、Python、Notebook、JSON/YAML 和 ZIP / 7z / RAR 压缩包；每项资源最多 10 个文件，每个文件不超过 25 MB。大文件可填写在线链接。已有文献及其附件、作者、年份、收藏、阅读记录和评论继续保留，尚未分配的内容显示在“未归类”中。

在资源共享范围内，成员可查看、下载、收藏、标记已阅读和发表评论；教师/管理员管理本组全部资源及资源项目，学生管理自己创建的项目和上传的资源。“编辑 / 移动”可调整项目、说明和附件，勾选附件旁的“移除”并保存可解除该资源的文件关联。删除项目仅允许删除空项目，含资源时需先移动资源，避免资料被一并删除。

上传或编辑时可选择“全课题组”或“小组共享”。普通成员只能选择自己所属的小组，未分组时需先由管理员分组；管理员可指定本课题组已有的小组。小组资源及文件仅对该小组成员和教师/管理员开放，列表、搜索结果、目录导出、阅读、收藏、评论和附件下载均检查权限。修改资源共享范围时，附件下载权限同时调整。小组成员身份按固定账号关联，修改个人显示姓名不能改变权限。

项目与资源按课题组隔离。顶部搜索可检索名称、说明、关键词、分享人、旧文献作者及文件名，也可按项目、类型和收藏筛选。“导出资源目录”导出当前筛选内容及项目的 JSON 目录，附件文件仍在平台中；完整迁移请备份数据库和附件目录。

验证：`.venv\Scripts\python.exe tests/test_shared_resources.py`、`node tests/test_shared_resources.cjs`。

## 财务管理与多重身份

账号保留教师或学生的基础身份，同时支持添加“财务管理”身份。例如，同一账号可以同时是“学生 + 财务管理”或“教师 + 财务管理”。在“账号管理 → 对应账号 → 设置身份”中勾选后保存，也可在创建账号时同时添加。教师和平台管理员也需要明确添加此身份才能查看财务页面，未授权账号不显示财务菜单。给其他在线账号更改身份后，对方刷新页面即可更新菜单；后台会在每次请求时检查当前权限，取消身份后原有会话也不能继续读写财务数据。

财务第一版是报销台账，按以下内容管理：

- 报销内容、报销人员、经办人、到账人员、费用类别、所属项目 / 经费来源、报销单号。
- 发起日期、报销提交日期、申请金额、办理状态、实际到账日期、实际到账金额。
- 材料情况与备注 / 退回原因（文本记录），以及系统自动保留的建立和修改记录。

状态包括“材料准备、已提交、审核中、待到账、已到账、退回补充、已取消”。状态用于跟踪实际报销进度；已提交及后续阶段必须补充提交日期和申请金额，已到账还必须补充到账人员、日期和实际金额。金额尚未确认时，可在材料准备阶段留空。

页面支持按状态、费用类别、经办人、到账人员、发起日期范围和关键词筛选，并导出当前结果为 Excel 可打开的 CSV。统计随筛选更新：“申请总额”不包含已取消记录，“已到账金额”使用实际到账金额，“待到账金额”仅统计已提交、审核中、待到账的申请金额，金额未确认的笔数会另行提示。

财务数据按课题组隔离，只有本组具备财务身份的账号可读写；通用 JSON 数据导出和导入不包含财务台账，财务导出需要在财务页面单独操作。完整 SQLite 数据库备份包含财务台账及修改历史。多人同时编辑时，版本检查会阻止覆盖其他人已保存的更改。

更新到此版本时自动新增数据库表及附加身份字段，原有账号不默认获得财务身份。验证：`.venv\Scripts\python.exe tests/test_finance.py`、`node tests/test_finance.cjs`。

## 删除成果

在“成果全过程管理”的列表操作栏或看板卡片点击“删除”，也可在成果详情右上角点击“删除成果”。确认提示会显示成果名称；取消后不修改数据，确认后删除该成果档案及其中的过程记录、待办任务和附件关联。教师/管理员可以删除本课题组的成果，学生仅能删除本人创建的成果，其他课题组的数据不可操作。

删除成功后会更新成果数量和当前列表。页面不提供撤销删除，需要保留材料时请先导出或备份。

## 从 Excel 导入成果

`scripts/import_outputs_xlsx.py` 使用 Python 标准库读取“论文（期刊）”“论文（会议）”“专利”“软著”模板，通过本机教师 API 导入。先启动平台，再执行预览（输入当前教师密码）：

```powershell
.venv\Scripts\python.exe scripts/import_outputs_xlsx.py 'C:\path\成果管理.xlsx' --expected-group 'MedAI课题组'
```

检查预览后，在同一命令末尾加 `--apply` 写入。脚本固定连接 `http://127.0.0.1:8765`，写入前会核对课题组，并将 SQLite 在线备份、原表副本和导入前状态保存到 `data/backups/before-xlsx-import-*`，无需停止服务。教师用户名默认 `teacher`，可通过 `MEDAI_IMPORT_USERNAME` 设置；自动化调用可通过进程环境变量 `MEDAI_IMPORT_PASSWORD` 传入密码。

- 只追加记录。按成果类型、标题、投稿期刊/会议和负责人判断重复，忽略大小写和排版空白。重复导入会跳过已有项，不更新或覆盖已有成果；相同标题的不同投稿会议分别保留。
- 原始工作表、行号和全部非空字段保存在成果说明及过程备注中，原始字段也随档案保存。论文仅有第一作者时会明确注明，完整作者顺序可后续补充。模板没有小组信息，不自动分组或创建成员账号。
- “准备投稿”映射为“待投稿”，“Camera-Ready已提交”映射为“录用”，“已拒稿”映射为“拒稿”。专利“已受理”映射为“受理”，“实质审查中”映射为“审查/补正”；“待提交”暂归“材料撰写”，下一步为确认材料并提交，保留原始状态。
- 日期保留原始含义，“审稿结果时间”“专利受理时间”不会转成下一步截止日期或申请日期。缺少日期的成果不推定归属年份，原表没有的附件和历史进展不补造。未知状态、有数据的未知工作表或缺少标题/姓名会阻止写入，避免静默遗漏。
- 导入后校验新增记录的完整内容、总数及原有记录；检查报告保存在同一备份目录。原始表格、数据库、备份和研究数据均不提交 Git。

验证导入规则：`.venv\Scripts\python.exe tests/test_output_xlsx_import.py`。


## React 前端更新

仓库已包含编译后的 `app/ui/`，日常启动仍使用现有 Python 环境和启动脚本。数据库和附件目录无需变动。
如需修改 `frontend/src/` 中的页面，在开发电脑安装 Node.js 24 LTS，然后运行：

```powershell
npm ci --prefix frontend
npm test --prefix frontend
npm run build --prefix frontend
```

构建成功后浏览器强制刷新。复制到其他机器时须包含 `app/index.html` 和整个 `app/ui/` 目录，勿只复制页面入口文件。
