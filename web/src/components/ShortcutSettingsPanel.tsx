import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fetchAppSettings, saveShortcutSettings } from '../api';
import {
  DEFAULT_SHORTCUT_BINDINGS,
  SHORTCUT_ACTIONS,
  applyShortcutBindings,
  findShortcutConflict,
  formatShortcut,
  getShortcutBindings,
  shortcutFromEvent,
  type ShortcutActionDef,
} from '../shortcuts';
import Button from './Button';
import type { SettingsPanelHandle } from './settingsPanel';

const ACTION_TEXT_KEYS: Record<string, { label: string; desc: string }> = {
  'sidebar.toggle': { label: 'sidebarToggle', desc: 'sidebarToggleDesc' },
  'canvas.undo': { label: 'canvasUndo', desc: 'canvasUndoDesc' },
  'canvas.redo': { label: 'canvasRedo', desc: 'canvasRedoDesc' },
  'canvas.duplicate': { label: 'canvasDuplicate', desc: 'canvasDuplicateDesc' },
  'canvas.selectAll': { label: 'canvasSelectAll', desc: 'canvasSelectAllDesc' },
  'canvas.fitView': { label: 'canvasFitView', desc: 'canvasFitViewDesc' },
  'canvas.resetZoom': { label: 'canvasResetZoom', desc: 'canvasResetZoomDesc' },
  'canvas.quickAdd': { label: 'canvasQuickAdd', desc: 'canvasQuickAddDesc' },
  'canvas.addGenerator': { label: 'canvasAddGenerator', desc: 'canvasAddGeneratorDesc' },
  'canvas.addText': { label: 'canvasAddText', desc: 'canvasAddTextDesc' },
  'canvas.toggleAssets': { label: 'canvasToggleAssets', desc: 'canvasToggleAssetsDesc' },
  'canvas.toolSelect': { label: 'canvasToolSelect', desc: 'canvasToolSelectDesc' },
  'canvas.toolHand': { label: 'canvasToolHand', desc: 'canvasToolHandDesc' },
};

type ActionTextKey = typeof ACTION_TEXT_KEYS[string]['label'];
type ActionDescKey = typeof ACTION_TEXT_KEYS[string]['desc'];

function bindingsEqual(a: Record<string, string>, b: Record<string, string>): boolean {
  return SHORTCUT_ACTIONS.every(action => a[action.id] === b[action.id]);
}

