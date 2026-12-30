import Button from './Button';
import { useEffect, useState, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '../i18n';
import type { RailItem, TaskItem } from '../api';
import BrandMark from './BrandMark';
import SessionTaskIndicator from './SessionTaskIndicator';
import {
  IconDrafts,
  IconImages,
  IconLightbulb,
  IconMoon,
  IconPanelLeft,
  IconPencil,
  IconPlus,
  IconSettings,
  IconSparkles,
  IconSun,
  IconTrash,
  IconWorkflow,
} from './Icons';

export interface Conversation {
  id: string;
  title: string;
  updatedAt?: number;
  canvasId?: string;
}

function NavIcon({ id }: { id: string }) {
  switch (id) {
    case 'inspiration':
      return <IconLightbulb size={16} strokeWidth={1.75} />;
    case 'generate':
      return <IconSparkles size={16} strokeWidth={1.75} />;
    case 'drafts':
      return <IconDrafts size={16} strokeWidth={1.75} />;
    case 'assets':
      return <IconImages size={16} strokeWidth={1.75} />;
    case 'canvas':
      return <IconWorkflow size={16} strokeWidth={1.75} />;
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
  onResizeStart,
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
  onResizeStart?: (event: React.PointerEvent<HTMLDivElement>) => void;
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
          <IconPanelLeft size={16} strokeWidth={1.7} />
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
        <IconPlus size={15} strokeWidth={2} />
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
                    <IconPencil size={12} strokeWidth={1.85} />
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
                    <IconTrash size={12} strokeWidth={1.85} />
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
              <IconSun size={16} strokeWidth={1.75} />
            ) : (
              <IconMoon size={16} strokeWidth={1.75} />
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
          <IconSettings size={15} strokeWidth={1.75} />
          <span>{t('common.settings')}</span>
        </Button>
      </div>
      {onResizeStart && (
        <div
          className="sidebar-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label={t('sidebar.resizeAria')}
          title={t('sidebar.resizeHint')}
          onPointerDown={onResizeStart}
        />
      )}
    </aside>
  );
}
