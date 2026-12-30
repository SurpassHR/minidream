import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { TraceItem } from '../api';
import { describeTraceTool, formatToolPayload, formatTraceDuration, type TraceToolCategory } from '../agentTrace';
import CodeBlock from './CodeBlock';
import {
  IconAlertCircle,
  IconChevronRight,
  IconFileText,
  IconPencil,
  IconSliders,
  IconSparkles,
  IconTerminal,
} from './Icons';

type TraceSegment =
  | { kind: 'text'; item: Extract<TraceItem, { kind: 'text' }> }
  | { kind: 'process'; id: string; items: Array<Extract<TraceItem, { kind: 'thinking' | 'tool' }>> };

function ToolCategoryIcon({ category, status }: { category: TraceToolCategory; status: 'running' | 'done' | 'error' }) {
  if (status === 'error') {
    return <IconAlertCircle className="trace-tool-icon is-error" size={13} strokeWidth={1.9} />;
  }
  if (category === 'file-read') {
    return <IconFileText className="trace-tool-icon is-file" size={13} strokeWidth={1.8} />;
  }
  if (category === 'file-edit') {
    return <IconPencil className="trace-tool-icon is-edit" size={13} strokeWidth={1.8} />;
  }
  if (category === 'command') {
    return <IconTerminal className="trace-tool-icon is-cmd" size={13} strokeWidth={1.95} />;
  }
  if (category === 'generation') {
    return <IconSparkles className="trace-tool-icon is-gen" size={13} strokeWidth={1.8} />;
  }
  return <IconSliders className="trace-tool-icon" size={13} strokeWidth={1.8} />;
}

function Chevron({ open }: { open: boolean }) {
  return <IconChevronRight className={`trace-chevron${open ? ' open' : ''}`} size={12} strokeWidth={2} />;
}