const ShortcutSettingsPanel = forwardRef<SettingsPanelHandle, {
  onDirtyChange: (dirty: boolean) => void;
}>(function ShortcutSettingsPanel({ onDirtyChange }, ref) {
  const { t } = useTranslation();
  const initial = getShortcutBindings();
  const [bindings, setBindings] = useState<Record<string, string>>(initial);
  const [saved, setSaved] = useState<Record<string, string>>(initial);
  const [loaded, setLoaded] = useState(false);
  const [recordingId, setRecordingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tip, setTip] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    fetchAppSettings()
      .then(settings => {
        if (!alive) return;
        const applied = applyShortcutBindings(settings.shortcuts?.bindings ?? {});
        setBindings(applied);
        setSaved({ ...applied });
        setLoaded(true);
      })
      .catch(() => {
        if (!alive) return;
        const current = getShortcutBindings();
        setBindings(current);
        setSaved({ ...current });
        setLoaded(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  const dirty = loaded && !bindingsEqual(bindings, saved);
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  const actionLabel = useCallback((actionId: string) => {
    const key = ACTION_TEXT_KEYS[actionId]?.label;
    return key
      ? t(`settings.shortcuts.actions.${key}.label` as 'settings.shortcuts.actions.sidebarToggle.label')
      : actionId;
  }, [t]);

  const commitBindings = useCallback((next: Record<string, string>) => {
    const applied = applyShortcutBindings(next);
    setBindings(applied);
  }, []);

  useEffect(() => {
    if (!recordingId) return;
    const onKey = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      if (event.repeat) return;
      if (event.key === 'Escape') {
        setRecordingId(null);
        setError(null);
        return;
      }
      const binding = shortcutFromEvent(event);
      if (!binding) return;
      const conflict = findShortcutConflict(bindings, recordingId, binding);
      if (conflict) {
        setError(t('settings.shortcuts.conflict', { action: actionLabel(conflict) }));
        return;
      }
      setError(null);
      setTip(null);
      commitBindings({ ...bindings, [recordingId]: binding });
      setRecordingId(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [recordingId, bindings, actionLabel, commitBindings, t]);

  const save = useCallback(async (): Promise<boolean> => {
    setError(null);
    setTip(null);
    try {
      const res = await saveShortcutSettings(bindings);
      if (!res.ok) {
        setError(res.error ?? t('common.saveFailed'));
        return false;
      }
      const normalized = applyShortcutBindings(res.shortcuts?.bindings ?? bindings);
      setBindings(normalized);
      setSaved({ ...normalized });
      setTip(t('settings.shortcuts.savedTip'));
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : t('common.saveFailed'));
      return false;
    }
  }, [bindings, t]);

  useImperativeHandle(ref, () => ({ save }), [save]);

  const groups = useMemo(() => {
    const globalActions = SHORTCUT_ACTIONS.filter(action => action.group === 'global');
    const canvasActions = SHORTCUT_ACTIONS.filter(action => action.group === 'canvas');
    return [
      { group: 'global' as const, actions: globalActions },
      { group: 'canvas' as const, actions: canvasActions },
    ];
  }, []);

  const renderRow = (action: ShortcutActionDef) => {
    const textKey = ACTION_TEXT_KEYS[action.id];
    const labelKey = `settings.shortcuts.actions.${textKey?.label ?? 'sidebarToggle'}.label` as 'settings.shortcuts.actions.sidebarToggle.label';
    const descKey = `settings.shortcuts.actions.${textKey?.desc ?? 'sidebarToggleDesc'}.desc` as 'settings.shortcuts.actions.sidebarToggleDesc.desc';
    const recording = recordingId === action.id;
    const current = bindings[action.id] ?? DEFAULT_SHORTCUT_BINDINGS[action.id] ?? '';
    const isDefault = current === action.defaultBinding;
    return (
      <div key={action.id} className={`shortcut-row${recording ? ' is-recording' : ''}`}>
        <div className="shortcut-info">
          <span className="shortcut-label">{t(labelKey)}</span>
          <span className="shortcut-desc">{t(descKey)}</span>
        </div>
        <div className="shortcut-controls">
          <kbd className={`shortcut-kbd${recording ? ' is-recording' : ''}`}>
            {recording ? t('settings.shortcuts.pressKeys') : formatShortcut(current)}
          </kbd>
          {recording ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="settings-btn shortcut-btn"
              onClick={() => {
                setRecordingId(null);
                setError(null);
              }}
            >
              {t('settings.shortcuts.cancel')}
            </Button>
          ) : (
            <Button
              type="button"
              variant="raised"
              size="sm"
              className="settings-btn shortcut-btn"
              onClick={() => {
                setError(null);
                setTip(null);
                setRecordingId(action.id);
              }}
            >
              {t('settings.shortcuts.record')}
            </Button>
          )}
          {!recording && !isDefault && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="settings-btn shortcut-btn"
              onClick={() => {
                setError(null);
                setTip(null);
                commitBindings({ ...bindings, [action.id]: action.defaultBinding });
              }}
            >
              {t('settings.shortcuts.resetOne')}
            </Button>
          )}
        </div>
      </div>
    );
  };

  return (
    <section className="settings-section">
      <h3 className="settings-section-title">{t('settings.shortcuts.title')}</h3>
      <p className="settings-section-desc">{t('settings.shortcuts.desc')}</p>
      <p className="settings-field-hint shortcut-hint">{t('settings.shortcuts.hint')}</p>
      <div className="shortcut-groups">
        {groups.map(group => (
          <div key={group.group} className="shortcut-group">
            <div className="shortcut-group-title">
              {group.group === 'global' ? t('settings.shortcuts.groupGlobal') : t('settings.shortcuts.groupCanvas')}
            </div>
            <div className="shortcut-list">
              {group.actions.map(renderRow)}
            </div>
          </div>
        ))}
      </div>
      <div className="shortcut-footer">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="settings-btn"
          onClick={() => {
            setError(null);
            setTip(null);
            setRecordingId(null);
            commitBindings({ ...DEFAULT_SHORTCUT_BINDINGS });
          }}
        >
          {t('settings.shortcuts.resetAll')}
        </Button>
      </div>
      {error && <div className="settings-error">{error}</div>}
      {tip && <div className="settings-tip">{tip}</div>}
    </section>
  );
});

export default ShortcutSettingsPanel;
