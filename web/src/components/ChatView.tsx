import Button from './Button';
import { useEffect, useState, useRef, useCallback, isValidElement, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkBreaks from 'remark-breaks';
import { useTranslation } from 'react-i18next';
import i18n from '../i18n';
import { openDraftLocation, type ChatMessage, type ChatStage, type GenerationOutput, type TaskItem, type ActionCardData, type WorkflowRoute, type ResponseBlock } from '../api';
import { resolveMediaKind } from '../mediaKind';
import BrandMark from './BrandMark';
import ImageLightbox, { type LightboxImage } from './ImageLightbox';
import { VideoPreview } from './VideoPreview';
import { getTaskMediaAspectRatio, getTaskMediaLayoutClass } from '../taskMediaRatio';
import { shouldRenderLegacyAssistantContent } from '../responseDisplay';
import { MentionText } from '../mentionText';
import { setMediaDragData } from '../mediaDrag';
import type { SessionAsset } from '../sessionAssets';
import VideoLightbox from './VideoLightbox';
import AgentTraceView from './AgentTraceView';
import TaskPreview from './TaskPreview';
import CodeBlock from './CodeBlock';
import {
  IconCheck,
  IconChevronDown,
  IconCopy,
  IconFolderOpen,
  IconGitBranch,
  IconPlay,
  IconRefresh,
  IconUndo,
} from './Icons';

/* ==================== 工具函数 ==================== */

/* ==================== 子组件 ==================== */

function AgentAvatar({ size = 28 }: { size?: number }) {
  return <BrandMark size={size} />;
}

/* ==================== Markdown 渲染 ==================== */

function extractNodeText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractNodeText).join('');
  if (isValidElement(node)) {
    const props = node.props as { children?: ReactNode };
    return extractNodeText(props.children);
  }
  return '';
}

function extractMarkdownCode(children: ReactNode): { content: string; language?: string } {
  if (isValidElement(children)) {
    const props = children.props as { className?: string; children?: ReactNode };
    const language = /(?:^|\s)language-([\w-]+)/.exec(props.className ?? '')?.[1];
    return { content: extractNodeText(props.children), ...(language ? { language } : {}) };
  }
  return { content: extractNodeText(children) };
}

function MarkdownPre({ children }: { children?: ReactNode }) {
  const { content, language } = extractMarkdownCode(children);
  return <CodeBlock content={content} language={language} className="markdown-code-block" />;
}

function MarkdownImg({ src, alt }: { src?: string; alt?: string }) {
  if (!src) return null;
  return (
    <img
      src={src}
      alt={alt ?? ''}
      loading="lazy"
      draggable
      onDragStart={event => setMediaDragData(event, {
        kind: 'image',
        url: src,
        ...(alt ? { filename: alt } : {}),
      })}
    />
  );
}

const MARKDOWN_COMPONENTS = { pre: MarkdownPre, img: MarkdownImg };

function MarkdownContent({ content, animate }: { content: string; animate?: boolean }) {
  // 流式 chunk 到达后直接渲染，保持 v1 的首字节体验；不再叠加二次打字机动画。
  return (
    <div className="markdown-body">
      <ReactMarkdown remarkPlugins={[remarkGfm, remarkBreaks]} components={MARKDOWN_COMPONENTS}>{content}</ReactMarkdown>
      {animate && <span className="cursor-blink" />}
    </div>
  );
}

/* ==================== 思维链（可折叠） ==================== */

function ThinkingChain({
  thinking,
  durationMs,
  live,
  display = 'collapsed',
}: {
  thinking: string;
  durationMs?: number;
  live: boolean;
  display?: 'collapsed' | 'visible';
}) {
  const [expanded, setExpanded] = useState(display === 'visible');
  const [elapsed, setElapsed] = useState(0);
  const startRef = useRef(Date.now());

  useEffect(() => {
    setExpanded(display === 'visible');
  }, [display]);

  useEffect(() => {
    if (!live) return;
    startRef.current = Date.now();
    const timer = setInterval(() => {
      setElapsed(Math.floor((Date.now() - startRef.current) / 1000));
    }, 500);
    return () => clearInterval(timer);
  }, [live]);

  if (!thinking.trim()) return null;

  const seconds = durationMs ? Math.round(durationMs / 1000) : elapsed;

  return (
    <div className={`thinking-chain${expanded ? ' expanded' : ''}`}>
      <Button className="thinking-toggle" onClick={() => setExpanded(e => !e)}>
        <IconChevronDown className="thinking-icon" size={14} strokeWidth={2} />
        <span className="thinking-label">
          {live
            ? i18n.t('chat.thinkingLive', { s: elapsed })
            : seconds > 0
              ? i18n.t('chat.thinkingDone', { s: seconds })
              : i18n.t('chat.thinkingProcess')}
        </span>
        {live && (
          <span className="thinking-dots">
            <i /><i /><i />
          </span>
        )}
      </Button>
      {expanded && (          <div className="thinking-logs">
          <div className="thinking-body">
            <ReactMarkdown remarkPlugins={[remarkGfm, remarkBreaks]} components={MARKDOWN_COMPONENTS}>{thinking}</ReactMarkdown>
          </div>
        </div>
      )}
    </div>
  );
}

