import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import os from 'node:os';
import { createInterface } from 'node:readline';
import { getGlobalSkill, listDirectorSkillPaths, listGlobalSkills } from '../global-skills.js';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { writeSeedExtension } from './seed.js';

export interface AgentStreamEvent {
  type: 'status' | 'thinking' | 'text' | 'tool_call' | 'tool_result' | 'error' | 'end';
  status?: string;
  delta?: string;
  tool?: {
    id?: string;
    name: string;
    args: Record<string, unknown>;
  };
  result?: {
    id?: string;
    name?: string;
    content: unknown;
  };
  error?: string;
}

export interface AgentModel {
  id: string;
  provider: string;
  thinking: boolean;
  images: boolean;
}

/** 解析 `pi --list-models` 的表格输出。 */
export function parsePiModelList(stdout: string): AgentModel[] {
  const models: AgentModel[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const cells = line.trim().split(/\s+/);
    if (cells.length < 6 || cells[0] === 'provider') continue;
    const [provider, model, , , thinking, images] = cells;
    if (!provider || !model) continue;
    models.push({
      id: `${provider}/${model}`,
      provider,
      thinking: thinking === 'yes',
      images: images === 'yes',
    });
  }
  return models;
}

export async function listAgentModels(): Promise<AgentModel[]> {
  return new Promise(resolve => {
    let child: ChildProcess;
    try {
      child = spawn('pi', ['--list-models'], { stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      resolve([]);
      return;
    }
    let stdout = '';
    child.stdout?.on('data', (chunk: Buffer | string) => { stdout += chunk.toString(); });
    child.once('close', () => resolve(parsePiModelList(stdout)));
    child.once('error', () => resolve([]));
  });
}

export type AgentThinking = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

function appendSkillIsolationArgs(args: string[], includeProjectSkill: boolean): void {
  args.push('--no-skills');
  if (includeProjectSkill) {
    for (const skillPath of listDirectorSkillPaths()) {
      args.push('--skill', skillPath);
    }
  }
}

function buildDirectorSystemPrompt(customSystemPrompt?: string): string {
  const sections: string[] = [];
  const custom = customSystemPrompt?.trim();
  if (custom) sections.push(custom);

  const copilot = getGlobalSkill('director-copilot')?.content?.trim();
  if (copilot) {
    sections.push(`# 项目协议（director-copilot）\n\n${copilot}`);
  }

  const otherSkills = listGlobalSkills().filter(skill => skill.id !== 'director-copilot');
  if (otherSkills.length > 0) {
    const lines = [
      '# 可用全局创作 Skill（通过 MCP 工具读取正文）',
      '',
      '当前沙箱禁用了宿主 `read`/`bash` 工具，不要尝试直接读取本地文件路径；需要读取以下全局 Skill 或其 `references/*.md` 正文时，必须调用 MCP 工具 `skill.read({ id, refFile? })`（不要与仅返回单模型参数契约的 `workflow.skill` 混淆）：',
      '',
      ...otherSkills.map(skill => {
        const refs = skill.references.length > 0 ? `；参考文档：${skill.references.join(', ')}` : '';
        return `- \`${skill.id}\`：${skill.description || skill.name}${refs}`;
      }),
    ];
    sections.push(lines.join('\n'));
  }

  return sections.join('\n\n');
}

const TITLE_SYSTEM_PROMPT = [
  '你是对话命名助手。根据用户的第一条消息，为这个对话生成一个简洁的中文标题。',
  '要求：',
  '- 不超过 12 个字',
  '- 概括消息的核心主题或意图，不要照抄原句',
  '- 直接输出标题本身，不要引号、不要解释、不要换行',
].join('\n');

export interface TitleGenOptions {
  model?: string;
  thinking?: AgentThinking;
  /** 超时毫秒数；默认 20s */
  timeoutMs?: number;
}

/** 模型可能输出的结束符 token */
const EOS_TOKEN_RE = /^(<\/s>|<\|endoftext\|>|<\|eot_id\|>)+/gi;

/**
 * 从 pi --print 输出中提取标题（取最后一行非状态/错误文本，并清理引号、标点与结束符 token）。
 * 输出疑似散文/句子（过长或含问叹号）时返回空串，交由调用方回退到截断标题。
 */
export function sanitizeTitle(raw: string): string {
  const lines = raw
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
  const candidates = lines.filter(line => !/API\s+\d{3}|^\[|^error|重试|retry|unavailable|unexpected/i.test(line));
  const picked = candidates.length ? (candidates[candidates.length - 1] ?? '') : '';
  // 原始行带问叹号（可能是对话/散文）→ 直接判定无效，避免被末尾清理规则掩盖
  if (/[？?！!]/.test(picked)) return '';
  const cleaned = picked
    .replace(EOS_TOKEN_RE, '')
    .replace(/^["'「『【（(，,]+/, '')
    .replace(/["'」』】）).。，,]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  // 标题过长 → 判定为散文而非标题
  if (cleaned.length > 24) return '';
  return Array.from(cleaned).slice(0, 20).join('');
}

/**
 * 为对话生成标题：轻量、无工具的 Pi 调用（--print --no-tools --no-session）。
 * 失败、超时或输出不像标题时自动重试一次；仍失败返回 null，由调用方回退到截断标题，不打断主流程。
 */
export async function generateConversationTitle(
  userMessage: string,
  opts: TitleGenOptions = {},
): Promise<string | null> {
  const timeoutMs = opts.timeoutMs ?? 20_000;
  const args: string[] = ['--print', '--no-tools', '--no-session', '--thinking', opts.thinking ?? 'off'];
  appendSkillIsolationArgs(args, false);
  if (opts.model?.trim()) args.push('--model', opts.model.trim());
  args.push('--append-system-prompt', TITLE_SYSTEM_PROMPT);

  const runOnce = (): Promise<string | null> =>
    new Promise(resolve => {
      let child: ChildProcess;
      try {
        child = spawn('pi', args, { stdio: ['pipe', 'pipe', 'pipe'] });
      } catch {
        resolve(null);
        return;
      }
      let stdout = '';
      let settled = false;
      let timer: NodeJS.Timeout | null = null;
      const finish = (title: string | null) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(title);
      };
      timer = setTimeout(() => {
        child.kill('SIGTERM');
        setTimeout(() => {
          if (child.exitCode === null) child.kill('SIGKILL');
        }, 2000).unref();
      }, timeoutMs);

      child.stdout?.on('data', (chunk: Buffer | string) => {
        stdout += chunk.toString();
      });
      child.once('close', () => {
        const title = sanitizeTitle(stdout);
        finish(title || null);
      });
      child.once('error', () => finish(null));
      child.stdin?.write(userMessage.slice(0, 400));
      child.stdin?.end();
    });

  for (let attempt = 0; attempt < 2; attempt++) {
    const title = await runOnce();
    if (title) return title;
  }
  return null;
}

export interface RunAgentOptions {
  model?: string;
  sessionId?: string;
  mcpServerUrl?: string;
  systemPrompt?: string;
  /** 虚构对话历史：构建为真实交替 user/assistant 消息，经动态生成的 Pi 扩展在每次 LLM 调用前注入请求头部 */
  seedHistory?: FabricatedTurn[];
  /** 删除消息后保留的可见会话历史；仅注入请求，不写入 Pi 会话日志。 */
  contextHistory?: FabricatedTurn[];
  /** 使用 contextHistory 重建上下文时必须禁用 Pi 持久会话，避免每轮重复注入历史。 */
  rebuildContext?: boolean;
  cwd?: string;
  env?: Record<string, string>;
  /** 随本次消息附带、供模型直接查看的本地图片路径 */
  imageFiles?: string[];
  signal?: AbortSignal;
  idleTimeoutMs?: number;
  /** Pi 推理强度；默认 minimal，设置为 off 可优先响应速度。 */
  thinking?: AgentThinking;
  onEvent?: (event: AgentStreamEvent) => void;
}

export interface FabricatedTurn {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/**
 * 将用户消息和多模态素材/上下文组装为发送给 Pi Agent 的输入文本。
 * 虚构对话历史不再拼接进文本——改由 seed.ts 构建真实交替 user/assistant
 * 消息、经动态生成的 Pi 扩展注入请求头部（参考 custom-first-control-prompt
 * 的请求路径注入机制，零会话日志写入、保持前缀缓存复用）。
 */
export function buildAgentInput(
  optionsOrMessage:
    | string
    | {
        message: string;
        sessionId?: string;
        images?: Array<string | { name?: string; dataUrl?: string; filename?: string }>;
        videos?: Array<string | { name?: string; dataUrl?: string; filename?: string }>;
        context?: string;
      },
  options: {
    sessionId?: string;
    images?: Array<string | { name?: string; dataUrl?: string; filename?: string }>;
    videos?: Array<string | { name?: string; dataUrl?: string; filename?: string }>;
    context?: string;
  } = {}
): string {
  const message =
    typeof optionsOrMessage === 'string'
      ? optionsOrMessage
      : optionsOrMessage.message;
  const opts =
    typeof optionsOrMessage === 'string' ? options : optionsOrMessage;

  const parts: string[] = [];
  if (opts.context?.trim()) {
    parts.push(`【上下文信息】\n${opts.context.trim()}`);
  }
  if (opts.images && opts.images.length > 0) {
    parts.push(
      `【参考图片】\n${opts.images
        .map((img, i) => {
          const obj = typeof img === 'string' ? null : img;
          const name = obj?.name || '';
          // 会话素材使用 imageN/videoN 名称，便于 Agent 将用户指令中的 @ 名称与文件对应。
          const label = name || `image${i + 1}`;
          // 优先展示已上传到 ComfyUI 的真实文件名（Agent 提交时按序传入）
          const shown = typeof img === 'string' ? img : obj?.filename || name || `image${i + 1}`;
          return `[${label}]: ${shown}`;
        })
        .join('\n')}`
    );
  }
  if (opts.videos && opts.videos.length > 0) {
    parts.push(
      `【参考视频】\n${opts.videos
        .map((vid, i) =>
          `[${typeof vid === 'string' ? `video${i + 1}` : vid.name || `video${i + 1}`}]: ${typeof vid === 'string' ? vid : vid.filename || vid.name || `video${i + 1}`}`
        )
        .join('\n')}`
    );
  }
  parts.push(`【用户指令】\n${message}`);
  return parts.join('\n\n');
}

export interface CanvasPromptOptimizeOptions {
  prompt: string;
  inputId?: string;
  fieldLabel?: string;
  workflowName?: string;
  workflowDescription?: string;
  skillPath?: string;
  skillContent?: string;
  extraSkills?: Array<{ name: string; dir: string }>;
  references?: Array<{ title: string; kind: 'image' | 'video'; slotLabel?: string }>;
  extraSystemPrompt?: string;
  model?: string;
  timeoutMs?: number;
}

const CANVAS_PROMPT_OPTIMIZER_SYSTEM_PROMPT = [
  '你是 ComfyUI 工作流节点的提示词优化助手。',
  '请严格遵循已加载的工作流 Skill 中的提示词规范（语言、结构、标签风格、镜头/光影/主体描述要求；若是负向提示词字段，则按负向规则优化）。',
  '严格保留用户的核心主体、颜色、光线与创作意图（例如原词中的蓝光/冷色不得擅自改为金色/暖光），只补足一致且高质量的视觉与画面细节。',
  '严禁虚构不存在的参考素材标签：当未连接任何参考素材时，绝对禁止输出 <Picture N> 或 <Video N> 引用标签（如使用六段式 H3 规范，仅使用 <Subject N> 纯文本主体定义）。',
  '只输出优化后的最终提示词正文，不要输出 Markdown 代码块、引号、前缀说明或任何解释。',
].join('\n');

function sanitizeOptimizedPrompt(raw: string): string {
  let text = raw.trim();
  const fenced = /^```(?:[\w-]+)?\s*\n([\s\S]*?)\n```$/m.exec(text);
  if (fenced?.[1]) {
    text = fenced[1].trim();
  }
  if (
    (text.startsWith('"') && text.endsWith('"')) ||
    (text.startsWith('“') && text.endsWith('”'))
  ) {
    text = text.slice(1, -1).trim();
  }
  return text;
}

/**
 * 使用指定工作流的 Skill 优化单条提示词（无工具、无会话的轻量 pi 调用）。
 */
export async function runCanvasPromptOptimizer(
  opts: CanvasPromptOptimizeOptions,
): Promise<string> {
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const args: string[] = ['--mode', 'json', '--no-tools', '--no-session', '--thinking', 'off'];
  appendSkillIsolationArgs(args, false);
  args.push('--no-context-files');
  if (opts.model?.trim()) {
    args.push('--model', opts.model.trim());
  }
  const resolvedSkill =
    opts.skillContent?.trim() ||
    (opts.skillPath && fs.existsSync(opts.skillPath) ? fs.readFileSync(opts.skillPath, 'utf8').trim() : '');

  const extraSections: string[] = [];
  for (const extra of opts.extraSkills ?? []) {
    const extraSkillMd = path.join(extra.dir, 'SKILL.md');
    if (fs.existsSync(extraSkillMd)) {
      extraSections.push(`## 附加创作 Skill：${extra.name}\n\n${fs.readFileSync(extraSkillMd, 'utf8').trim()}`);
    }
    const refsDir = path.join(extra.dir, 'references');
    if (fs.existsSync(refsDir)) {
      for (const entry of fs.readdirSync(refsDir).sort()) {
        if (!entry.endsWith('.md')) continue;
        const refContent = fs.readFileSync(path.join(refsDir, entry), 'utf8').trim();
        if (refContent) {
          extraSections.push(`### Skill 参考规范：${entry}\n\n${refContent}`);
        }
      }
    }
  }

  let systemPrompt = CANVAS_PROMPT_OPTIMIZER_SYSTEM_PROMPT;
  if (resolvedSkill) {
    systemPrompt += `\n\n## 当前工作流 Skill 规范（必须严格遵守）\n\n${resolvedSkill}`;
  }
  if (extraSections.length > 0) {
    systemPrompt += `\n\n${extraSections.join('\n\n')}`;
  }
  const extraSystemPrompt = typeof opts.extraSystemPrompt === 'string' ? opts.extraSystemPrompt.trim() : '';
  if (extraSystemPrompt) {
    systemPrompt += `\n\n${extraSystemPrompt}`;
  }
  args.push('--append-system-prompt', systemPrompt);

  const lines: string[] = [];
  if (opts.workflowName) lines.push(`目标工作流：${opts.workflowName}`);
  if (opts.workflowDescription) lines.push(`工作流说明：${opts.workflowDescription}`);
  if (opts.inputId) lines.push(`目标字段 ID：${opts.inputId}`);
  if (opts.fieldLabel) lines.push(`目标字段：${opts.fieldLabel}`);
  if (opts.references && opts.references.length > 0) {
    let picIdx = 0;
    let vidIdx = 0;
    const refText = opts.references
      .map(ref => {
        const tag = ref.kind === 'video' ? `<Video ${++vidIdx}>` : `<Picture ${++picIdx}>`;
        return `${tag}${ref.slotLabel ? ` [${ref.slotLabel}]` : ''} ${ref.kind === 'video' ? '视频' : '图片'}「${ref.title}」`;
      })
      .join('\n- ');
    lines.push('已连接参考素材（请在提示词中使用对应标签指代）：\n- ' + refText);
  } else {
    lines.push('已连接参考素材：无（严禁在提示词中虚构 <Picture N> 或 <Video N> 引用标签）');
  }
  lines.push('', '原始提示词：', opts.prompt.trim());
  const input = lines.join('\n');

  return new Promise((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = spawn('pi', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
      return;
    }
    let text = '';
    let stderr = '';
    let settled = false;
    let timer: NodeJS.Timeout | null = null;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (error) {
        reject(error);
        return;
      }
      const cleaned = sanitizeOptimizedPrompt(text);
      if (!cleaned) {
        reject(new Error(stderr.trim() || '提示词优化未返回有效内容'));
        return;
      }
      resolve(cleaned);
    };

    timer = setTimeout(() => {
      child.kill('SIGTERM');
      setTimeout(() => {
        if (child.exitCode === null) child.kill('SIGKILL');
      }, 3000).unref();
      finish(new Error('提示词优化超时'));
    }, timeoutMs);

    const rl = createInterface({ input: child.stdout!, crlfDelay: Infinity });
    rl.on('line', line => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let json: Record<string, any>;
      try {
        json = JSON.parse(trimmed);
      } catch {
        return;
      }
      if (json.type === 'agent_end') {
        child.kill('SIGTERM');
        finish();
        return;
      }
      if (json.type === 'message_update') {
        const ame = json.assistantMessageEvent as { type?: string; delta?: string } | undefined;
        if (ame?.type === 'text_delta' && typeof ame.delta === 'string') {
          text += ame.delta;
        }
        return;
      }
      if (json.type === 'message') {
        const message = (json.message && typeof json.message === 'object' ? json.message : json) as { content?: unknown };
        const content = message.content;
        if (Array.isArray(content)) {
          for (const block of content) {
            if (block && typeof block === 'object' && (block as { type?: string }).type === 'text' && typeof (block as { text?: string }).text === 'string') {
              text += (block as { text: string }).text;
            }
          }
        } else if (typeof content === 'string') {
          text += content;
        }
        return;
      }
      if (json.type === 'error') {
        finish(new Error(String(json.error ?? json.message ?? 'Agent 错误')));
      }
    });

    child.stderr?.on('data', (chunk: Buffer | string) => { stderr += chunk.toString(); });
    child.once('error', (err: Error) => finish(err));
    child.once('close', () => finish());
    child.stdin?.write(input);
    child.stdin?.end();
  });
}

let agentDirMcpSupported: boolean | null = null;
function supportsAgentDirMcp(): boolean {
  if (agentDirMcpSupported !== null) return agentDirMcpSupported;
  try {
    const res = spawnSync('pi', ['--help'], { encoding: 'utf8', timeout: 5000 });
    const help = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
    agentDirMcpSupported = help.includes('--agent-dir');
  } catch {
    agentDirMcpSupported = false;
  }
  return agentDirMcpSupported;
}

/**
 * 新版 Pi 通过 agent-dir/mcp.json 加载 MCP；创建临时 agent 目录，
 * 用符号链接复用原 agent 目录中的 auth/models/settings/sessions，仅 mcp.json 使用本次项目服务器。
 */
function createIsolatedAgentDir(mcpServerUrl: string): string {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'minidream-pi-agent-'));
  const sourceDir = process.env.PI_CODING_AGENT_DIR?.trim() || path.join(os.homedir(), '.pi', 'agent');
  if (fs.existsSync(sourceDir)) {
    for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
      if (entry.name === 'mcp.json') continue;
      const source = path.join(sourceDir, entry.name);
      const target = path.join(tempDir, entry.name);
      try {
        fs.symlinkSync(source, target, entry.isDirectory() ? 'dir' : 'file');
      } catch {
        // 个别平台/文件不支持符号链接时跳过，不阻断 Agent 启动
      }
    }
  }
  fs.writeFileSync(path.join(tempDir, 'mcp.json'), JSON.stringify({
    mcpServers: {
      director: {
        url: mcpServerUrl,
        exposure: 'direct',
      },
    },
  }, null, 2), 'utf8');
  return tempDir;
}

/** 把新版 Pi 的 mcp__<server>__<tool> 工具名归一化为项目协议中的 workflow.list / generation.submit。 */
export function normalizePiToolName(name: string): string {
  if (!name.startsWith('mcp__')) return name;
  const parts = name.split('__');
  if (parts.length < 3) return name;
  const server = parts[1];
  const tool = parts.slice(2).join('__');
  if (server !== 'director') return name;
  return tool.replace(/_/g, '.');
}

export async function runAgentStream(
  prompt: string,
  onEventOrOptions: ((event: AgentStreamEvent) => void) | RunAgentOptions,
  legacyOptions?: RunAgentOptions
): Promise<{ exitCode: number | null; error?: string }> {
  let onEvent: (event: AgentStreamEvent) => void;
  let options: RunAgentOptions;

  if (typeof onEventOrOptions === 'function') {
    onEvent = onEventOrOptions;
    options = legacyOptions ?? {};
  } else {
    options = onEventOrOptions ?? {};
    onEvent = options.onEvent ?? (() => {});
  }

  const idleTimeoutMs = options.idleTimeoutMs ?? 180_000;
  // 严格禁用宿主开发工具（bash/read/edit/write/fffind/context_tree_query等），仅允许 mcp 工具与 director 专属 skill
  const args: string[] = [
    '--mode', 'json',
    '--thinking', options.thinking ?? 'minimal',
  ];
  appendSkillIsolationArgs(args, true);
  // 关闭 AGENTS.md/CLAUDE.md 上下文文件自动发现：导演 Agent 的知识来源
  // 收敛为 director-copilot skill + --append-system-prompt + MCP 工具，
  // 避免全局/项目 AGENTS.md 注入宿主编码环境规则。
  args.push('--no-context-files');

  if (options.model?.trim()) {
    args.push('--model', options.model.trim());
  }

  // 新版 Pi 的 --tools 是精确允许列表：必须显式匹配 mcp__全名，direct 暴露的 MCP 工具才会出现在模型工具列表中
  args.push(
    '--tools', supportsAgentDirMcp() ? 'mcp__director__*' : 'mcp',
    '--exclude-tools', 'bash,read,edit,write,fffind,ffgrep,grep,find,ls,context_tree_query,subagent,subagent_wait,subagent_supervisor,preview_export,studio_repl_send,studio_repl_status,studio_export_pdf,studio_export_html,ask_user_question,source_check,get_search_content,fetch_content',
  );

  if (options.sessionId && !options.rebuildContext) {
    args.push('--session-id', options.sessionId);
  } else {
    args.push('--no-session');
  }

  if (options.imageFiles && options.imageFiles.length > 0) {
    for (const file of options.imageFiles) {
      if (file && fs.existsSync(file)) args.push(`@${file}`);
    }
  }

  const effectiveSystemPrompt = buildDirectorSystemPrompt(options.systemPrompt);
  if (effectiveSystemPrompt) {
    args.push('--append-system-prompt', effectiveSystemPrompt);
  }

  let mcpConfigFile: string | null = null;
  let isolatedAgentDir: string | null = null;
  if (options.mcpServerUrl) {
    if (supportsAgentDirMcp()) {
      // Pi 1.12+ 已无 --mcp-config；独立 agent 目录 + mcp.json 隔离全局 MCP 配置
      isolatedAgentDir = createIsolatedAgentDir(options.mcpServerUrl);
      args.push('--agent-dir', isolatedAgentDir);
    } else {
      // 兼容旧版 Pi：写入临时 --mcp-config 文件，替换用户全局 MCP 配置
      const tmpDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../data/.mcp-tmp');
      fs.mkdirSync(tmpDir, { recursive: true });
      mcpConfigFile = path.resolve(tmpDir, `mcp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`);
      fs.writeFileSync(mcpConfigFile, JSON.stringify({
        mcpServers: {
          director: {
            url: options.mcpServerUrl,
          },
        },
      }, null, 2), 'utf8');
      args.push('--mcp-config', mcpConfigFile);
    }
  }

  // 虚构对话历史：构建为真实交替 user/assistant 消息，经动态生成的 Pi 扩展
  // 在每次 LLM 调用前注入请求头部（参考 custom-first-control-prompt 的请求路径注入：
  // 零会话日志写入、字节级一致保持前缀缓存复用）。扩展文件随进程结束一并清理。
  let seedExtensionFile: string | null = null;
  const requestHistory = [
    ...(options.seedHistory ?? []),
    ...(options.contextHistory ?? []),
  ];
  if (requestHistory.length > 0) {
    seedExtensionFile = writeSeedExtension(requestHistory);
    if (seedExtensionFile) {
      args.push('--extension', seedExtensionFile);
    }
  }

  const env: Record<string, string> = {
    ...process.env as Record<string, string>,
    ...(options.env ?? {}),
  };
  const cleanupMcpConfig = () => {
    if (mcpConfigFile) {
      try {
        fs.rmSync(mcpConfigFile, { force: true });
      } catch {
        // 清理失败不应覆盖 Agent 的原始结果
      }
      mcpConfigFile = null;
    }
    if (isolatedAgentDir) {
      try {
        fs.rmSync(isolatedAgentDir, { recursive: true, force: true });
      } catch {
        // 清理失败不应覆盖 Agent 的原始结果
      }
      isolatedAgentDir = null;
    }
    if (seedExtensionFile) {
      try {
        fs.rmSync(seedExtensionFile, { force: true });
      } catch {
        // 清理失败不应覆盖 Agent 的原始结果
      }
      seedExtensionFile = null;
    }
  };

  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn('pi', args, {
        cwd: options.cwd ?? process.cwd(),
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      const errorMsg = (err as Error).message;
      cleanupMcpConfig();
      onEvent({ type: 'error', error: errorMsg });
      onEvent({ type: 'end' });
      return resolve({ exitCode: -1, error: errorMsg });
    }

    const emitEvent = (event: AgentStreamEvent) => {
      onEvent(event);
    };

    let idleTimer: NodeJS.Timeout | null = null;
    let settled = false;
    let idleTimedOut = false;
    let abortedBySignal = false;
    let timeoutError = '';
    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        idleTimedOut = true;
        timeoutError = `Agent 响应超时（${Math.max(1, Math.round(idleTimeoutMs / 1000))} 秒内未收到任何输出）`;
        emitTracked({ type: 'error', error: timeoutError });
        child.kill('SIGTERM');
        setTimeout(() => {
          if (child.exitCode === null) child.kill('SIGKILL');
        }, 3000).unref();
      }, idleTimeoutMs);
    };

    resetIdleTimer();

    if (options.signal) {
      options.signal.addEventListener('abort', () => {
        abortedBySignal = true;
        child.kill('SIGTERM');
      });
    }

    // 写入用户 prompt
    child.stdin?.write(prompt);
    child.stdin?.end();

    const rl = createInterface({
      input: child.stdout!,
      crlfDelay: Infinity,
    });

    let stderrBuffer = '';
    let emittedError = false;
    let sawOutput = false;
    let sawAgentEnd = false;
    const emitTracked = (event: AgentStreamEvent) => {
      if (event.type === 'error') emittedError = true;
      if (event.type === 'text' || event.type === 'thinking' || event.type === 'tool_call' || event.type === 'tool_result') sawOutput = true;
      emitEvent(event);
    };

    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      resetIdleTimer();
      try {
        const json = JSON.parse(trimmed);
        if (handlePiJsonEvent(json, emitTracked)) {
          sawAgentEnd = true;
          child.kill('SIGTERM');
        }
      } catch {
        // 非 JSON 行降级为 text delta
        sawOutput = true;
        emitTracked({ type: 'text', delta: line + '\n' });
      }
    });

    child.stderr?.on('data', (d: Buffer) => {
      stderrBuffer += d.toString();
    });

    child.on('close', (code, signal) => {
      if (settled) return;
      settled = true;
      if (idleTimer) clearTimeout(idleTimer);
      cleanupMcpConfig();
      const stderrText = stderrBuffer.trim();
      const expectedEndKill = sawAgentEnd && (
        code === 0 || code === null || code === 143 || signal === 'SIGTERM' || signal === 'SIGKILL'
      );
      let finalError: string | undefined;
      if (!emittedError && !abortedBySignal) {
        if (idleTimedOut) {
          finalError = timeoutError || 'Agent 响应超时';
          emitEvent({ type: 'error', error: finalError });
        } else if (code !== 0 && !expectedEndKill) {
          const exitInfo = code !== null
            ? `exit code ${String(code)}`
            : `signal ${signal ?? 'unknown'}`;
          finalError = stderrText || `Agent 进程异常退出（${exitInfo}）`;
          emitEvent({ type: 'error', error: finalError });
        } else if (code === 0 && !sawOutput) {
          finalError = stderrText ? `Agent 未返回有效内容：${stderrText}` : 'Agent 未返回有效内容';
          emitEvent({ type: 'error', error: finalError });
        }
      }
      emitEvent({ type: 'end' });
      resolve({
        exitCode: code,
        error: finalError ?? (code !== 0 && stderrText && !expectedEndKill ? stderrText : undefined),
      });
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      if (idleTimer) clearTimeout(idleTimer);
      cleanupMcpConfig();
      emitEvent({ type: 'error', error: err.message });
      emitEvent({ type: 'end' });
      resolve({ exitCode: -1, error: err.message });
    });
  });
}

