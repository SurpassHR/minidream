# AGENTS.md — 开发备忘

## 前端多语言（i18n）

- 方案：`i18next` + `react-i18next`（web 依赖），资源文件在 `web/src/i18n/`：`zh.ts` 是全部 UI 文案的唯一来源，`en.ts` 用 `DeepStringify<typeof zh>` 在编译期强制结构一致；`i18next.d.ts` 通过 `CustomTypeOptions` 让 `t()` 的 key 类型安全（写错 key 直接 tsc 报错）。
- 初始化在 `web/src/i18n/index.ts`，由 `web/src/main.tsx` 引入；语言默认跟随浏览器（`zh*` → zh），`localStorage['app.language']` 持久化，切换时同步 `<html lang>`。
- 切换入口：侧边导航栏（Rail）底部的 `中/EN` 按钮（`.rail-lang`），调 `i18n.changeLanguage`。
- 组件内用 `useTranslation()` 的 `t`；模块级工具函数（如 `routeIntentLabel`）用 `import i18n from '../i18n'` 的 `i18n.t`。插值用 `{{var}}`，数字格式化用 `i18n.language` 作为 `Intl` locale。
- 服务端数据（Agent 回复、任务 stage 名、插件名/描述、API error）作为数据不翻译；服务端 `generate-data` 契约未动，rail 导航文案在前端按 `item.id` 翻译（`nav.*`），`智能` 比例值保持原始值仅展示时翻译。新增 UI 文案时同步补 `zh.ts` + `en.ts`，别写死在组件里。

- 配置文件：`server/data/settings.json`（结构 `{ comfyui: { baseUrl: string } }`）
- 持久化模块：`server/src/settings.ts`，照搬 v1 会话存储的原子写方案（tmp + rename）
- 启动时从文件恢复 `COMFYUI_BASE_URL`，环境变量仍可覆盖
- `POST /api/settings/comfyui` 同时写文件 + 更新内存 + 清缓存 + 健康检查
- 不要使用 localhost 作为存储配置的手段

## 验证隔离（沙箱运行）

- 运行中的应用把项目文件当作数据库：插件清单在 `server/data/workflow-plugins/`，Skill/response 在 `.pi/skills/`，节点位置会写回 `server/workflows/*.json`，设置/会话在 `server/data/`。**禁止用浏览器（Playwright）对着真实 dev server 点保存/生成后，再用 `git checkout` 整文件还原**——那会丢掉用户提交之外的配置（曾因此反复回退用户配置）。
- 需要浏览器验证保存/生成流程时，用沙箱根目录起一个隔离的 dev server，验证产物只落在沙箱里：
  - `MINIDREAM_DATA_ROOT=/tmp/minidream-sandbox/data`（settings/tasks/sessions/drafts/插件 manifest）
  - `MINIDREAM_SKILLS_ROOT=/tmp/minidream-sandbox/skills`（SKILL.md / response.json）
  - `MINIDREAM_BUNDLED_WORKFLOWS=/tmp/minidream-sandbox/workflows`（内置工作流源 JSON 与节点位置写入；需先把 `server/workflows/` 拷过去）
  - 路径解析集中在 `server/src/paths.ts`（`resolveRuntimeRoot`），未设置环境变量时与旧行为完全一致。
- 起沙箱的具体命令（后端 `PORT` 环境变量、前端 `API_PROXY_TARGET` 覆盖 vite proxy，见 `web/vite.config.ts`）：
  ```bash
  rm -rf /tmp/minidream-sandbox && mkdir -p /tmp/minidream-sandbox
  cp -r server/workflows /tmp/minidream-sandbox/workflows
  cp -r server/data /tmp/minidream-sandbox/data
  cp -r .pi/skills /tmp/minidream-sandbox/skills
  PORT=4778 MINIDREAM_DATA_ROOT=/tmp/minidream-sandbox/data \
    MINIDREAM_SKILLS_ROOT=/tmp/minidream-sandbox/skills \
    MINIDREAM_BUNDLED_WORKFLOWS=/tmp/minidream-sandbox/workflows \
    pnpm --filter server exec tsx src/index.ts   # 沙箱后端 :4778
  API_PROXY_TARGET=http://127.0.0.1:4778 pnpm --filter web exec vite --port 5174   # 沙箱前端 :5174
  # Playwright 连 http://localhost:5174 做验证；验证完直接删 /tmp/minidream-sandbox
  ```
- **默认只用沙箱验证，绝不连用户正在运行的真实 dev server（5173/4777）做保存/生成类验证**；万一必须碰真实文件：先按字节备份，验证后 diff 还原，绝不整文件回滚。

## Director-Copilot Skill 维护

- 项目专属 Agent 约束文件：`.pi/skills/director-copilot/SKILL.md`，由 `server/src/agent/bridge.ts` 通过 `--skill` 注入每次对话
- 它约束 Agent 的意图判断、工作流选择、参数回答、MCP 工具用法与回复规范，是工作台对外的“行为协议”
- **内部协议变更时必须即时同步该 skill**，包括但不限于：
  - MCP 工具增减或入参/返回值结构变化（`workflow.list`、`generation.submit` 等）
  - 工作流插件/映射契约变化（params/inputs/outputs、`llm` 字段、combo 配置归属等）
  - 路由规则变化（如参考图 + 放大意图确定性路由到 SeedVR2）
  - 提示词注入/对话历史机制变化（虚构历史、会话素材 `@imageN`/`@videoN` 命名等）
  - 插件 Skill 回复协议变化（`response.thinking`、`response.prompt`、`response.route`、`response.result` 及其结构化事件过滤）
