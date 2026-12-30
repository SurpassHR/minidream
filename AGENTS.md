# AGENTS.md — 开发备忘

## 模型网关（comfy-gateway）

- 项目内的 ComfyUI 原生客户端、本地工作流 JSON、工作流插件/映射/提供商管理已移除；生成与模型能力全部来自本地 `comfy-gateway`。
- 执行层走原生 `/api/v1`：`GET /api/v1/workflows`（模型与 inputs 定义）、`POST /api/v1/tasks`、`GET /api/v1/tasks/{id}/events`（SSE 进度）、`POST /api/v1/tasks/{id}/cancel`、`GET /files/{name}`（产物下载）。`/v1/*` 仅作为外部 OpenAI 兼容层，本项目未使用（无视频生成且为同步调用）。
- 配置：`server/data/settings.json` 结构 `{ gateway: { baseUrl: string, apiKey?: string } }`；默认 `http://127.0.0.1:8788`，环境变量 `GATEWAY_BASE_URL` / `GATEWAY_API_KEY` 可覆盖。持久化在 `server/src/settings.ts`（原子写 tmp + rename）。
- 网关文档：`{gateway.baseUrl}/docs`（默认 `http://127.0.0.1:8788/docs`，无需 API Key），返回 Markdown 文档索引；子文档 `/docs/api.md`（API 调用指南）、`/docs/loras.md`（LoRA 覆盖与注释）、`/docs/scheduler.md`（Strata 与显存调度）。查阅接口细节或 LoRA 覆盖规则时直接读取这些端点。
- 客户端：`server/src/gateway.ts`（鉴权、超时、错误解析、SSE、产物下载）。
- 模型目录：`server/src/workflow.ts` 拉取并缓存 `/api/v1/workflows`，转换为前端/MCP 的 `WorkflowSpec` 契约（file 输入 → `WorkflowInput` image/video，string → text，数值/枚举 → `WorkflowParam`，`defaults` 参与默认值）。
- 任务执行：`server/src/tasks/queue.ts` 的 `executeGatewayTask` 合并默认值/显式参数/提示词/比例分辨率/种子，参考素材转 data URL 按模型 file 输入槽位放进 `files`，创建网关任务并订阅 SSE（同时每 3 秒轮询网关任务状态兜底），输出下载后落本地草稿（`/api/drafts/:id/file`）。服务重启后 `recoverPersistedTasks` 会用已保存的 `gatewayTaskId` 主动同步网关终态、拉取产物并更新任务与画布节点，避免任务卡在生成中。
- 聊天参考素材落地在 `<DATA_ROOT>/chat-media/`，经 `/api/chat-media/:name` 访问；TaskQueue 解析 Agent 传入的文件名、`@imageN`/`@videoN` 与会话素材。
- 设置接口：`GET /api/settings`、`POST /api/settings/gateway`；状态与模型刷新：`GET /api/gateway/status`、`POST /api/gateway/models/refresh`；模型列表：`GET /api/workflows`。
- 不要再引入 ComfyUI 直连、本地工作流 JSON、provider/workflow-plugin/store/mapping 等旧体系。

## 验证隔离（沙箱运行）

- 运行中的应用把项目文件当作数据库：草稿/任务/会话/设置/画布在 `server/data/`。**禁止用浏览器（Playwright）对着真实 dev server 点保存/生成后，再用 `git checkout` 整文件还原**。
- 需要验证保存/生成流程时，用沙箱根目录起隔离的 dev server：
  - `MINIDREAM_DATA_ROOT=/tmp/minidream-sandbox/data`
  - `MINIDREAM_SKILLS_ROOT=/tmp/minidream-sandbox/skills`
  - （`MINIDREAM_BUNDLED_WORKFLOWS` 已不再使用）
- 起沙箱命令：
  ```bash
  rm -rf /tmp/minidream-sandbox && mkdir -p /tmp/minidream-sandbox/data /tmp/minidream-sandbox/skills
  PORT=4778 MINIDREAM_DATA_ROOT=/tmp/minidream-sandbox/data \
    MINIDREAM_SKILLS_ROOT=/tmp/minidream-sandbox/skills \
    pnpm --filter server exec tsx src/index.ts
  API_PROXY_TARGET=http://127.0.0.1:4778 pnpm --filter web exec vite --port 5174
  ```
- 验证完删除 `/tmp/minidream-sandbox`。默认只用沙箱验证，不连用户真实 dev server（5173/4777）做保存/生成类验证。

## Agent / MCP / Skill