function ResponseBlockView({ block }: { block: ResponseBlock }) {
  const content = block.format === 'code' ? (
    <CodeBlock
      content={block.content}
      language={block.language}
      className="response-code-block"
      defaultWrap
    />
  ) : block.format === 'markdown' ? (
    <MarkdownContent content={block.content} />
  ) : (
    <div className="response-block-plain">{block.content}</div>
  );

  if (block.container === 'collapsible') {
    return (
      <details className="response-block response-block-collapsible" open={block.defaultOpen}>
        <summary>{block.label || (block.type === 'thinking' ? i18n.t('chat.thinkingProcess') : i18n.t('chat.replyContent'))}</summary>
        <div className="response-block-content">{content}</div>
      </details>
    );
  }
  return (
    <div className="response-block response-block-text">
      {block.label && <div className="response-block-label">{block.label}</div>}
      {content}
    </div>
  );
}

function responseBlockOrder(block: ResponseBlock): number {
  if (typeof block.order === 'number') return block.order;
  return block.type === 'thinking' || block.id === '__thinking__' ? -1 : Number.MAX_SAFE_INTEGER;
}

function ResponseBlocksView({ blocks }: { blocks: ResponseBlock[] }) {
  const sorted = [...blocks].sort((a, b) => responseBlockOrder(a) - responseBlockOrder(b));
  return (
    <div className="response-blocks">
      {sorted.map(block => <ResponseBlockView key={block.id} block={block} />)}
    </div>
  );
}

/* ==================== 工具调用状态卡片 ==================== */

function routeIntentLabel(intent: WorkflowRoute['intent']): string {
  switch (intent) {
    case 'image_upscale': return i18n.t('chat.intentUpscale');
    case 'image_to_image': return i18n.t('chat.intentImg2Img');
    case 'image_to_video': return i18n.t('chat.intentImg2Vid');
    case 'text_to_video': return i18n.t('chat.intentTxt2Vid');
    case 'text_to_image': return i18n.t('chat.intentTxt2Img');
    default: return i18n.t('chat.intentUnknown');
  }
}

function workflowLabel(id: string): string {
  if (id === 'image_seedvr2_upscale') return i18n.t('chat.wfSeedvr2');
  if (id === 'image_krea2_turbo_t2i') return i18n.t('chat.wfKrea2');
  if (id.includes('video-minimax')) return i18n.t('chat.wfMinimax');
  return id;
}

function extractGenerationPrompts(message: ChatMessage): string[] {
  const prompts = [...(message.generationPrompts || [])];
  for (const call of message.toolCalls || []) {
    const args = call.args || {};
    const nested = call.name === 'mcp' && typeof args.tool === 'string'
      ? (args.args && typeof args.args === 'object' ? args.args as Record<string, unknown> : {})
      : args;
    const isGenerationSubmit = call.name === 'generation.submit'
      || call.name.endsWith('.generation.submit')
      || (call.name === 'mcp' && String(args.tool).endsWith('generation_submit'));
    const prompt = typeof nested.prompt === 'string' ? nested.prompt.trim() : '';
    if (isGenerationSubmit && prompt && !prompts.includes(prompt)) prompts.push(prompt);
  }
  return prompts;
}

function GenerationPromptView({ prompts }: { prompts: string[] }) {
  if (!prompts.length) return null;
  return (
    <div className="generation-prompt-list">
      {prompts.map((prompt, index) => (
        <div className="generation-prompt" key={`${index}-${prompt.slice(0, 24)}`}>
          <div className="generation-prompt-title">{prompts.length > 1 ? i18n.t('chat.generationPromptN', { n: index + 1 }) : i18n.t('chat.generationPrompt')}</div>
          <pre className="generation-prompt-code"><code>{prompt}</code></pre>
        </div>
      ))}
    </div>
  );
}

