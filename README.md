<p align="right"><a href="README.en.md">English</a> · 简体中文</p>

<div align="center">

# 🎨 Minidream

**对话式生成 Agent —— 站在 MiniMax 巨人肩膀上开源**

**Minidream** 的名字，是 *Mini* 与 *Dream* 的合体：*Mini* 取自 **MiniMax**——我们站在这个巨人开源的肩膀上（MiniMax H3 等模型生态就是它的生成底座）；*Dream* 则致敬 **Seedream** 式「对话即生成」的愿景——像聊天一样，把想法自然地说成一张图、一段视频。

这是一个本地优先、开源免费的一站式 AI 创作平台：**前端对话 / 工作流画布 + 本地 Agent（pi）+ comfy-gateway 模型调度**。你不需要学习 ComfyUI 节点图，只要像聊天一样说出想法，或 `@` 一张参考图，Agent 会自动读取网关模型能力、生成结构化表单、提交生成任务、观察结果并把产物沉淀为会话素材与浏览器草稿；需要精细控制时，也可以直接在工作流画布上编排生成节点、调节 LoRA、连线和组装短视频成片。

<a href='https://ko-fi.com/Q3L225HIJW' target='_blank'><img height='36' style='border:0px;height:36px;' src='https://storage.ko-fi.com/cdn/kofi6.png?v=6' border='0' alt='Buy Me a Coffee at ko-fi.com' /></a>

</div>

## ✨ 核心特性

- **🧑‍🎨 对话式创作 Agent（Director Copilot）**：后端通过 `pi` CLI 子进程驱动，注入 `director-copilot` 项目 Skill，并挂载 Minidream MCP Server；Agent 通过工具查询模型、读取表单与 Skill、提交任务，全程结构化事件流反馈。
- **🔌 动态模型目录（comfy-gateway）**：不再维护本地工作流 JSON / 插件映射。模型输入、参数、可选值、LoRA 行配置全部来自本地 `comfy-gateway` 的 `GET /api/v1/workflows`，新增模型或字段只需在网关侧暴露即可自动出现在表单与画布中。
- **🧩 结构化表单与校验**：`workflow.form` 返回完整字段、必填项、类型、范围、枚举选项与 `submissionTemplate`；服务端统一校验并归一化 `formValues` / `files`，支持 LoRA 覆盖（`lora_overrides`）。
- **🎛️ LoRA 动态调节**：网关暴露的每个 LoRA 加载器与行（`node / row / name / strength / enabled`）会出现在表单、模型 Skill 与画布参数面板中；支持对话框直接调整，也支持画布节点独立覆盖权重并对比出图。
- **👁️ 视觉理解**：用户上传的参考图与当前画布中的生成图片会作为真实视觉附件随消息传给支持图片输入的 Agent 模型；Agent 可以直接比较生成结果、分析画面内容并给出具体的迭代建议。
- **🗂️ 工作流画布**：无限画布节点编辑与连线，包含剧本便签、生成器、图片 / 视频资产节点；支持拖拽、对齐吸附、撤销重做、节点内滚动参数区与 LoRA 折叠展开；Agent 可通过 `canvas.*` 工具创建节点、更新参数、连线和执行节点。
- **🎬 短视频分屏工作流**：右侧分屏提供「工作流画布 / 成品组装 / 会话素材」三个标签，支持 `concept → script → asset → video → assembly` 五阶段推进；成片组装页可选择 Take、调整镜头顺序、连播预览并导出 MP4。
- **🖼️ 会话素材与草稿**：`@imageN` / `@videoN` 引用会话素材用于图生图、图生视频或放大；产物自动进入草稿与资产库，支持本地存储、预览、删除与在文件管理器中定位。
- **📊 结构化回复与可观测性**：模型回复遵循插件回复协议（`responseBlocks` / `response.json`），工具调用与思考轨迹以折叠块呈现；表单校验、MCP、网关与任务错误统一写入 `error-logs.jsonl`。
- **⚙️ 完整设置面板**：网关地址 / API Key、Agent 模型与思考强度、提示词系统与模型默认词、全局 Skill、产物存储目录，持久化到 `settings.json`（原子写）。

## 📸 界面预览

| 主页 · 创作工作台 | 对话生成 · 结构化结果与会话素材 |
|---|---|
| ![主页](docs/screenshots/home.png) | ![对话生成](docs/screenshots/generate1.png) |
| 工作流画布 · 节点编排与结果节点 | 设置面板 · 模型网关与已暴露模型 |
| ![工作流画布](docs/screenshots/generate2.png) | ![设置](docs/screenshots/settings.png) |

## 🧱 技术栈