- 项目级行为协议：`.pi/skills/director-copilot/SKILL.md`。由于主对话 Pi 沙箱禁用宿主 `read`/`bash`，`server/src/agent/bridge.ts` 会将 `director-copilot/SKILL.md` 正文与其余全局 Skill 索引直接注入 `--append-system-prompt`，Agent 通过只读 MCP 工具 `skill.list` / `skill.read`（限定在 `SKILLS_ROOT` 内）按需读取 `short-video-script`、`moody-h3-prompt-writing` 及其 `references/*.md` 和自定义 Skill。
- MCP 工具（`server/src/mcp/server.ts`）：`skill.list` / `skill.read`（全局创作 Skill 只读访问）、`workflow.list` / `workflow.form`（网关结构化输入表单 + `submissionTemplate`，`server/src/workflow-form.ts` 统一校验）/ `workflow.skill`（仅单个模型的参数与提示词契约）、`generation.submit/status/cancel`、`canvas.*`（含 `canvas.image_view` 图片复核、`canvas.video_info` / `canvas.video_frame` 视频节点探测与抽帧、`custom` 插件节点创建/连线/运行，及 `server/src/canvas-gates.ts` 阶段/连线/运行闸门校验与告警）、`gateway.status`、`gateway.models.refresh`。旧的 `provider.*`、`model.*`、`provider-model-onboarding` 已移除。
- 画布自定义节点：节点插件放在 `server/custom_nodes/<目录>/`（`manifest.json` 描述输入/字段/输出与本地化文案，`index.ts` 默认导出执行函数，上下文含 `extractVideoFrame` 与 `saveImage`）；`server/src/canvas-nodes.ts` 自动发现并在 `GET /api/canvas-node-plugins` 返回清单，前端按清单动态渲染节点卡片/工具栏/快速添加/等线，无需为新节点改前端代码。当前内置示例 `server/custom_nodes/video-frame`。
- 画布导入会话素材：`canvas.add_nodes` 支持 `kind: "image" | "video"`，通过 `source` / `assetName` 引用会话素材（如 `image6`）、素材文件名、`/api/chat-media/…` 或 `/api/drafts/…`，服务端解析为真实媒体节点后可用 `canvas.connect` 接入工作流。
- 生成器输出节点：每个 generator 只有一个 image/video 输出节点，后续生成结果以 `takes[]` 追加到同一节点，`activeTakeId` 标记当前输出并同步到节点 `url`/`assetId`；前端可左右切换或平铺选择 Take，`POST /api/canvases/:id/nodes/:nodeId/active-take` 切换，下游连线始终使用当前 Take。
- 结构化输出与错误日志：生成轮次激活 `structuredGenerationResponseProtocol`（`server/src/workflow-response.ts`），前端按固定结构化块呈现模型/提示词/表单参数/状态与气泡外产物，压制 LLM 自由散文发挥；所有表单校验、MCP、网关与任务失败统一脱敏落盘到 `<DATA_ROOT>/error-logs.jsonl`（`server/src/error-log.ts`，API：`GET /api/logs/errors`、`DELETE /api/logs/errors`）。排查问题直接看错误日志，不要分析 LLM 对话内容。
- 内部协议（MCP 工具增减、入参/返回结构、模型输入契约、回复策略）变化时必须同步更新 `director-copilot` skill。
- 全局 skill 在 `.pi/skills/`（builtin 仅 `director-copilot`），经 `global-skills.ts` 管理。

## 前端多语言（i18n）

- `web/src/i18n/zh.ts` 是全部 UI 文案唯一来源，`en.ts` 用 `DeepStringify<typeof zh>` 编译期强制结构一致；`i18next.d.ts` 让 `t()` key 类型安全。
- 初始化在 `web/src/i18n/index.ts`，`main.tsx` 引入；默认跟随浏览器，`localStorage['app.language']` 持久化。
- 新增 UI 文案同步补 `zh.ts` + `en.ts`。服务端数据（Agent 回复、模型 label/description、API error）作为数据不翻译。

## 前端组件化要求

- **先复用，再新增**：先搜索 `web/src/components/` 的通用组件（`MediaCard`、`MediaFilterBar`、`ImageLightbox`、`Button` 等），同类交互必须复用。
- 差异用 props/slot/children 表达；通用组件样式类放在 `theme.css`，页面只写布局。
- 修改共享组件后回归所有使用方（资产页、草稿页、对话页）。
- 生成参数面板由模型 `WorkflowSpec.inputs/params` 与 `capabilities` 动态驱动，不要写死模型名或参数。
