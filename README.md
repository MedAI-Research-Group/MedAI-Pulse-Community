# MedAI Pulse 社区版

独立部署的课题组科研管理平台。使用前请阅读 [安全说明](SECURITY.md)。

平台采用 **React 19 + TypeScript + Vite + Tailwind CSS 4 + shadcn/ui** 前端与 **Python 3.11+ 标准库 + SQLite** 后端，无需第三方 Python 依赖；仓库随附已构建的前端静态产物（`app/index.html` 与 `app/ui/`），常规运行与部署只需 Python。

## 核心功能

- **多课题组与多空间隔离**：支持单教师账号管理多个独立空间（如研究生 / 本科生），按课题组空间严格隔离成员、周报、成果、资源、会议、日程与财务数据；支持自定义课题组名称、6 位入组识别码与轮换、学生自助申请审核及全平台用户名唯一约束。
- **周报任务与导师批阅**：支持固定提交窗口（北京时间每周日 10:00 至周一 15:00）与年度周次管理；未完成任务自动结转、已完成任务校验成果图片；导师保存评语自动流转批阅状态，保留评语与修改重交记录。
- **成果全过程管理**：覆盖论文、专利、软著的列表 / 看板视图、阶段流程图、多轮投稿与返修时间线、材料附件及 Excel 批量导入（详见 [`OUTCOMES.md`](OUTCOMES.md)）。
- **待办、日历与截止提醒**：提供个人待办与教师全组跟进、日历与预约、按北京时间计算的阶梯截止提醒（7 天 / 3 天 / 1 天 / 当天 / 逾期）以及首页统计看板。
- **组内共享资源与会议倒计时**：按项目组织共享资料并支持全课题组或小组级访问范围控制；对接 CCFDDL 公开目录提供会议投稿倒计时，支持手动补充与可见范围控制。
- **财务台账与权限安全**：提供独立的“财务管理”附加身份、报销台账与并发版本冲突保护；具备 HttpOnly 会话 Cookie、CSRF 校验、登录与申请限流、审计日志、静态文件白名单与附件权限控制。

## 快速开始

### 本地运行（Python 3.11+）

Windows PowerShell：

```powershell
$env:ZHIXING_TEACHER_PASSWORD = '请替换为至少12位强密码'
$env:ZHIXING_STUDENT_PASSWORD = '请替换为另一个至少12位强密码'
python app/server.py
```

Linux / macOS：

```bash
export ZHIXING_TEACHER_PASSWORD='请替换为至少12位强密码'
export ZHIXING_STUDENT_PASSWORD='请替换为另一个至少12位强密码'
python3 app/server.py
```

启动后访问 `http://127.0.0.1:8765/`。首次启动会使用上述环境变量创建初始教师 `teacher` 和学生 `student` 账号（两个密码须至少 12 位且互不相同），登录后请立即修改密码；数据库与附件默认保存在仓库根目录的 `data/` 目录下（已被 `.gitignore` 忽略，不随 Git 提交），生产环境建议通过 `ZHIXING_DB_PATH` 与 `ZHIXING_ATTACHMENTS_PATH` 指定独立数据目录。

Windows 本机便捷启动、开机自启与局域网访问请参考 [`WINDOWS.md`](WINDOWS.md)。

### Docker Compose 部署

生产环境请先配置 HTTPS 反向代理并保留 ZHIXING_COOKIE_SECURE=1。仅在本机通过回环地址试用 HTTP 时，可在私有 .env 中将其改为 0。

```bash
cp .env.example .env
# 编辑 .env，配置两个不同的 12 位以上初始密码
docker compose up -d --build
```

### Linux 服务器部署

Ubuntu 22.04/24.04 或 Debian 12 服务器可使用 [`scripts/install.sh`](scripts/install.sh)、[`scripts/update.sh`](scripts/update.sh)、[`scripts/backup.sh`](scripts/backup.sh) 与 [`scripts/restore.sh`](scripts/restore.sh) 完成安装、更新与备份恢复，详见 [`PLATFORM.md`](PLATFORM.md)。

### 平台反馈

老师和学生可以从任意页面右上角的「平台反馈」提交功能建议或 Bug。默认针对整个平台，也可以选择多个模块。支持点击、拖入或粘贴 PNG、JPG、WebP 截图，每次最多 3 张，每张不超过 10 MB。请提前遮挡敏感信息。