- 系统提示词（`server/src/index.ts` 的 `agentSystemPrompt`）只保留无法归入 skill 的运行时行为，并引用 skill；不要在两侧重复堆叠同一规则

## 工作流插件 Skill 自动生成

- 每个工作流插件（内置+导入）自动生成 `.pi/skills/<plugin-id>/SKILL.md`（`server/src/workflow-skill.ts`），内容为可控制参数（默认值/范围/选项/applyTo 联动）、输入输出与使用规则，过滤口径与 `workflow.list` 一致（`!hidden && llm !== false`）。
- 生成时机：启动幂等补齐、插件导入时补齐、删除插件时删除；保存 manifest 只更新插件契约，作为后续 Skill 生成的上下文，不自动改写 Skill；`GET /api/plugins/:id/skill` 预览、`POST /api/plugins/:id/skill/regenerate` 强制重写。
- MCP `workflow.skill` 按需返回某插件的详细 skill，优先使用 `.pi/skills/<plugin-id>/SKILL.md` 当前自定义版本，缺失时回退自动生成；`workflow.list` 保持精简摘要（两级结构）。
- 插件 Skill 只描述插件上下文，不再生成 `response` frontmatter 或 `## 回复协议`；机器协议唯一位于 `.pi/skills/<plugin-id>/response.json`，由回复协议编辑器维护。读取旧版 Skill 时仍兼容解析其 `response` frontmatter。
- `response.json` 使用 `version: 1`，每个回复块独立配置 `container`（`text|collapsible`）和 `format`（`plain|markdown|code`），因此支持可折叠代码块；还配置 `submit|complete|always` 时机和受限占位符。
- 占位符只允许可见输入、`llm !== false` 参数及脱敏的 `generation/route/result/assistant` 字段；禁止 `tool/mcp/task/node`、路径、URL、任务 ID 和原始对象。
- generation.submit 确认最终 workflowId 后，后端按有效 `response.json` 渲染 `agent:response_block`；没有独立协议时回退旧版 thinking/prompt/route 事件。图像/视频产物始终在气泡外展示。
- 插件导入、manifest 保存和启动补齐缺失 response.json，但不覆盖有效自定义协议；删除插件同步删除。
- 导演 Agent 启动参数含 `--no-context-files`：全局/项目 AGENTS.md 不再注入，知识来源仅 director-copilot skill + `--append-system-prompt` + MCP 工具。
- 插件参数契约变更（params/inputs/llm 标记等）会经生成器自动反映到 skill，无需手工同步；但 MCP 工具契约变化仍须按上节同步 director-copilot skill。
- Skill 视图（映射弹窗第三个 tab）可编辑保存（`PUT /api/plugins/:id/skill`）、用 `plugin-creator` 重新生成（`POST /api/plugins/:id/skill/generate`）、或回退自动版（`POST .../skill/regenerate`）。Skill 编辑器下方提供对话调整区（`POST /api/plugins/:id/skill/chat`），上下文包含当前 widget 契约、Skill 和最近对话；返回的新 Skill 只更新前端预览，必须点击保存才落盘。
- LLM 生成/手工编辑的 skill 属于自定义版本：导入与启动只做 `syncPluginSkill`（缺失或自动版才重写）；manifest 保存不自动生成或同步 Skill，只为显式 Skill 生成提供最新上下文，不会覆盖自定义内容。
- `plugin-creator`（`.pi/skills/plugin-creator/SKILL.md`）是项目级 skill：由 `runPluginSkillCreator`（`server/src/agent/bridge.ts`）以无工具 pi 子进程加载，接收插件 manifest JSON 产出 SKILL.md；它约束生成内容只含 `!hidden && llm !== false` 参数、保留用户 description，并禁止输出 `response` frontmatter 与 `## 回复协议`。修改它的生成规则时同步更新 `serializeSpecForSkillCreator` 的入参结构和格式校验。

## 组件化开发要求

- **先复用，再新增**：实现界面前先搜索 `web/src/components/` 是否已有通用组件（如 `MediaCard`、`MediaFilterBar`、`ImageLightbox`、`Button`）。同类交互和同一类信息卡片必须复用同一个组件，禁止按页面复制一份相似组件。
- **差异通过 props 表达**：不同页面的差异（按钮、筛选、操作回调、标签文案）用 props/slot/children 配置，不在新页面重新拼一份相同 DOM 和 CSS。
- **样式与组件绑定**：通用组件的样式类名放在 `theme.css`，页面私有布局只写页面容器布局；不要为每个页面新造一套卡片/按钮/筛选样式。
- **抽公共逻辑**：日期/体积格式化、媒体类型解析、筛选/计数等重复逻辑抽成函数或 hook；发现两处以上重复就立即抽离，不在各页面各写一份。
- **改动通用组件要回归所有使用方**：修改 `MediaCard`、`MediaFilterBar`、`ImageLightbox` 等共享组件后，检查所有引用页面（至少资产页、草稿页、对话页）是否一致正常。
- **保持小而完整**：组件文件只负责自己的渲染与交互，避免在页面组件里堆叠大段可复用的 JSX 片段和复制粘贴代码。
