# MedAI React 工作空间

React 19 + TypeScript + Vite + Tailwind CSS 4，使用 shadcn/ui、Radix UI、Lucide 和 Recharts。设计与部分组件基于 Sat Naing 的 Shadcn Admin（MIT）。

## 开发与构建

使用 Node.js 24 LTS（兼容 Node.js 22.12+）。在仓库根目录执行：

```powershell
npm ci --prefix frontend
npm run dev --prefix frontend
```

先启动现有 Python 服务（127.0.0.1:8765），开发服务会代理 `/api` 和实验室图标。直接访问 Vite 输出的 `/ui/` 地址。

```powershell
npm run typecheck --prefix frontend
npm test --prefix frontend
npm run build --prefix frontend
```

构建会把静态文件发布到 `app/ui/`，并更新 `app/index.html`。构建结果随源码提交，普通 Windows / Docker / Linux 安装仍只需 Python，不需要在运行服务器上启动 Node。部署复制完整 `app/` 后刷新即可；保持已有 `data/` 和附件目录。

## 结构与边界

- `src/components/ui/`：shadcn/ui 基础组件；`shared.tsx`：表格、表单、选择器、附件、确认框和状态。
- `src/pages/`：首页、周报、成果、资源、会议、财务、待办、日历、账号及设置，均由 React 渲染。
- `src/lib/api.ts`：同源 Cookie 与 CSRF 接口客户端。权限、提交时间、周次、附件访问和财务版本仍由 Python 服务器验证。
- `src/lib/types.ts`：用户、周报、附件与工作空间的接口类型；`workspace.tsx`：登录、数据刷新、主题及页面状态。
- `src/styles.css`：统一的颜色、密度、字体、布局、焦点反馈和减少动态效果规则。

默认首页只加载新前端。原有 `app/legacy.html` 和旧模块保留用于故障回退与旧测试，不参与新前端运行。

哈希资源采用按页加载，图表按需加载。构建保留此前哈希文件，使已打开的页面在更新期间仍能加载原版本模块；不要在使用中的部署中清空 `app/ui/assets/`。

## 验证

`npm test` 覆盖下拉选择及键盘操作、表格排序分页、文件预览移除、CSRF 和登录过期处理。后端原有 Python 测试继续运行。实际浏览器验证需包含教师与学生身份、周报图片提交与批阅、成果阶段记录、资源范围、财务身份、明暗主题和窄屏侧栏。

空间切换由 `components/workspace-switcher.tsx` 和 `lib/workspace.tsx` 管理。`api.ts` 为每个请求附加 `X-Workspace-ID`，后端只接受已授权的空间。选择保存在按账号区分的 `sessionStorage`，各标签页独立；切换时递增请求版本，丢弃旧空间的刷新结果。原有账号的主空间不变。

新增测试覆盖记住空间、权限撤销后回退、旧空间迟到的请求、附件 URL 与请求空间绑定。后端 `tests/test_workspaces.py` 使用临时数据库和真实 HTTP 会话，验证创建、隔离、跨空间拒绝、两个标签页、财务、待办和学生访问限制。