function RouteSummaryView({ routes }: { routes: WorkflowRoute[] }) {
  if (!routes.length) return null;
  return (
    <div className="route-summary-list">
      {routes.map((route, index) => (
        <div className="route-summary" key={route.taskId ?? `${route.requestedWorkflowId}-${route.finalWorkflowId}-${index}`}>
          <div className="route-summary-title">
            <span className="route-summary-icon">↗</span>
            <span>{i18n.t('chat.routeTitle')}</span>
            <span className="route-summary-status">{route.forced ? i18n.t('chat.routeForced') : i18n.t('chat.routeChosen')}</span>
          </div>
          <div className="route-summary-flow">
            <span>{routeIntentLabel(route.intent)}</span>
            <span className="route-summary-arrow">→</span>
            {route.requestedWorkflowId !== route.finalWorkflowId && (
              <>
                <span className="route-summary-requested">{workflowLabel(route.requestedWorkflowId)}</span>
                <span className="route-summary-arrow">→</span>
              </>
            )}
            <strong>{workflowLabel(route.finalWorkflowId)}</strong>
          </div>
          <div className="route-summary-meta">
            {[
              i18n.t('chat.refImages', { count: route.referenceImageCount }),
              route.referenceVideoCount > 0 ? i18n.t('chat.refVideos', { count: route.referenceVideoCount }) : '',
            ].filter(Boolean).join(' · ')}
            {' · '}
            {route.reason}
          </div>
        </div>
      ))}
    </div>
  );
}

/* ==================== 生成占位动画（复刻即梦，仅渐变动画容器） ==================== */

/** 单一任务的渐变动画容器：排队/生成中显示，完成后淡出让位给图像 */
function TaskLoadingMedia({
  queued,
  percent,
  onCancel,
  cancelLabel,
  taskId,
}: {
  queued: boolean;
  percent: number;
  onCancel?: () => void;
  cancelLabel?: string;
  taskId?: string;
}) {
  return (
    <div className="task-card-media task-card-media-loading">
      <div className="task-loading-glow" />
      <video
        className="task-loading-animation"
        src="/assets/record-loading-animation.mp4"
        autoPlay
        loop
        muted
        playsInline
        preload="auto"
      />
      <TaskPreview taskId={taskId} className="task-loading-preview" alt="" />
      <span className="task-progress-badge">
        {queued ? i18n.t('chat.queuing') : i18n.t('chat.generatingPercent', { percent: Math.round(percent) })}
      </span>
      {onCancel && (
        <Button className="task-cancel task-cancel-overlay" onClick={onCancel}>
          {cancelLabel ?? i18n.t('chat.cancelTask')}
        </Button>
      )}
    </div>
  );
}