/** 将 Pi 不同版本返回的工具参数统一为对象。 */
function normalizeToolArgs(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // 非 JSON 字符串参数保持为空对象，避免阻断 Agent 流
    }
  }
  return {};
}

/**
 * 为工具调用生成稳定指纹：优先使用 Pi 的调用 ID；无 ID 时按名称和参数排序序列化。
 * 用于过滤同一调用同时以 tool_execution_start/tool_call 到达的重复事件。
 */
export function toolCallFingerprint(tool: {
  id?: string;
  name: string;
  args?: Record<string, unknown>;
}): string {
  if (tool.id) return `id:${tool.id}`;

  const stable = (value: unknown): string => {
    if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
    if (value && typeof value === 'object') {
      return `{${Object.keys(value as Record<string, unknown>).sort().map(key => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`).join(',')}}`;
    }
    return JSON.stringify(value);
  };

  return `args:${tool.name}:${stable(tool.args ?? {})}`;
}

/**
 * 解析 Pi CLI --mode json 产生的事件
 */
export function handlePiJsonEvent(json: Record<string, unknown>, onEvent: (event: AgentStreamEvent) => void): boolean {
  if (json.type === 'agent_end') {
    return true;
  }

  if (json.type === 'message_end') {
    const message = json.message as Record<string, unknown> | undefined;
    if (message?.role === 'assistant' && message.stopReason === 'error') {
      const errorMessage = message.errorMessage;
      onEvent({
        type: 'error',
        error: typeof errorMessage === 'string' && errorMessage ? errorMessage : 'Agent 响应失败',
      });
    }
    return false;
  }

  // 1. 处理流式增量事件 (message_update -> text_delta / thinking_delta)
  if (json.type === 'message_update') {
    const ame = json.assistantMessageEvent as Record<string, unknown> | undefined;
    if (ame) {
      if (ame.type === 'text_delta' && typeof ame.delta === 'string') {
        onEvent({ type: 'text', delta: ame.delta });
        return false;
      }
      if (ame.type === 'thinking_delta' && typeof ame.delta === 'string') {
        onEvent({ type: 'thinking', delta: ame.delta });
        return false;
      }
    }
  }

  // 2. 处理标准 toolCall / toolResult。Pi 某些 MCP 版本会把工具包装成
  // mcp({ tool: 'director_generation_submit', args: { ... } })。
  if (json.type === 'tool_execution_start' || json.type === 'tool_call') {
    const rawName = String(json.toolName || json.name || json.tool || '');
    const rawArgs = normalizeToolArgs(json.args ?? json.arguments);
    const wrappedTool = rawName === 'mcp' && typeof rawArgs.tool === 'string'
      ? rawArgs.tool
      : undefined;
    const normalizedName = wrappedTool
      ? wrappedTool.replace(/^director_/, '').replace(/_/g, '.')
      : normalizePiToolName(rawName);
    const normalizedArgs = wrappedTool ? normalizeToolArgs(rawArgs.args) : rawArgs;
    onEvent({
      type: 'tool_call',
      tool: {
        id: (json.toolCallId || json.id || '') as string,
        name: normalizedName,
        args: normalizedArgs,
      },
    });
    return false;
  }

  if (json.type === 'tool_execution_end' || json.type === 'tool_result') {
    onEvent({
      type: 'tool_result',
      result: {
        id: (json.toolCallId || json.id || '') as string,
        name: normalizePiToolName(String(json.toolName || json.name || json.tool || '')),
        content: json.result ?? json.content,
      },
    });
    return false;
  }

  // 3. 处理整条 message。不同 Pi 版本可能将内容放在 message.content 或顶层 content。
  if (json.type === 'message') {
    const message = (json.message && typeof json.message === 'object' ? json.message : json) as Record<string, unknown>;
    const content = message.content ?? json.content;
    if (Array.isArray(content)) {
      for (const block of content) {
        if (!block || typeof block !== 'object') continue;
        const item = block as Record<string, unknown>;
        if (item.type === 'thinking' && typeof item.thinking === 'string') {
          onEvent({ type: 'thinking', delta: item.thinking });
        } else if (item.type === 'text' && typeof item.text === 'string') {
          onEvent({ type: 'text', delta: item.text });
        }
      }
      return false;
    }
    if (typeof content === 'string') {
      onEvent({ type: 'text', delta: content });
    }
    if (typeof message.thinking === 'string') {
      onEvent({ type: 'thinking', delta: message.thinking });
    }
    return false;
  }

  if (json.type === 'thinking') {
    onEvent({ type: 'thinking', delta: String(json.delta ?? json.content ?? '') });
    return false;
  }

  if (json.type === 'text') {
    onEvent({ type: 'text', delta: String(json.delta ?? json.content ?? '') });
    return false;
  }

  if (json.type === 'error') {
    onEvent({ type: 'error', error: String(json.error ?? json.message ?? 'Unknown agent error') });
  }
  return false;
}