「平台管理 → 反馈管理」支持按内容、姓名、账号、类型、模块和状态筛选。管理员可以回复，或将状态改为「待处理」「处理中」「已解决」。提交人通过小铃铛或「平台反馈 → 我的反馈」查看更新。反馈按账号归属，切换工作空间不影响查看。仅提交人和平台管理员能查看内容及截图。服务器数据库备份保留记录，平台下载的备份会排除反馈和截图。

### 腾讯会议组会同步（可选）

在 Linux 服务账号下安装[腾讯会议官方 CLI](https://github.com/TencentCloud/tencentmeeting-cli) 的独立可执行文件（已核验 `@tencentcloud/tmeet@1.1.4`）。将 `ZHIXING_TMEET_BIN` 指向可执行文件的绝对路径。用 `ZHIXING_TMEET_DIR` 指定仅服务账号可读写、位于网站目录和附件目录以外的持久化目录，默认使用服务账号的 `~/.local/state/medai-pulse/tmeet`。重启服务后即可使用。请在受信任网络中操作，生产环境建议启用 HTTPS。

1. 教师在「日程预约 → 腾讯会议」连接个人账号，在腾讯官方页面完成授权，再返回平台。每个教师在不同工作空间的授权相互独立。
2. 按固定会议号或标题关键词选择组会。只有专用账号才建议选「全部已结束会议」，它包括创建和参加的会议。默认仅自己可见，可选择指定小组或全课题组，开启后所选成员能直接阅读导入的纪要。
3. 首次查询近 30 天，之后每 12 小时更新一次，也可以立即同步。每轮最多读取两页历史和两份纪要，剩余内容分批处理。优先读取「回顾」的智能纪要，没有可读正文时读取同一场会议的元宝笔记概览和总结要点。日程详情会标明来源，同一场会议只显示一组纪要。
4. 腾讯会议[调用额度](https://meeting.tencent.com/support/topic/2242/index.html)、处理进度和查看权限会影响结果。平台不代为录制、申请权限或生成纪要。
5. 断开会停止同步、清理本机授权并将现有导入记录收回为仅自己可见。教师可以在详情里移除单次组会，后续同步会跳过该场次。服务器数据库备份保留导入内容，平台可下载的备份会排除腾讯会议记录和连接。授权凭据由 CLI 独立保管，迁移服务器后需重新授权。

## 开发与测试

修改 React 前端源码需要 Node.js 24 LTS（兼容 22.12+）：

```powershell
npm ci --prefix frontend
npm run dev --prefix frontend        # 需先启动本地 Python 服务（127.0.0.1:8765）
npm run typecheck --prefix frontend
npm test --prefix frontend
npm run build --prefix frontend      # 输出到 app/ui/ 并更新 app/index.html
```

后端与兼容层测试（Linux / macOS / CI）：

```bash
python3 -m py_compile app/*.py
for t in tests/test_*.py; do python3 "$t"; done
for t in tests/test_*.cjs; do node "$t"; done
```

推送和 Pull Request 会由 GitHub Actions（[`.github/workflows/tests.yml`](.github/workflows/tests.yml)）自动运行全部 Python 回归测试、兼容层 JS 测试、前端 Vitest 测试以及前端构建产物一致性检查。

## 仓库结构

```text
app/                Python 后端源码与前端静态产物（app/index.html、app/ui/）
frontend/           React 19 + TypeScript + shadcn/ui 前端源码与 Vitest 测试
deploy/             Nginx 反向代理与 systemd 服务配置模板
scripts/            Linux / Windows 安装、启动、更新、备份、恢复与 Excel 导入脚本
tests/              Python 后端回归测试与兼容层 JS 测试
Templates/          历史周报与组会记录 Markdown 模板
.github/            GitHub Actions CI 工作流、Pull Request 模板
```

## 文档索引

- [平台功能、Linux 服务器部署与运维说明](PLATFORM.md)
- [Windows 本机与局域网部署及功能细则](WINDOWS.md)
- [React 前端开发、架构与构建说明](frontend/README.md)
- [成果全过程管理使用指南](OUTCOMES.md)
- [安全规范与漏洞报告](SECURITY.md)
- [开源许可（MIT License）](LICENSE)

## 使用与安全规范

- 仓库仅保留 `main` 作为唯一主分支；日常周报、成果、共享资源、会议倒计时与财务台账均通过平台 Web 端管理。
- 不得提交本地数据库（`zhixing.db*`）、上传附件、运行日志、`.env`、密码、访问令牌、服务器地址或私钥。
- 不得上传可识别患者身份的信息或其他敏感临床数据。
- 修改 `frontend/` 源码后须执行 `npm run build --prefix frontend`，确保 `app/index.html` 与 `app/ui/` 与源码同步并通过 CI 校验。