function TraceThinkingStep({
  item,
  now,
  live,
  renderMarkdown,
}: {
  item: Extract<TraceItem, { kind: 'thinking' }>;
  now: number;
  live: boolean;
  renderMarkdown: (content: string, animate?: boolean) => ReactNode;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const isRunning = live && item.endedAt === undefined;
  const elapsedMs = item.durationMs ?? Math.max(0, now - item.startedAt);
  const durationLabel = formatTraceDuration(elapsedMs);
  if (!item.content.trim()) return null;

  return (
    <div className="trace-step trace-step-thinking">
      <button type="button" className="trace-step-row trace-thinking-row" onClick={() => setOpen(v => !v)}>
        <span className="trace-step-label">
          {isRunning
            ? t('chat.trace.thinkingLive', { duration: durationLabel })
            : t('chat.trace.thinkingDone', { duration: durationLabel })}
        </span>
        {isRunning && <span className="trace-pulse-dot" />}
        <Chevron open={open} />
      </button>
      {open && (
        <div className="trace-thinking-body">
          {renderMarkdown(item.content, false)}
        </div>
      )}
    </div>
  );
}

function TraceToolStep({
  item,
  now,
  live,
}: {
  item: Extract<TraceItem, { kind: 'tool' }>;
  now: number;
  live: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const desc = useMemo(() => describeTraceTool(item.name, item.args), [item.name, item.args]);
  const isRunning = live && item.status === 'running';
  const elapsedMs = item.durationMs ?? Math.max(0, now - item.startedAt);
  const verb = String(t(desc.verbKey as never, desc.verbParams as never));
  const hasArgs = Boolean(item.args && Object.keys(item.args).length > 0);
  const hasResult = item.result !== undefined;

  return (
    <div className={`trace-step trace-step-tool${item.status === 'error' ? ' is-error' : ''}${isRunning ? ' is-running' : ''}`}>
      <button type="button" className="trace-step-row trace-tool-row" onClick={() => setOpen(v => !v)}>
        <ToolCategoryIcon category={desc.category} status={isRunning ? 'running' : item.status} />
        <span className="trace-tool-verb">{verb}</span>
        {desc.target && <code className="trace-tool-target">{desc.target}</code>}
        <span className="trace-tool-meta">
          {isRunning ? t('chat.trace.running') : item.status === 'error' ? t('chat.trace.failed') : formatTraceDuration(elapsedMs)}
        </span>
        <Chevron open={open} />
      </button>
      {open && (
        <div className="trace-tool-detail">
          {hasArgs && (
            <div className="trace-detail-section">
              <div className="trace-detail-label">{t('chat.trace.args')}</div>
              <CodeBlock content={formatToolPayload(item.args)} className="trace-code-block" defaultWrap />
            </div>
          )}
          {hasResult && (
            <div className="trace-detail-section">
              <div className="trace-detail-label">{t('chat.trace.result')}</div>
              <CodeBlock content={formatToolPayload(item.result)} className="trace-code-block" defaultWrap />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function TraceProcessGroup({
  items,
  now,
  live,
  renderMarkdown,
}: {
  items: Array<Extract<TraceItem, { kind: 'thinking' | 'tool' }>>;
  now: number;
  live: boolean;
  renderMarkdown: (content: string, animate?: boolean) => ReactNode;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(true);
  const firstItem = items[0]!;
  const lastItem = items[items.length - 1]!;
  const hasRunning = live && items.some(it => (it.kind === 'tool' ? it.status === 'running' : it.endedAt === undefined));
  const totalMs = hasRunning
    ? Math.max(0, now - firstItem.startedAt)
    : Math.max(0, (lastItem.endedAt ?? lastItem.startedAt) - firstItem.startedAt);
  const durationLabel = formatTraceDuration(totalMs);

  const activeItem = [...items].reverse().find(it => (it.kind === 'tool' ? it.status === 'running' : it.endedAt === undefined));
  const headerLabel = (() => {
    if (activeItem?.kind === 'tool') {
      const desc = describeTraceTool(activeItem.name, activeItem.args);
      const target = desc.target ? ` ${desc.target}` : '';
      return `${String(t(desc.runningKey as never))}${target}`;
    }
    if (activeItem?.kind === 'thinking') {
      return t('chat.trace.groupThinking');
    }
    return t('chat.trace.groupSummary', { count: items.length });
  })();

  if (items.length === 1 && firstItem.kind === 'thinking') {
    return <TraceThinkingStep item={firstItem} now={now} live={live} renderMarkdown={renderMarkdown} />;
  }

  return (
    <div className={`trace-group${open ? ' open' : ''}${hasRunning ? ' is-running' : ''}`}>
      <button type="button" className="trace-group-header" onClick={() => setOpen(v => !v)}>
        <span className="trace-group-title">{headerLabel}</span>
        {hasRunning && <span className="trace-pulse-dot" />}
        <span className="trace-group-duration">{durationLabel}</span>
        <Chevron open={open} />
      </button>
      {open && (
        <div className="trace-group-body">
          {items.map(item => (
            item.kind === 'thinking'
              ? <TraceThinkingStep key={item.id} item={item} now={now} live={live} renderMarkdown={renderMarkdown} />
              : <TraceToolStep key={item.id} item={item} now={now} live={live} />
          ))}
        </div>
      )}
    </div>
  );
}

export default function AgentTraceView({
  trace,
  live,
  suppressText = false,
  renderMarkdown,
}: {
  trace: TraceItem[];
  live: boolean;
  suppressText?: boolean;
  renderMarkdown: (content: string, animate?: boolean) => ReactNode;
}) {
  const hasOpenItem = live && trace.some(item => (item.kind === 'tool' ? item.status === 'running' : item.endedAt === undefined));
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!hasOpenItem) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [hasOpenItem]);

  const segments = useMemo<TraceSegment[]>(() => {
    const out: TraceSegment[] = [];
    let buffer: Array<Extract<TraceItem, { kind: 'thinking' | 'tool' }>> = [];
    const flush = () => {
      if (buffer.length === 0) return;
      out.push({ kind: 'process', id: `proc-${buffer[0]!.id}`, items: buffer });
      buffer = [];
    };
    for (const item of trace) {
      if (item.kind === 'text') {
        if (suppressText || !item.content.trim()) continue;
        flush();
        out.push({ kind: 'text', item });
      } else {
        if (item.kind === 'thinking' && !item.content.trim()) continue;
        buffer.push(item);
      }
    }
    flush();
    return out;
  }, [trace, suppressText]);

  if (segments.length === 0) return null;

  const lastTextId = [...segments].reverse().find(seg => seg.kind === 'text')?.item.id;

  return (
    <div className="agent-trace">
      {segments.map(seg => {
        if (seg.kind === 'text') {
          return (
            <div key={seg.item.id} className="trace-text-segment">
              {renderMarkdown(seg.item.content, live && seg.item.id === lastTextId && seg.item.endedAt === undefined)}
            </div>
          );
        }
        return (
          <TraceProcessGroup
            key={seg.id}
            items={seg.items}
            now={now}
            live={live}
            renderMarkdown={renderMarkdown}
          />
        );
      })}
    </div>
  );
}