/** 气泡下方的任务媒体区域：进行中渲染渐变动画，完成后交叉过渡到图像 */
function TaskMediaRegion({
  tasks,
  legacyStage,
  done,
  outputs,
  onCancelTask,
  onCancelJob,
  jobId,
  onOpenImage,
}: {
  tasks: TaskItem[];
  legacyStage?: ChatStage;
  done: boolean;
  outputs: GenerationOutput[];
  onCancelTask?: (taskId: string) => void;
  onCancelJob?: (jobId: string) => void;
  jobId?: string;
  onOpenImage?: (img: LightboxImage) => void;
}) {
  const activeTask = tasks.find(t => t.status === 'queued' || t.status === 'running');
  const anyTaskActive = Boolean(activeTask);
  // 旧 stage 兼容：存在 task stage 且未取消即视为进行中
  const legacyActive = Boolean(legacyStage && !legacyStage.cancelled && !done);

  const isActive = anyTaskActive || legacyActive;
  const mediaTask = activeTask ?? tasks.find(task => task.outputs?.length || task.generationParams || task.params);
  const outputParams = mediaTask?.outputs?.find(output => output.kind === 'image' && output.generation?.params)?.generation?.params
    ?? outputs.find(output => output.kind === 'image' && output.generation?.params)?.generation?.params;
  const mediaRatioSource = mediaTask || outputParams ? { ...mediaTask, outputParams } : undefined;
  const [loadedImageRatio, setLoadedImageRatio] = useState<string>();
  const mediaAspectRatio = loadedImageRatio ?? getTaskMediaAspectRatio(mediaRatioSource);
  const mediaLayoutClass = mediaAspectRatio ? 'has-aspect-ratio' : getTaskMediaLayoutClass(mediaRatioSource);

  // 任务从进行中 -> 完成时，保留动画容器播放淡出，再卸载
  const [leaving, setLeaving] = useState(false);
  const prevActiveRef = useRef(isActive);
  const outputsCountRef = useRef(outputs.length);
  outputsCountRef.current = outputs.length;
  useEffect(() => {
    const wasActive = prevActiveRef.current;
    prevActiveRef.current = isActive;
    if (wasActive && !isActive && outputsCountRef.current > 0) {
      setLeaving(true);
      const t = setTimeout(() => setLeaving(false), 650);
      return () => clearTimeout(t);
    }
    if (isActive) setLeaving(false);
  }, [isActive]);

  const showLoading = isActive || leaving;
  if (!showLoading && outputs.length === 0) return null;

  // 进行中的任务数据（取第一个 active 任务或 legacy stage）
  let queued = false;
  let percent = 5;
  let cancelFn: (() => void) | undefined;
  let cancelLabel: string | undefined;
  let previewTaskId: string | undefined;
  if (activeTask) {
    queued = activeTask.status === 'queued';
    previewTaskId = activeTask.id;
    const activeStage =
      activeTask.stages.find(s => s.status === 'active') || activeTask.stages[activeTask.stages.length - 1];
    percent = activeStage?.progress ?? (queued ? 0 : 5);
    if (onCancelTask) {
      cancelFn = () => onCancelTask(activeTask!.id);
      cancelLabel = i18n.t('chat.cancelTask');
    }
  } else if (legacyStage && !legacyStage.cancelled) {
    queued = Boolean(legacyStage.queued);
    const p = legacyStage.progress ?? { completed: 0, total: 1 };
    percent = Math.min(100, (p.completed / Math.max(1, p.total)) * 100);
    if (onCancelJob && jobId) {
      cancelFn = () => onCancelJob(jobId);
      cancelLabel = i18n.t('chat.cancelGeneration');
    }
  }

  return (
    <div
      className={`task-media-region${leaving ? ' leaving' : ''}${showLoading ? ` has-loading ${mediaLayoutClass}` : ''}`}
      style={mediaAspectRatio ? { '--task-media-aspect-ratio': mediaAspectRatio } as CSSProperties : undefined}
    >
      {/* 底层：生成结果（完成后淡入） */}
      {outputs.length > 0 && <GenerationOutputsView outputs={outputs} onOpenImage={onOpenImage} onMediaRatio={(width, height) => setLoadedImageRatio(`${width} / ${height}`)} />}
      {/* 上层：渐变动画覆盖（进行中显示，完成时淡出让位） */}
      {showLoading && (
        <TaskLoadingMedia
          queued={queued}
          percent={percent}
          onCancel={cancelFn}
          cancelLabel={cancelLabel}
          taskId={previewTaskId}
        />
      )}
    </div>
  );
}

/* ==================== 动作卡片 (ActionCard) ==================== */

function ActionCardItem({
  card,
  onAction,
}: {
  card: ActionCardData;
  onAction?: (card: ActionCardData) => void;
}) {
  return (
    <div className="action-card">
      <div className="action-card-head">
        <div className="action-card-badge">{i18n.t('chat.actionCardBadge')}</div>
        <div className="action-card-title">{card.title}</div>
      </div>
      <div className="action-card-prompt">{card.prompt}</div>
      {card.workflowId && (
        <div className="action-card-meta">
          <span>{i18n.t('chat.workflowColon', { id: card.workflowId })}</span>
        </div>
      )}
      <div className="action-card-foot">
        <Button variant="primary" size="sm" className="action-card-submit-btn" onClick={() => onAction?.(card)}>
          <IconPlay size={12} />
          {i18n.t('chat.oneClickGenerate')}
        </Button>
      </div>
    </div>
  );
}

/* ==================== 生成结果渲染 ==================== */

/** 从草稿文件 URL 中提取 id（非草稿产物返回 null，不展示打开位置按钮） */
function draftIdOf(url?: string): string | null {
  const m = url?.match(/\/api\/drafts\/([^/]+)\/file/);
  return m ? (m[1] ?? null) : null;
}

