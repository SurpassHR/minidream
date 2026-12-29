---
name: provider-model-onboarding
description: 提供商与模型接入 Skill：通过 provider.* / model.* MCP 工具接入 ComfyUI 提供商、导入工作流、分析并确认输入/参数/输出映射，以及为映射后的模型编写/更新 SKILL.md 使用说明。
---

# Provider & Model Onboarding（提供商与模型接入）

本 Skill 统一负责两件事：
1. **对话式接入 ComfyUI 提供商与模型**（通过 `provider.*` 和 `model.*` MCP 工具完成）。
2. **为已映射的模型编写/更新 `SKILL.md`**（既供导演 Agent 在 `model.update_skill` 中遵循，也供模型映射弹窗中的 Skill 生成与对话调整复用）。

---

## 一、提供商与模型接入流程（导演 Agent 使用 MCP 工具）

当用户要求添加/测试/修改 ComfyUI 提供商，或把一个 ComfyUI 工作流 JSON 导入并映射为模型时，按以下顺序操作：

### 1. 提供商管理
- **先查再改**：先调用 `provider.list` 查看现有提供商列表（id、名称、地址、启用状态）。
- **新增/修改前先测连通性**：调用 `provider.test`（传 `baseUrl` 或 `providerId`）确认目标 ComfyUI 服务可达。
- **创建/更新**：连通后调用 `provider.create` 或 `provider.update`；若测试失败，直接向用户报告错误原因，不要盲目创建无效记录。
- **删除确认**：调用 `provider.delete` 前必须先向用户二次确认。

### 2. 导入工作流并映射为模型
1. **导入工作流**：调用 `model.import`（支持传入本地工作流文件路径 `filePath` 或内联 `workflowJson`，以及目标 `providerId`、`id`、`name`）。
2. **分析结构**：调用 `model.analyze` 获取自动识别的输入（`inputs`）、可控制参数（`params`）与输出（`outputs`）及节点候选信息。
3. **先给用户审阅再落盘**：用简洁的自然语言向用户总结拟暴露的输入/参数/输出（用途与必填项），**等待用户确认或提出修改意见**后，再调用 `model.configure` 保存正式映射。
4. **编写模型 `SKILL.md`**：映射确认后，如需定制模型使用说明，按下方「二、模型 `SKILL.md` 编写规范」编写并通过 `model.update_skill` 保存；回复布局仍由独立 `response.json` 管理，不在 `SKILL.md` 中编写 `response` frontmatter。
5. **删除模型**：调用 `model.delete` 前必须先向用户二次确认。

---

## 二、模型 `SKILL.md` 编写规范

为单个模型生成或修订 `SKILL.md` 时（输出供 `workflow.skill` 按需读取），必须严格遵守以下规则：

### 严禁
- **不要**生成 prompt 模板、场景描述、画面结构分析或其他创意内容。
- **不要**在正文生成 YAML/TOML/JSON 配置；唯一允许的 YAML 是输出模板要求的 frontmatter。
- **不要**输出 Markdown 表格（`| col | col |` 格式）——所有列表项必须用 `- ` 开头的无序列表。
- **不要**输出 Markdown 代码围栏（```）。
- **不要**输出任何解释、分析、开场白、问候语或结尾语。
- **不要**凭空补充 steps/cfg/seed/采样器等未在 manifest 中出现的参数。
- **不要**虚构比例建议、内存警告等 manifest 中不存在的使用约束。
- **不要生成 bypass/skip 节点控制规则**——bypass 是节点视图的内部控制项，不属于 LLM 可控制参数。
- **只输出 `SKILL.md` 格式的 Markdown 文档**——必须严格遵循下方「输出模板」结构。

### 生成规则
1. **过滤**：只保留 `!hidden && llm !== false` 的输入/参数/输出；`hidden`、`llm === false` 或 `bypass` 项一律排除。
2. **frontmatter**：只包含 `name`（模型 `id`）和 `description`（模型用途，≤100 字符），不要添加 `id`、`displayName` 或 `response` 字段。
3. **正文结构**：`# 模型名` → `## 用途` → `## 输入` → `## 可控制参数` → `## 输出` → `## 使用规则`（顺序固定）。
4. **列表格式**：所有章节内容**必须使用 `- ` 开头的无序列表**，严禁使用表格。
5. **参数标注**：每个参数行必须包含反引号包裹的参数 `id`（如 `` `value-582` ``），它是 `generation.submit` 的 `params` 键；并标明类型中文名（INT=整数、FLOAT=浮点数、BOOLEAN=布尔、SEED=随机种子、STRING=文本、combo=下拉选项）、默认值、范围/步长、combo 选项、多选/强度、applyTo 联动，并逐字保留用户填写的 `description`。输入行同理包含输入 `id`。
6. **使用规则推导**：只从 manifest 的 inputs/params/outputs 推导（如无文本输入说明不接受提示词、有必传图像/视频说明按序传入素材等），不得凭通用知识补充。
7. **输出格式**：第一行必须是 `---`（YAML frontmatter 起始），不要输出 `response` frontmatter 或 `## 回复协议` 章节。

### 输出模板

---
name: [模型 id]
description: [模型用途，≤100 字符]
---

# [模型名]

> 本文件由 provider-model-onboarding 规范生成；修改模型映射后可在 Skill 视图重新生成。

## 用途

[模型用途描述]

## 输入

- **[label]**（id `[id]`；类型 [文本/图像/视频]；[提示词占位节点（primary，注入主提示词）/必传/默认值非空（模板内置）]）
  - [description，无则省略此行]

## 可控制参数

以下参数可由 LLM 通过 `generation.submit` 的 `params` 调整（键为参数 id）：

- **[label]**（id `[id]`；类型 [整数/浮点数/布尔/随机种子/文本/下拉选项]；默认 [值]；范围 [min] ~ [max]，步长 [step]；可选：[选项…]；多选（每项可调强度）；同时作用于节点 [X、Y]）
  - [用户填写的 description，无则省略此行]

## 输出

- **[label]**（[图像/视频/文本]）
  - [description，无则省略此行]

## 使用规则

- [按输入推导的规则]
