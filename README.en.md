<p align="right"><a href="README.md">简体中文</a> · English</p>

<div align="center">

# 🎨 Minidream

**A conversational generation Agent — open-sourced on the shoulders of MiniMax**

The name **Minidream** pairs *Mini* with *Dream*: *Mini* comes from **MiniMax** — we build on the shoulders of this open-source giant, with its model ecosystem (MiniMax H3 and friends) as our generation backbone; *Dream* honors the **Seedream** vision of "conversation as generation" — turning ideas naturally into an image or a video, just by chatting.

Minidream is a local-first, free & open-source AI creation platform: **a conversational frontend and workflow canvas + a local Agent (pi) + comfy-gateway model orchestration**. There is no need to learn ComfyUI graphs — just describe what you have in mind, or `@` a reference image. The Agent reads model capabilities from the gateway, builds structured forms, submits generation tasks, inspects results, and turns every artifact into session assets and drafts. When you need fine control, you can also arrange generator nodes, tune LoRA weights, wire references, and assemble short-video final cuts directly on the workflow canvas.

<a href='https://ko-fi.com/Q3L225HIJW' target='_blank'><img height='36' style='border:0px;height:36px;' src='https://storage.ko-fi.com/cdn/kofi6.png?v=6' border='0' alt='Buy Me a Coffee at ko-fi.com' /></a>

</div>

## ✨ Key Features

- **🧑‍🎨 Conversational Director Copilot Agent**: driven by a `pi` CLI subprocess with the `director-copilot` project Skill and Minidream's MCP Server; the Agent queries models, reads structured forms and model Skills, and submits generation tasks with structured event-stream feedback.
- **🔌 Dynamic model catalog via comfy-gateway**: no local workflow JSON or plugin mappings to maintain. Model inputs, parameters, options, and LoRA rows all come from the local `comfy-gateway` `GET /api/v1/workflows`; expose a new model or field on the gateway side and it automatically appears in forms and canvas controls.
- **🧩 Structured forms and validation**: `workflow.form` returns fields, required flags, types, ranges, enum options, and a `submissionTemplate`; the server validates and normalizes `formValues` / `files`, including LoRA overrides (`lora_overrides`).
- **🎛️ Dynamic LoRA control**: every LoRA loader and row exposed by the gateway (`node / row / name / strength / enabled`) is surfaced in forms, model Skills, and the canvas parameter panel — tunable per request or per canvas node for side-by-side comparisons.
- **👁️ Vision understanding**: user-uploaded reference images and generated images from the bound canvas are attached as real visual inputs for vision-capable Agent models, so the Agent can inspect and compare results and give concrete iteration advice.
- **🗂️ Workflow canvas**: an infinite node canvas with notes, generator nodes, and image/video asset nodes; dragging, snap guides, undo/redo, scrollable parameter panels, and MCP tools (`canvas.*`) for Agent-driven node creation, updates, connections, and runs.
- **🎬 Short-video split workspace**: the right split panel provides Workflow Canvas, Final Cut, and Session Assets tabs, following the five stages `concept → script → asset → video → assembly`; Final Cut lets you pick Takes, reorder shots, preview sequentially, and export an MP4.
- **🖼️ Session assets and drafts**: reference session assets with `@imageN` / `@videoN` for image-to-image, image-to-video, or upscaling; generated artifacts are saved locally as drafts and assets with preview, delete, and reveal-in-file-manager support.
- **📊 Structured replies and observability**: replies follow a structured response protocol (`responseBlocks` / `response.json`), with collapsible tool traces; form validation, MCP, gateway, and task failures are logged to `error-logs.jsonl`.
- **⚙️ Comprehensive settings**: gateway URL / API Key, Agent model and thinking level, system and per-model prompt defaults, global Skills, and artifact storage — persisted to `settings.json` with atomic writes.

## 📸 Screenshots

| Home · Creation Workbench | Chat Generation · Structured Results & Session Assets |
|---|---|
| ![Home](docs/screenshots/home.png) | ![Chat generation](docs/screenshots/generate1.png) |
| Workflow Canvas · Nodes and Result Graph | Settings · Model Gateway and Exposed Models |
| ![Workflow canvas](docs/screenshots/generate2.png) | ![Settings](docs/screenshots/settings.png) |

## 🧱 Tech Stack