function GenerationOutputsView({
  outputs,
  onOpenImage,
  onMediaRatio,
}: {
  outputs: GenerationOutput[];
  onOpenImage?: (img: LightboxImage) => void;
  onMediaRatio?: (width: number, height: number) => void;
}) {
  if (!outputs?.length) return null;
  const images = outputs.filter(o => o.kind === 'image');
  const videos = outputs.filter(o => o.kind === 'video');
  const texts = outputs.filter(o => o.kind === 'text');
  const scalars = outputs.filter(o => o.kind === 'number' || o.kind === 'boolean');

  return (
    <div className="generation-results">
      {images.length > 0 && (
        <div className="result-grid">
          {images.map((img, i) => {
            const draftId = draftIdOf(img.url);
            const alt = img.label ?? i18n.t('chat.generatedImageAlt', { n: i + 1 });
            return (
              <figure key={`${img.url ?? i}`} className="result-figure">
                <div className="result-media">
                  <img
                    className="result-img"
                    src={img.url}
                    alt={alt}
                    loading="lazy"
                    draggable
                    onDragStart={event => {
                      if (!img.url) return;
                      setMediaDragData(event, {
                        kind: 'image',
                        url: img.url,
                        filename: img.label || alt,
                        ...(img.generation ? { generation: img.generation } : {}),
                      });
                    }}
                    onLoad={event => {
                      const image = event.currentTarget;
                      if (image.naturalWidth > 0 && image.naturalHeight > 0) {
                        onMediaRatio?.(image.naturalWidth, image.naturalHeight);
                      }
                    }}
                    onClick={() => {
                      if (img.url) onOpenImage?.({ url: img.url, alt, generation: img.generation });
                    }}
                  />
                  {draftId && (
                    <Button
                      className="result-open-location"
                      title={i18n.t('chat.openLocation')}
                      aria-label={i18n.t('chat.openLocation')}
                      onClick={e => {
                        e.stopPropagation();
                        void openDraftLocation(draftId).catch(() => undefined);
                      }}
                    >
                      <IconFolderOpen size={14} strokeWidth={1.75} />
                    </Button>
                  )}
                </div>
                {img.label && <figcaption>{img.label}</figcaption>}
              </figure>
            );
          })}
        </div>
      )}
      {videos.length > 0 && (
        <div className="result-videos">
          {videos.map((v, i) => (
            <div key={`${v.url ?? i}`} className="result-video-wrap">
              {v.url && <VideoPreview className="result-video" src={v.url} onMediaRatio={onMediaRatio} />}
              {v.label && <div className="result-video-label">{v.label}</div>}
            </div>
          ))}
        </div>
      )}
      {texts.length > 0 && (
        <div className="result-texts">
          {texts.map((t, i) => (
            <pre key={i} className="result-text">{t.text ?? t.value}</pre>
          ))}
        </div>
      )}
      {scalars.length > 0 && (
        <div className="result-scalars">
          {scalars.map((output, index) => (
            <div className="result-scalar" key={`${output.filename ?? output.kind}-${index}`}>
              {output.label && <span className="result-scalar-label">{output.label}</span>}
              <code>{output.text ?? String(output.value ?? '')}</code>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ==================== 助手消息主体 ==================== */

function AssistantMessageBody({
  message,
  live,
  onRegenerate,
  onActionCard,
  index,
}: {
  message: ChatMessage;
  live: boolean;
  onRegenerate?: (index: number) => void;
  onActionCard?: (card: ActionCardData) => void;
  index: number;
}) {
  // 1. 新流式架构属性
  const hasThinking = Boolean(message.thinking && message.thinking.length > 0);
  const thinkingDisplay = message.responsePolicy?.thinking === 'visible' ? 'visible' : 'collapsed';
  const responseBlocks = message.responseBlocks || [];
  const hasResponseBlocks = responseBlocks.length > 0;
  const customResponseActive = message.responseProtocolActive === true;
  const hasResponseThinking = responseBlocks.some(block => block.type === 'thinking');
  const trace = message.trace || [];
  const hasTrace = trace.length > 0;
  const hasTraceThinking = trace.some(item => item.kind === 'thinking');
  const hasTraceText = trace.some(item => item.kind === 'text' && item.content.trim().length > 0);
  const visibleResponseBlocks = hasTraceThinking
    ? responseBlocks.filter(block => block.type !== 'thinking' && block.id !== '__thinking__')
    : responseBlocks;
  const hasTasks = Boolean(message.tasks && message.tasks.length > 0);
  const hasRoutes = Boolean(message.routes && message.routes.length > 0);
  const generationPrompts = extractGenerationPrompts(message);
  const hasGenerationPrompts = generationPrompts.length > 0;
  const hasActionCards = Boolean(message.actionCards && message.actionCards.length > 0);

  // 旧 stage 兼容（仅用于思考日志/错误展示）
  const stages = message.stages;
  const legacyThinkingLogs = stages?.flatMap(s => (s.type === 'thinking' ? s.logs ?? [] : [])) ?? [];
  const legacyTaskStage = stages?.find(s => s.type === 'task');
  const legacyErrorStage = stages?.find(s => s.type === 'error');
  const failedTasks = (message.tasks ?? []).filter(t => t.status === 'failed' || t.status === 'interrupted' || t.status === 'canceled');

  return (
    <div className="assistant-stages">
      {hasTrace && (
        <AgentTraceView
          trace={trace}
          live={live}
          suppressText={customResponseActive || hasResponseBlocks}
          renderMarkdown={(content, animate) => <MarkdownContent content={content} animate={animate} />}
        />
      )}

      {visibleResponseBlocks.length > 0 && <ResponseBlocksView blocks={visibleResponseBlocks} />}

      {/* 思考链 (Thinking Chain) */}
      {!hasTrace && !customResponseActive && !hasResponseBlocks && !hasResponseThinking && hasThinking && (
        <ThinkingChain
          thinking={message.thinking!}
          durationMs={message.thinkingDurationMs}
          live={live && !message.content && !hasTasks}
          display={thinkingDisplay}
        />
      )}

      {/* 旧版 Thinking 兼容 */}
      {!hasTrace && !customResponseActive && !hasResponseBlocks && !hasThinking && legacyThinkingLogs.length > 0 && (
        <div className="thinking-chain">
          <div className="thinking-logs">
            {legacyThinkingLogs.map((log, i) => (
              <div key={i} className="thinking-log-item">
                <span className="thinking-step">{i + 1}</span>
                <span className="thinking-text">{log}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 生成提示词预览：在工作流路由和任务状态之前展示 */}
      {!customResponseActive && !hasResponseBlocks && hasGenerationPrompts && <GenerationPromptView prompts={generationPrompts} />}

      {/* 工作流路由摘要 */}
      {!customResponseActive && !hasResponseBlocks && hasRoutes && <RouteSummaryView routes={message.routes!} />}

      {/* 动作建议卡片 (Action Cards) */}
      {hasActionCards && (
        <div className="action-cards-container">
          {message.actionCards!.map((card, idx) => (
            <ActionCardItem key={idx} card={card} onAction={onActionCard} />
          ))}
        </div>
      )}

      {/* 正文内容 (Markdown 打字机) */}
      {(!hasTrace || !hasTraceText) && shouldRenderLegacyAssistantContent(message.content, customResponseActive, hasResponseBlocks) ? (
        <MarkdownContent content={message.content} animate={live} />
      ) : (
        /* 当既没有内容、没有思维链、也没有任务时，在气泡内显示平滑呼吸打字指示器 */
        !hasTrace && !customResponseActive && !hasResponseBlocks && !hasThinking && !hasTasks && !legacyThinkingLogs.length && !legacyTaskStage && live && (
          <div className="chat-typing-inline">
            <span className="chat-typing">
              <i />
              <i />
              <i />
            </span>
          </div>
        )
      )}

      {/* 错误展示 */}
      {legacyErrorStage && <div className="chat-error">{legacyErrorStage.logs?.join('\n')}</div>}
      {failedTasks.map(task => (
        task.status === 'canceled' ? (
          <div key={task.id} className="chat-error" role="status">
            {i18n.t('chat.taskCanceled', { model: task.workflowId })}
          </div>
        ) : (
          <details key={task.id} className="chat-error chat-error-collapsible">
            <summary>{i18n.t('chat.taskFailedSummary', { model: task.workflowId })}</summary>
            <div className="chat-error-detail">{task.error || i18n.t('chat.taskFailedUnknown')}</div>
          </details>
        )
      ))}

      {/* 底部操作区（重新生成） */}
      {!live && (
        <div className="chat-done-actions">
          <CopyMessageButton text={message.content} />
          <Button variant="ghost" size="sm" className="chat-regenerate" onClick={() => onRegenerate?.(index)}>
            <IconRefresh size={13} strokeWidth={1.85} />
            {i18n.t('chat.regenerate')}
          </Button>
        </div>
      )}
    </div>
  );
}

/* ==================== 提取助手消息中的生成产物 ==================== */
function extractOutputs(message: ChatMessage): GenerationOutput[] {
  const outputs: GenerationOutput[] = [];
  if (message.tasks) {
    for (const t of message.tasks) {
      if (t.outputs) {
        for (const out of t.outputs) {
          outputs.push({
            kind: resolveMediaKind(out.kind, out.filename, out.url),
            url: out.url,
            filename: out.filename,
            text: out.text,
            value: out.value,
            generation: out.generation,
          });
        }
      }
    }
  }
  if (message.stages) {
    for (const s of message.stages) {
      if (s.outputs) outputs.push(...s.outputs);
    }
  }
  return outputs;
}

/* ==================== 消息操作 ==================== */

function CopyMessageButton({ text, disabled, className = 'chat-message-copy' }: {
  text: string;
  disabled?: boolean;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      textarea.remove();
    }
    setCopied(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setCopied(false), 1500);
  };
  const label = copied ? i18n.t('chat.copied') : i18n.t('chat.copyMessage');
  return (
    <Button
      type="button"
      className={className}
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={event => {
        event.stopPropagation();
        void copy();
      }}
    >
      {copied ? (
        <IconCheck size={13} strokeWidth={2.1} />
      ) : (
        <IconCopy size={13} strokeWidth={1.8} />
      )}
    </Button>
  );
}

function ForkMessageButton({ onFork, disabled }: { onFork: () => void; disabled?: boolean }) {
  return (
    <Button
      type="button"
      className="chat-message-fork"
      title={i18n.t('chat.forkMessage')}
      aria-label={i18n.t('chat.forkMessage')}
      disabled={disabled}
      onClick={event => {
        event.stopPropagation();
        onFork();
      }}
    >
      <IconGitBranch size={13} strokeWidth={1.8} />
    </Button>
  );
}

function RevertMessageButton({ onRevert, disabled }: { onRevert: () => void; disabled?: boolean }) {
  return (
    <Button
      type="button"
      className="chat-message-revert"
      title={i18n.t('chat.revertMessage')}
      aria-label={i18n.t('chat.revertMessage')}
      disabled={disabled}
      onClick={event => {
        event.stopPropagation();
        onRevert();
      }}
    >
      <IconUndo size={13} strokeWidth={1.85} />
    </Button>
  );
}

function UserMessageBubble({
  message,
  index,
  onFork,
  onRevert,
  assets,
  onOpenAsset,
  disabled,
}: {
  message: ChatMessage;
  index: number;
  onFork?: (index: number) => void;
  onRevert?: (index: number) => void;
  assets?: SessionAsset[];
  onOpenAsset?: (asset: SessionAsset) => void;
  disabled?: boolean;
}) {
  return (
    <div className="chat-user-message-wrap">
      <div className="chat-bubble user">
        <div className="bubble-content">
          <MentionText
            value={message.content}
            assets={assets ?? []}
            onOpen={asset => onOpenAsset?.(asset)}
            tokenClassName="chat-mention-token"
          />
        </div>
      </div>
      <div className="chat-message-actions">
        <CopyMessageButton text={message.content} disabled={disabled} />
        {onFork && <ForkMessageButton onFork={() => onFork(index)} disabled={disabled} />}
        {onRevert && <RevertMessageButton onRevert={() => onRevert(index)} disabled={disabled} />}
      </div>
    </div>
  );
}

/* ==================== 主组件 ==================== */

export default function ChatView({
  messages,
  liveIndex,
  resetKey,
  onRegenerate,
  onSelectVersion,
  onCancelJob,
  onCancelTask,
  onActionCard,
  onForkMessage,
  onRevertMessage,
  sessionAssets = [],
  actionsDisabled,
}: {
  messages: ChatMessage[];
  liveIndex?: number | null;
  resetKey?: string;
  onRegenerate?: (index: number) => void;
  onSelectVersion?: (index: number, versionIndex: number) => void;
  onCancelJob?: (jobId: string) => void;
  onCancelTask?: (taskId: string) => void;
  onActionCard?: (card: ActionCardData) => void;
  onForkMessage?: (index: number) => void;
  onRevertMessage?: (index: number) => void;
  sessionAssets?: SessionAsset[];
  actionsDisabled?: boolean;
}) {
  const bottomRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);
  const [lightbox, setLightbox] = useState<LightboxImage | null>(null);
  const [mentionPreview, setMentionPreview] = useState<SessionAsset | null>(null);

  const scrollToBottom = useCallback(() => {
    // 直接定位到底部，进入页面/切换会话时不播放入场滚动动画
    const container = bottomRef.current?.closest('.chat-scroll') as HTMLElement | null;
    if (container) {
      container.scrollTop = container.scrollHeight;
    } else {
      bottomRef.current?.scrollIntoView({ block: 'end' });
    }
  }, []);

  // 只有用户当前位于底部附近时才保持自动跟随；上滚查看历史后不再强制贴底。
  useEffect(() => {
    const container = bottomRef.current?.closest('.chat-scroll') as HTMLElement | null;
    if (!container) return;
    const updateStick = () => {
      const distance = container.scrollHeight - container.scrollTop - container.clientHeight;
      stickToBottomRef.current = distance <= 32;
    };
    updateStick();
    container.addEventListener('scroll', updateStick, { passive: true });
    return () => container.removeEventListener('scroll', updateStick);
  }, []);

  useEffect(() => {
    stickToBottomRef.current = true;
    scrollToBottom();
  }, [resetKey, scrollToBottom]);

  useEffect(() => {
    if (!stickToBottomRef.current) return;
    scrollToBottom();
  }, [messages, scrollToBottom]);

  return (
    <div className="chat">
      {messages.map((m, i) => {
        const outputs = extractOutputs(m);
        const legacyTaskStage = m.stages?.find(s => s.type === 'task');
        const legacyDoneStage = m.stages?.find(s => s.type === 'done');
        // 任务是否已全部结束（新式任务全部非 queued/running，或旧式已 done/取消）
        const allTasksDone =
          (m.tasks?.length ?? 0) > 0
            ? m.tasks!.every(t => t.status !== 'queued' && t.status !== 'running')
            : Boolean(legacyDoneStage || legacyTaskStage?.cancelled);
        const hasAnyTask = (m.tasks?.length ?? 0) > 0 || Boolean(legacyTaskStage);

        return m.role === 'user' ? (
          <div key={i} className="chat-row user">
            <UserMessageBubble
              message={m}
              index={i}
              onFork={onForkMessage}
              onRevert={onRevertMessage}
              assets={sessionAssets}
              onOpenAsset={setMentionPreview}
              disabled={actionsDisabled}
            />
          </div>
        ) : (
          <div key={i} className="chat-row assistant">
            <div className="chat-avatar">
              <AgentAvatar />
            </div>
            <div className="chat-assistant-container">
              {/* 对话气泡：包含思维链、导演阐述文字 */}
              <div className="chat-assistant-bubble-wrap">
                {m.versions && m.versions.length > 1 && (
                  <div className="chat-version-switch">
                    <button
                      type="button"
                      className="chat-version-arrow"
                      disabled={actionsDisabled || (m.versionIndex ?? 0) <= 0}
                      title={i18n.t('chat.previousVersion')}
                      aria-label={i18n.t('chat.previousVersion')}
                      onClick={() => onSelectVersion?.(i, (m.versionIndex ?? 0) - 1)}
                    >
                      ‹
                    </button>
                    <span className="chat-version-count">{(m.versionIndex ?? 0) + 1} / {m.versions.length}</span>
                    <button
                      type="button"
                      className="chat-version-arrow"
                      disabled={actionsDisabled || (m.versionIndex ?? 0) >= m.versions.length - 1}
                      title={i18n.t('chat.nextVersion')}
                      aria-label={i18n.t('chat.nextVersion')}
                      onClick={() => onSelectVersion?.(i, (m.versionIndex ?? 0) + 1)}
                    >
                      ›
                    </button>
                  </div>
                )}
                <div className="chat-bubble assistant">
                <AssistantMessageBody
                  message={m}
                  live={liveIndex === i || (!m.content && !m.tasks?.length && !m.stages?.length)}
                  onRegenerate={onRegenerate}
                  onActionCard={onActionCard}
                  index={i}
                />
                </div>
              </div>

              {/* 气泡下方的任务媒体区域：生成中渐变动画 → 完成后过渡到图像 */}
              {hasAnyTask && (
                <TaskMediaRegion
                  tasks={m.tasks ?? []}
                  legacyStage={legacyTaskStage}
                  done={allTasksDone}
                  outputs={outputs}
                  onCancelTask={onCancelTask}
                  onCancelJob={onCancelJob}
                  jobId={m.jobId}
                  onOpenImage={setLightbox}
                />
              )}

              {/* 无任务的纯媒体消息（旧版 done 产物）仍独立全宽展示 */}
              {!hasAnyTask && outputs.length > 0 && (
                <GenerationOutputsView outputs={outputs} onOpenImage={setLightbox} />
              )}
            </div>
          </div>
        );
      })}
      <div ref={bottomRef} />
      {lightbox && <ImageLightbox image={lightbox} onClose={() => setLightbox(null)} />}
      {mentionPreview && createPortal(
        mentionPreview.kind === 'image' ? (
          <ImageLightbox
            image={{ url: mentionPreview.url, alt: mentionPreview.name, generation: mentionPreview.generation }}
            onClose={() => setMentionPreview(null)}
          />
        ) : (
          <VideoLightbox
            src={mentionPreview.url}
            name={mentionPreview.name}
            generation={mentionPreview.generation}
            onClose={() => setMentionPreview(null)}
          />
        ),
        document.body,
      )}
    </div>
  );
}