| 层 | 技术 |
|---|---|
| 前端 | React 18 · Vite 6 · TypeScript 5.7 · i18next |
| 后端 | Node.js · Express 4 · TypeScript（`tsx` 运行） |
| Agent | [pi-coding-agent](https://github.com/earendil-works/pi-coding-agent)（CLI 子进程 + Skill + MCP） |
| 模型调度 | 本地 `comfy-gateway`（原生 `/api/v1`：workflow 目录、任务、SSE 进度、产物） |
| 测试 | Vitest（server）· tsc + vite build（web） |

## 🚀 快速开始

### 环境要求

- **Node.js ≥ 22**
- **pnpm ≥ 9**
- **本地 comfy-gateway** 已启动（默认 `http://127.0.0.1:8788`，已暴露至少一个可用工作流）
- **pi CLI** 已安装并配置模型（服务端通过 `pi --list-models` 读取可用模型，在设置面板选择）

### 安装与运行

```bash
# 1. 安装依赖
pnpm install

# 2. 启动（同时拉起 server 与 web）
pnpm dev
```

- 前端：<http://127.0.0.1:5173>（Vite，自动代理 `/api`）
- 后端：<http://127.0.0.1:4777>

生产构建：

```bash
pnpm build   # 前端类型检查 + Vite 构建
pnpm start   # 仅启动 server
```

### 配置模型网关

在 **设置 → 模型网关** 中填写网关地址与 API Key（仅在网关开启鉴权时需要），保存后会持久化到 `server/data/settings.json` 的 `gateway` 字段，并自动刷新模型目录。

```json
{
  "gateway": {
    "baseUrl": "http://127.0.0.1:8788",
    "apiKey": "可选"
  }
}
```

也可用环境变量覆盖：

```bash
GATEWAY_BASE_URL=http://127.0.0.1:8788 GATEWAY_API_KEY=your-key pnpm dev
```

网关接口与 LoRA 规则文档：`http://127.0.0.1:8788/docs`（无需 API Key，包含 `/docs/api.md`、`/docs/loras.md`、`/docs/scheduler.md`）。

> 本项目默认只连接本地 / 自托管 comfy-gateway；项目内不再维护 ComfyUI 直连客户端或工作流插件映射。

## 🤖 Agent 与 MCP

对话时后端以子进程启动 `pi`，注入 `director-copilot` Skill（`.pi/skills/director-copilot/SKILL.md`），并通过隔离的 agent 目录挂载 Minidream MCP Server；宿主开发工具（bash/read/edit 等）被禁用，只保留 MCP 工具与项目 Skill。

| MCP 工具 | 作用 |
|---|---|
| `workflow.list` | 列出网关暴露的模型摘要（输入类型、必填参数、LoRA 加载器等） |
| `workflow.form` | 获取模型结构化输入表单（字段、枚举、范围、`loraGroups`、`submissionTemplate`） |
| `workflow.skill` | 获取某个模型的 Skill 说明（提示词规范、参数说明、LoRA 说明） |
| `generation.submit` | 按结构化表单提交生成任务（支持 `formValues` / `files` / `lora_overrides`） |
| `generation.status` / `generation.cancel` | 查询或取消任务（设置可关闭状态轮询，进度默认走 SSE） |
| `canvas.list` / `canvas.get` / `canvas.create` / `canvas.set_stage` | 查看、创建与切换画布阶段 |
| `canvas.add_nodes` / `canvas.update_nodes` / `canvas.delete_nodes` | 增删改文本便签与生成器节点（含参数、文本输入、LoRA 覆盖） |
| `canvas.connect` / `canvas.disconnect` | 连接或断开真实资产到生成器参考槽位 |
| `canvas.run_node` | 触发画布生成器节点执行（自动合并参数与 LoRA 覆盖后提交网关） |
| `gateway.status` / `gateway.models.refresh` | 查看网关连接状态、刷新模型目录 |

**输入链路**：

- 用户消息、会话上下文、当前绑定画布状态会组装进 Agent 输入；
- 用户上传的参考图与画布中的图片节点会通过 Pi 的 `@file` 附件机制作为真实图像传入支持视觉的模型；
- `@imageN` / `@videoN` 标签由 MCP / 任务队列按会话素材与聊天媒体目录解析为真实文件，再按模型槽位传入网关。

## 🖥️ 工作流画布与短视频

### 画布节点

- **文本便签**：分镜、风格笔记、剧本段落。
- **生成器节点**：绑定网关模型，支持提示词、参考素材槽位、参数、LoRA 权重与开关；参数区域有最大高度并在节点内滚动。
- **图片 / 视频资产节点**：手动画布资产、拖入文件或任务生成产物；可作为下游生成器的参考输入。
- **自动排布与结果回写**：Agent 创建同列节点时按最大节点高度 + 间距排布；任务完成后自动在画布生成结果节点并建立 output 连线。

### 分屏与五阶段流程

生成页右侧分屏与当前会话绑定的画布同步：

1. **concept**：构思定调（题材、画幅、时长、声音基调）。
2. **script**：产生视觉圣经、资产表与逐镜头脚本，落到画布便签节点。
3. **asset**：为场景 / 角色 / 物品建立生成器节点并产出资产图。
4. **video**：以资产图为参考，按 Ref2V 格式编写镜头提示词并生成分镜视频。
5. **assembly**：在「成品组装」标签页选择 Take、调整镜头顺序、连播预览并导出完整 MP4。

## 🏗️ 架构

```mermaid
flowchart LR
    subgraph Browser["浏览器 · React + Vite (:5173)"]
        Chat["对话 / 结构化回复 / 会话素材"]
        CanvasUI["工作流画布 / 成品组装"]
    end

    subgraph Server["后端 · Express (:4777)"]
        API["/api/chat /api/canvas /api/gateway ..."]
        Input["Agent 输入组装<br/>上传图片 + 画布图片附件"]
        MCP["MCP Server<br/>workflow.* / generation.* / canvas.*"]
        Queue["TaskQueue<br/>参数与媒体解析 / SSE"]
        Store["会话 · 草稿 · 画布 · 设置 · 日志"]
    end

    subgraph Agent["Agent · pi CLI 子进程"]
        Skill["director-copilot Skill"]
        Model["支持视觉的对话模型<br/>工具调用与结构化回复"]
    end

    subgraph Gateway["本地 comfy-gateway (:8788)"]
        WF["/api/v1/workflows<br/>动态模型 / 参数 / LoRA"]
        Tasks["/api/v1/tasks + SSE"]
        Backend["ComfyUI 后端"]
    end

    Chat --> API
    CanvasUI --> API
    API --> Input --> Agent
    Agent --> MCP
    MCP --> Queue
    Queue --> Tasks --> Backend
    WF --> MCP
    API --> Store
    Tasks --> Queue
```

**关键设计**

- **网关为单一模型事实源**：模型新增字段、参数枚举或 LoRA 行后，前端表单、Agent 工具与 Skill 说明都会自动更新，无需改 Minidream 代码。
- **结构化输出**：Agent 的返回按固定响应块渲染（模型、提示词、表单参数、路由、执行状态与产物），产物展示在气泡外，避免自由散文淹没参数信息。
- **错误统一落盘**：表单校验失败、MCP 错误、网关失败与任务异常统一写入 `<DATA_ROOT>/error-logs.jsonl`，可通过 `GET /api/logs/errors` 排查。
- **数据隔离**：运行数据位于 `server/data/`（已 gitignore），支持通过 `MINIDREAM_DATA_ROOT` / `MINIDREAM_SKILLS_ROOT` 使用沙箱目录验证。

## 📁 目录结构

```
.
├── server/
│   └── src/
│       ├── index.ts              # HTTP 入口、聊天流、画布与任务路由
│       ├── gateway.ts            # comfy-gateway 原生客户端（鉴权 / SSE / 产物下载）
│       ├── workflow.ts           # 网关工作流 → WorkflowSpec 契约与缓存
│       ├── workflow-form.ts      # 结构化表单 / 归一化 / 校验 / LoRA 覆盖合并
│       ├── workflow-skill.ts     # 模型 Skill 生成
│       ├── workflow-response.ts  # 结构化回复块渲染
│       ├── tasks/queue.ts        # 任务队列（参考素材解析、提交网关、落草稿）
│       ├── agent/                # pi 桥接、系统提示词、种子历史、调用追踪
│       ├── mcp/server.ts         # Minidream MCP Server
│       ├── canvas-ops.ts         # 画布节点操作、自动排布、产物回写
│       ├── canvas-store.ts       # 画布 JSON 持久化
│       ├── video-assembly.ts     # 短视频成片组装
│       ├── sessions.ts / drafts.ts / settings.ts / prompts.ts / error-log.ts
│       └── ...
├── web/
│   └── src/
│       ├── components/           # ChatView / Composer / GenerateSplitPanel / SettingsModal ...
│       │   └── canvas/           # CanvasView / CanvasNodeCard / FinalCutPanel / 画布几何与组件
│       ├── i18n/                 # zh.ts / en.ts（编译期结构约束）
│       ├── App.tsx               # 应用外壳、分屏与状态管理
│       └── api.ts                # API 客户端
├── .pi/skills/                   # director-copilot / short-video-script / moody-h3-prompt-writing
├── docs/                         # 设计文档与截图
└── AGENTS.md                     # 开发备忘与沙箱验证约定
```

运行数据（已 gitignore）位于 `server/data/`：`settings.json`、`sessions.json`、`drafts.json`、`tasks.json`、`canvases/`、`chat-media/`、`error-logs.jsonl`。

## 🧪 开发与测试

```bash
# 后端单测
pnpm --filter server test

# 前端类型检查 + 构建
pnpm build
```

更多网关接口细节请查阅本地运行中的 `http://127.0.0.1:8788/docs` 与 [`AGENTS.md`](AGENTS.md)。

## 🙏 致谢

- [ComfyUI](https://github.com/Comfy-Org/ComfyUI) — 强大、可扩展的节点式生成工作流引擎，本项目的生成底座
- [pi-coding-agent](https://github.com/earendil-works/pi-coding-agent) — 本地 Agent CLI 与 Skill / MCP 能力底座
- [custom-first-control-prompt](https://github.com/WM-CODER/custom-first-control-prompt) — 提示词前置注入 / 虚构对话历史的实现参考