| Layer | Technology |
|---|---|
| Frontend | React 18 · Vite 6 · TypeScript 5.7 · i18next |
| Backend | Node.js · Express 4 · TypeScript (run via `tsx`) |
| Agent | [pi-coding-agent](https://github.com/earendil-works/pi-coding-agent) (CLI subprocess + Skills + MCP) |
| Model orchestration | Local `comfy-gateway` (native `/api/v1`: workflow catalog, tasks, SSE progress, artifacts) |
| Testing | Vitest (server) · tsc + vite build (web) |

## 🚀 Quick Start

### Prerequisites

- **Node.js ≥ 22**
- **pnpm ≥ 9**
- **Local comfy-gateway** running (default `http://127.0.0.1:8788`, at least one exposed workflow)
- **pi CLI** installed and configured with a model (the server lists models via `pi --list-models`; pick one in Settings)

### Install & Run

```bash
# 1. Install dependencies
pnpm install

# 2. Start both server and web
pnpm dev
```

- Frontend: <http://127.0.0.1:5173> (Vite, proxies `/api` automatically)
- Backend: <http://127.0.0.1:4777>

Production build:

```bash
pnpm build   # frontend type-check + Vite build
pnpm start   # server only
```

### Configure the Model Gateway

Open **Settings → Model Gateway**, fill in the gateway URL and API Key (only required when gateway auth is enabled), and save. It is persisted to `server/data/settings.json` under `gateway` and the model catalog refreshes automatically.

```json
{
  "gateway": {
    "baseUrl": "http://127.0.0.1:8788",
    "apiKey": "optional"
  }
}
```

Environment variables can also override it:

```bash
GATEWAY_BASE_URL=http://127.0.0.1:8788 GATEWAY_API_KEY=your-key pnpm dev
```

Gateway docs are served at `http://127.0.0.1:8788/docs` (no API Key required, including `/docs/api.md`, `/docs/loras.md`, and `/docs/scheduler.md`).

> Minidream connects only to a local / self-hosted comfy-gateway; the project no longer maintains a direct ComfyUI client or local workflow-plugin mapping layer.

## 🤖 Agent & MCP

During a chat request the backend spawns `pi`, injects the `director-copilot` Skill (`.pi/skills/director-copilot/SKILL.md`), and mounts Minidream's MCP Server through an isolated agent directory; host development tools (bash/read/edit/etc.) are disabled, leaving only MCP tools and project Skills.

| MCP tool | Purpose |
|---|---|
| `workflow.list` | Lists exposed gateway models with input types, required parameters, LoRA groups, and more |
| `workflow.form` | Fetches the structured input form for a model (fields, enums, ranges, `loraGroups`, `submissionTemplate`) |
| `workflow.skill` | Fetches a model's Skill notes (prompt rules, parameter docs, LoRA notes) |
| `generation.submit` | Submits a generation task from structured form values (`formValues` / `files` / `lora_overrides`) |
| `generation.status` / `generation.cancel` | Queries or cancels a task (polling can be disabled; progress defaults to SSE) |
| `canvas.list` / `canvas.get` / `canvas.create` / `canvas.set_stage` | Lists, inspects, creates canvases and changes workflow stages |
| `canvas.add_nodes` / `canvas.update_nodes` / `canvas.delete_nodes` | Adds, edits, or deletes text notes and generator nodes (including params and LoRA overrides) |
| `canvas.connect` / `canvas.disconnect` | Connects or disconnects real assets from generator reference slots |
| `canvas.run_node` | Runs a canvas generator node (merges params and LoRA overrides before submitting to the gateway) |
| `gateway.status` / `gateway.models.refresh` | Checks gateway connectivity and refreshes the model catalog |

**Input pipeline**:

- The user message, session context, and bound canvas state are assembled into Agent input;
- Uploaded reference images and image nodes on the bound canvas are attached through Pi's `@file` mechanism as real image inputs for vision-capable models;
- `@imageN` / `@videoN` labels are resolved by MCP / TaskQueue against session assets and chat media, then mapped to model input slots for the gateway.

## 🖥️ Workflow Canvas & Short Video

### Canvas nodes

- **Text notes**: storyboards, style notes, script sections.
- **Generator nodes**: bound to a gateway model with prompt, reference slots, parameters, and LoRA weights/toggles; parameter sections are height-bounded and scroll inside the node.
- **Image / video asset nodes**: manual uploads, dragged files, or generated outputs; usable as reference inputs for downstream generators.
- **Auto-layout and result write-back**: Agent-created nodes in the same column are placed using max node height plus spacing; completed tasks spawn result nodes and output edges on the canvas.

### Split panel and five stages

The right split panel stays in sync with the canvas bound to the current session:

1. **concept**: confirm theme, aspect ratio, duration, shot count, and sound direction.
2. **script**: create the visual bible, asset table, and shot-by-shot script as canvas notes.
3. **asset**: create generator nodes for scenes / characters / props and generate asset images.
4. **video**: write ref2v prompts using asset images as references and generate per-shot video clips.
5. **assembly**: choose Takes in the Final Cut tab, reorder clips, preview sequentially, and export a complete MP4.

## 🏗️ Architecture

```mermaid
flowchart LR
    subgraph Browser["Browser · React + Vite (:5173)"]
        Chat["Chat / structured replies / session assets"]
        CanvasUI["Workflow canvas / final cut"]
    end

    subgraph Server["Backend · Express (:4777)"]
        API["/api/chat /api/canvas /api/gateway ..."]
        Input["Agent input assembly<br/>uploads + bound canvas images"]
        MCP["MCP Server<br/>workflow.* / generation.* / canvas.*"]
        Queue["TaskQueue<br/>parameter and media resolution / SSE"]
        Store["Sessions · drafts · canvases · settings · logs"]
    end

    subgraph Agent["Agent · pi CLI subprocess"]
        Skill["director-copilot Skill"]
        Model["Vision-capable chat model<br/>tool calls and structured replies"]
    end

    subgraph Gateway["Local comfy-gateway (:8788)"]
        WF["/api/v1/workflows<br/>dynamic models / params / LoRA"]
        Tasks["/api/v1/tasks + SSE"]
        Backend["ComfyUI backend"]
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

**Key design points**

- **Gateway as the single source of model truth**: new model fields, parameter enums, or LoRA rows on the gateway automatically flow into forms, Agent tools, and Skills without changing Minidream code.
- **Structured output**: Agent responses render fixed response blocks (model, prompts, form parameters, route, status, and artifacts), with artifacts shown outside the chat bubble.
- **Unified error logs**: form validation failures, MCP errors, gateway failures, and task exceptions are recorded at `<DATA_ROOT>/error-logs.jsonl` and exposed via `GET /api/logs/errors`.
- **Data isolation**: runtime data lives in `server/data/` (gitignored); `MINIDREAM_DATA_ROOT` / `MINIDREAM_SKILLS_ROOT` allow sandboxed verification.

## 📁 Directory Structure

```
.
├── server/
│   └── src/
│       ├── index.ts              # HTTP entry, chat streams, canvas and task routes
│       ├── gateway.ts            # comfy-gateway native client (auth / SSE / artifact download)
│       ├── workflow.ts           # gateway workflow → WorkflowSpec contract and cache
│       ├── workflow-form.ts      # structured forms / normalization / validation / LoRA merge
│       ├── workflow-skill.ts     # model Skill generation
│       ├── workflow-response.ts  # structured response block rendering
│       ├── tasks/queue.ts        # task queue (media resolution, gateway submit, draft persistence)
│       ├── agent/                # pi bridge, system prompt, seed history, trace
│       ├── mcp/server.ts         # Minidream MCP Server
│       ├── canvas-ops.ts         # canvas node ops, auto-layout, result write-back
│       ├── canvas-store.ts       # canvas JSON persistence
│       ├── video-assembly.ts     # short-video final cut assembly
│       ├── sessions.ts / drafts.ts / settings.ts / prompts.ts / error-log.ts
│       └── ...
├── web/
│   └── src/
│       ├── components/           # ChatView / Composer / GenerateSplitPanel / SettingsModal ...
│       │   └── canvas/           # CanvasView / CanvasNodeCard / FinalCutPanel / geometry
│       ├── i18n/                 # zh.ts / en.ts (compile-time structural parity)
│       ├── App.tsx               # app shell, split layout, and state
│       └── api.ts                # API client
├── .pi/skills/                   # director-copilot / short-video-script / moody-h3-prompt-writing
├── docs/                         # design docs and screenshots
└── AGENTS.md                     # development notes and sandbox verification rules
```

Runtime data (gitignored) lives in `server/data/`: `settings.json`, `sessions.json`, `drafts.json`, `tasks.json`, `canvases/`, `chat-media/`, `error-logs.jsonl`.

## 🧪 Development & Testing

```bash
# Backend unit tests
pnpm --filter server test

# Frontend type-check + build
pnpm build
```

For gateway API details, read the running gateway docs at `http://127.0.0.1:8788/docs` and see [`AGENTS.md`](AGENTS.md).

## 🙏 Acknowledgments

- [ComfyUI](https://github.com/Comfy-Org/ComfyUI) — the powerful, extensible node-based generation workflow engine that powers this project
- [pi-coding-agent](https://github.com/earendil-works/pi-coding-agent) — local Agent CLI with Skills and MCP support
- [custom-first-control-prompt](https://github.com/WM-CODER/custom-first-control-prompt) — reference for prompt-prefix injection / fictional conversation history
