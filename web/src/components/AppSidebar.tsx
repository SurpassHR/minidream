import Button from './Button';
import { useEffect, useState, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '../i18n';
import type { RailItem, TaskItem } from '../api';
import BrandMark from './BrandMark';
import SessionTaskIndicator from './SessionTaskIndicator';

export interface Conversation {
  id: string;
  title: string;
  updatedAt?: number;
  canvasId?: string;
}

function NavIcon({ id }: { id: string }) {
  const stroke = {
    stroke: 'currentColor',
    strokeWidth: 1.5,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
  } as const;
  const common = { width: 17, height: 17, viewBox: '0 0 20 20', fill: 'none' } as const;
  switch (id) {
    case 'inspiration':
      return (
        <svg {...common} {...stroke}>
          <path d="M7 7.5a5 5 0 0 1 10 0c0 1.6-.8 2.8-1.5 3.8-.5.7-.8 1.2-.9 2h-5.2c-.1-.8-.4-1.3-.9-2-.7-1-1.5-2.2-1.5-3.8Z" />
          <path d="M8.8 15.2h4.4M9.9 17.7h2.2" />
        </svg>
      );
    case 'generate':
      return (
        <svg {...common}>
          <path d="M11.5 2.2l.8 2.1 2.1.8-2.1.8-.8 2.1-.8-2.1-2.1-.8 2.1-.8.8-2.1Z" fill="currentColor" />
          <path d="M14.6 8.4 6.4 16.6" {...stroke} />
        </svg>
      );
    case 'drafts':
      return (
        <svg {...common} {...stroke}>
          <path d="M13 2.5H6.5A1.5 1.5 0 0 0 5 4v12a1.5 1.5 0 0 0 1.5 1.5h7A1.5 1.5 0 0 0 15 16V5.5L13 2.5Z" />
          <path d="M13 2.5v3h3M7.5 10.5h5M7.5 13h5M7.5 15.5h3" />
        </svg>
      );
    case 'assets':
      return (
        <svg {...common} {...stroke}>
          <path d="M2.8 6.6c0-.8.6-1.4 1.4-1.4h3l1.6 1.7h6.8c.8 0 1.4.6 1.4 1.4v6.7c0 .8-.6 1.4-1.4 1.4H4.2c-.8 0-1.4-.6-1.4-1.4V6.6Z" />
          <path d="M8.6 10.4v3.2l2.8-1.6-2.8-1.6Z" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'canvas':
      return (
        <svg {...common} {...stroke}>
          <rect x="3.2" y="3.2" width="5.6" height="5.6" rx="1.4" />
          <rect x="11.2" y="3.2" width="5.6" height="5.6" rx="1.4" />
          <rect x="3.2" y="11.2" width="5.6" height="5.6" rx="1.4" />
          <rect x="11.2" y="11.2" width="5.6" height="5.6" rx="1.4" />
        </svg>
      );
    default:
      return null;
  }
}

function fmtSessionDate(at: number): string {
  const d = new Date(at);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const pad = (n: number) => String(n).padStart(2, '0');
  if (sameDay) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}/${d.getDate()}`;
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

const closeOnNarrow = (onClose: () => void) => {
  if (window.matchMedia('(max-width: 900px)').matches) onClose();
};

export default function AppSidebar({
  open,
  onClose,
  items,
  activeNav,
  onNavigate,
  theme,
  onToggleTheme,
  onOpenSettings,
  tasks,
  onCancelTask,
  showHistory,
  createLabel,
  historyTitle,
  historyEmptyText,
  conversations,
  activeConv,
  onNewChat,
  onSelectConversation,
  onRename,
  onDelete,
  onDeleteMany,
}: {
  open: boolean;
  onClose: () => void;
  items: RailItem[];
  activeNav: string;
  onNavigate: (id: string) => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onOpenSettings: () => void;
  tasks: TaskItem[];
  onCancelTask?: (taskId: string) => void;
  showHistory: boolean;
  createLabel?: string;
  historyTitle?: string;
  historyEmptyText?: string;
  conversations: Conversation[];
  activeConv: string | null;
  onNewChat: () => void;
  onSelectConversation: (id: string) => void;
  onRename: (id: string) => void;
  onDelete: (id: string) => void;
  onDeleteMany: (ids: string[]) => void;
}) {
  const { t } = useTranslation();
  const lang = i18n.language === 'zh' ? 'zh' : 'en';
  const toggleLang = () => void i18n.changeLanguage(lang === 'zh' ? 'en' : 'zh');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [anchorIndex, setAnchorIndex] = useState<number | null>(null);

  useEffect(() => {
    setSelectedIds(new Set());
    setAnchorIndex(null);
  }, [activeNav]);

  useEffect(() => {
    const known = new Set(conversations.map(conversation => conversation.id));
    setSelectedIds(previous => {
      const next = new Set([...previous].filter(id => known.has(id)));
      return next.size === previous.size ? previous : next;
    });
  }, [conversations]);

  const handleChatClick = (event: MouseEvent<HTMLButtonElement>, id: string, index: number) => {
    const isRange = event.shiftKey && anchorIndex !== null;
    const isToggle = event.ctrlKey || event.metaKey;

    if (isRange) {
      const start = Math.min(anchorIndex!, index);
      const end = Math.max(anchorIndex!, index);
      setSelectedIds(new Set(conversations.slice(start, end + 1).map(conversation => conversation.id)));
      setAnchorIndex(index);
      return;
    }

    if (isToggle) {
      setSelectedIds(previous => {
        const next = new Set(previous);
        if (next.size === 0 && anchorIndex !== null && anchorIndex !== index) {
          const anchorId = conversations[anchorIndex]?.id;
          if (anchorId) next.add(anchorId);
        }
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
      setAnchorIndex(index);
      return;
    }

    setSelectedIds(new Set());
    setAnchorIndex(index);
    onSelectConversation(id);
    closeOnNarrow(onClose);
  };

  const selectedConversationIds = conversations
    .filter(conversation => selectedIds.has(conversation.id))
    .map(conversation => conversation.id);

  return (
    <aside className={`app-sidebar${open ? ' open' : ''}`} aria-label={t('nav.aria')}>
      <div className="sidebar-brand-row">
        <div className="sidebar-brand">
          <BrandMark size={25} />
          <span className="sidebar-brand-name">minidream</span>
        </div>
        <Button
          type="button"
          variant="ghost"
          className="sidebar-collapse-btn"
          onClick={onClose}
          title={t('sidebar.collapse')}
          aria-label={t('sidebar.collapse')}
        >
          <svg width="16" height="16" viewBox="0 0 18 18" fill="none" aria-hidden="true">
            <rect x="2.2" y="2.8" width="13.6" height="12.4" rx="2.4" stroke="currentColor" strokeWidth="1.25" />
            <path d="M6.8 3v12" stroke="currentColor" strokeWidth="1.25" />
          </svg>
        </Button>
      </div>

      <Button
        type="button"
        variant="raised"
        size="md"
        block
        className="sidebar-create"
        onClick={() => {
          onNewChat();
          closeOnNarrow(onClose);
        }}
      >
        <svg width="15" height="15" viewBox="0 0 18 18" fill="none" aria-hidden="true">
          <path d="M9 3.5v11M3.5 9h11" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
        <span>{createLabel ?? t('sidebar.create')}</span>
      </Button>

      <nav className="sidebar-nav" aria-label={t('nav.aria')}>
        <ul className="sidebar-nav-list">
          {items.map(item => (
            <li key={item.id}>
              <Button
                type="button"
                className={`sidebar-nav-item${activeNav === item.id ? ' active' : ''}`}
                onClick={() => {
                  onNavigate(item.id);
                  closeOnNarrow(onClose);
                }}
                title={t(`nav.${item.id}` as 'nav.unknown', { defaultValue: item.label })}
              >
                <NavIcon id={item.icon} />
                <span>{t(`nav.${item.id}` as 'nav.unknown', { defaultValue: item.label })}</span>
              </Button>
            </li>
          ))}
        </ul>
      </nav>

      {showHistory ? (
        <section className="sidebar-history" aria-label={historyTitle ?? t('sidebar.history')}>
          <div className="sidebar-history-head">
            <span>{historyTitle ?? t('sidebar.history')}</span>
            <span className="sidebar-history-count">{conversations.length}</span>
          </div>
          {selectedConversationIds.length > 0 && (
            <div className="conv-selection">
              <span>{t('sidebar.selectedCount', { count: selectedConversationIds.length })}</span>
              <div className="conv-selection-actions">
                <Button type="button" variant="ghost" size="xs" onClick={() => setSelectedIds(new Set())}>
                  {t('sidebar.clearSelection')}
                </Button>
                <Button
                  type="button"
                  variant="danger"
                  size="xs"
                  className="danger"
                  onClick={() => onDeleteMany(selectedConversationIds)}
                >
                  {t('sidebar.deleteSelected')}
                </Button>
              </div>
            </div>
          )}
          <ul className="conv-list">
            {conversations.length === 0 && (
              <li className="conv-empty">{historyEmptyText ?? t('sidebar.empty')}</li>
            )}
            {conversations.map((conv, index) => (
              <li key={conv.id}>
                <Button
                  type="button"
                  className={`conv-item${activeConv === conv.id ? ' active' : ''}${selectedIds.has(conv.id) ? ' selected' : ''}`}
                  onClick={event => handleChatClick(event, conv.id, index)}
                  title={conv.title}
                >
                  <span className="conv-dot" aria-hidden="true" />
                  <span className="conv-title">{conv.title}</span>
                  <span className="conv-date">{conv.updatedAt ? fmtSessionDate(conv.updatedAt) : ''}</span>
                </Button>
                <div className="conv-actions">
                  <Button
                    type="button"
                    className="conv-action"
                    title={t('sidebar.rename')}
                    aria-label={t('sidebar.rename')}
                    onClick={event => {
                      event.stopPropagation();
                      onRename(conv.id);
                    }}
                  >
                    <svg width="12" height="12" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                      <path d="m8.8 2.3 2.9 2.9M9.6 1.5a1.4 1.4 0 0 1 2 2L4 11.1 1.5 12l.9-2.5 7.2-8Z" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
                    </svg>
                  </Button>
                  <Button
                    type="button"
                    className="conv-action danger"
                    title={t('common.delete')}
                    aria-label={t('common.delete')}
                    onClick={event => {
                      event.stopPropagation();
                      setSelectedIds(previous => {
                        const next = new Set(previous);
                        next.delete(conv.id);
                        return next;
                      });
                      onDelete(conv.id);
                    }}
                  >
                    <svg width="12" height="12" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                      <path d="M3 4.5h8M6 2.5h2M4.5 4.5l.5 7h4l.5-7M6 6.5v3M8 6.5v3" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
                    </svg>
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <div className="sidebar-quiet-space" />
      )}

      <div className="sidebar-footer">
        <div className="sidebar-footer-tools">
          <SessionTaskIndicator tasks={tasks} onCancelTask={onCancelTask} />
          <Button
            type="button"
            variant="ghost"
            className="sidebar-tool-btn"
            onClick={toggleLang}
            title={lang === 'zh' ? t('nav.switchToEn') : t('nav.switchToZh')}
            aria-label={lang === 'zh' ? t('nav.switchToEn') : t('nav.switchToZh')}
          >
            <span className="sidebar-lang-label">{lang === 'zh' ? 'EN' : '中'}</span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="sidebar-tool-btn"
            onClick={onToggleTheme}
            title={theme === 'dark' ? t('nav.lightMode') : t('nav.darkMode')}
            aria-label={theme === 'dark' ? t('nav.lightMode') : t('nav.darkMode')}
          >
            {theme === 'dark' ? (
              <svg width="17" height="17" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <circle cx="10" cy="10" r="3.2" stroke="currentColor" strokeWidth="1.4" />
                <path d="M10 2.5v1.8M10 15.7v1.8M4.2 5.4 5.5 6.7M14.5 13.3l1.3 1.3M2.5 10h1.8M15.7 10h1.8M4.2 14.6l1.3-1.3M14.5 6.7l1.3-1.3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
              </svg>
            ) : (
              <svg width="17" height="17" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <path d="M17 11.5A7 7 0 0 1 8.5 3a7 7 0 1 0 8.5 8.5Z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
              </svg>
            )}
          </Button>
        </div>
        <Button
          type="button"
          variant="ghost"
          className="sidebar-settings-btn"
          onClick={() => {
            onOpenSettings();
            closeOnNarrow(onClose);
          }}
          title={t('common.settings')}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
          <span>{t('common.settings')}</span>
        </Button>
      </div>
    </aside>
  );
}
