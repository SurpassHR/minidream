import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  createGlobalSkill,
  deleteGlobalSkill,
  fetchGlobalSkill,
  fetchGlobalSkills,
  saveGlobalSkill,
  type GlobalSkillDetail,
  type GlobalSkillSummary,
} from '../api';
import Button from './Button';
import './SkillsSettingsPanel.css';

export default function SkillsSettingsPanel() {
  const { t } = useTranslation();
  const [skills, setSkills] = useState<GlobalSkillSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<GlobalSkillDetail | null>(null);
  const [activeFile, setActiveFile] = useState<string>('SKILL.md');
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [tip, setTip] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [creating, setCreating] = useState(false);
  const [newId, setNewId] = useState('');
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');

  const loadList = useCallback(async (selectAfter?: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchGlobalSkills();
      setSkills(res.skills);
      const nextId = selectAfter && res.skills.some(s => s.id === selectAfter)
        ? selectAfter
        : (selectedId && res.skills.some(s => s.id === selectedId) ? selectedId : res.skills[0]?.id ?? null);
      setSelectedId(nextId);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [selectedId]);

  useEffect(() => {
    void loadList();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      setDraft('');
      return;
    }
    let active = true;
    setError(null);
    setTip(null);
    fetchGlobalSkill(selectedId)
      .then(res => {
        if (!active) return;
        setDetail(res.skill);
        setActiveFile('SKILL.md');
        setDraft(res.skill.content);
      })
      .catch(err => {
        if (!active) return;
        setError((err as Error).message);
      });
    return () => {
      active = false;
    };
  }, [selectedId]);

  const savedContent = useMemo(() => {
    if (!detail) return '';
    if (activeFile === 'SKILL.md') return detail.content;
    return detail.referenceFiles.find(file => file.name === activeFile)?.content ?? '';
  }, [detail, activeFile]);

  const dirty = draft !== savedContent;

  const switchFile = (fileName: string) => {
    if (fileName === activeFile) return;
    if (dirty && !window.confirm(t('settings.skills.discardConfirm'))) return;
    setActiveFile(fileName);
    setTip(null);
    if (!detail) return;
    if (fileName === 'SKILL.md') {
      setDraft(detail.content);
    } else {
      setDraft(detail.referenceFiles.find(file => file.name === fileName)?.content ?? '');
    }
  };

  const handleSave = async () => {
    if (!detail || !dirty) return;
    setSaving(true);
    setError(null);
    setTip(null);
    try {
      const refFile = activeFile === 'SKILL.md' ? undefined : activeFile;
      const res = await saveGlobalSkill(detail.id, draft, refFile);
      setDetail(res.skill);
      setSkills(prev => prev.map(s => (s.id === res.skill.id ? {
        id: res.skill.id,
        name: res.skill.name,
        description: res.skill.description,
        builtin: res.skill.builtin,
        references: res.skill.references,
        updatedAt: res.skill.updatedAt,
      } : s)));
      setTip(t('settings.skills.savedTip'));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleCreate = async () => {
    const id = newId.trim();
    if (!id) {
      setError(t('settings.skills.idRequired'));
      return;
    }
    setSaving(true);
    setError(null);
    setTip(null);
    try {
      const res = await createGlobalSkill({
        id,
        name: newName.trim() || undefined,
        description: newDesc.trim() || undefined,
      });
      setCreating(false);
      setNewId('');
      setNewName('');
      setNewDesc('');
      await loadList(res.skill.id);
      setDetail(res.skill);
      setActiveFile('SKILL.md');
      setDraft(res.skill.content);
      setTip(t('settings.skills.createdTip'));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!detail || detail.builtin) return;
    if (!window.confirm(t('settings.skills.deleteConfirm', { name: detail.name }))) return;
    setError(null);
    setTip(null);
    try {
      await deleteGlobalSkill(detail.id);
      setSelectedId(null);
      setDetail(null);
      await loadList();
      setTip(t('settings.skills.deletedTip'));
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <section className="settings-section skills-settings">
      <div className="skills-settings-head">
        <div>
          <h3 className="settings-section-title">{t('settings.skills.title')}</h3>
          <p className="settings-section-desc">{t('settings.skills.desc')}</p>
        </div>
        <div className="skills-settings-head-actions">
          <Button
            type="button"
            variant="raised"
            size="sm"
            onClick={() => void loadList(selectedId ?? undefined)}
          >
            {t('settings.skills.refresh')}
          </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            onClick={() => {
              setCreating(v => !v);
              setError(null);
              setTip(null);
            }}
          >
            {creating ? t('common.cancel') : t('settings.skills.newBtn')}
          </Button>
        </div>
      </div>

      {creating && (
        <div className="skills-create-box">
          <div className="skills-create-grid">
            <label className="settings-field">
              <span className="settings-label">{t('settings.skills.idLabel')}</span>
              <input
                className="settings-input"
                value={newId}
                onChange={e => setNewId(e.target.value)}
                placeholder="e.g. product-video-script"
              />
            </label>
            <label className="settings-field">
              <span className="settings-label">{t('settings.skills.nameLabel')}</span>
              <input
                className="settings-input"
                value={newName}
                onChange={e => setNewName(e.target.value)}
                placeholder={t('settings.skills.namePlaceholder')}
              />
            </label>
          </div>
          <label className="settings-field">
            <span className="settings-label">{t('settings.skills.descLabel')}</span>
            <input
              className="settings-input"
              value={newDesc}
              onChange={e => setNewDesc(e.target.value)}
              placeholder={t('settings.skills.descPlaceholder')}
            />
          </label>
          <div className="skills-create-actions">
            <Button type="button" variant="primary" size="sm" disabled={saving} onClick={() => void handleCreate()}>
              {t('settings.skills.createConfirm')}
            </Button>
          </div>
        </div>
      )}

      {error && <div className="settings-error">{error}</div>}
      {tip && <div className="settings-tip">{tip}</div>}

      <div className="skills-workspace">
        <div className="skills-list">
          {loading ? (
            <div className="skills-empty">{t('common.loading')}</div>
          ) : skills.length === 0 ? (
            <div className="skills-empty">{t('settings.skills.empty')}</div>
          ) : (
            skills.map(skill => (
              <button
                key={skill.id}
                type="button"
                className={`skills-list-item${selectedId === skill.id ? ' is-active' : ''}`}
                onClick={() => {
                  if (skill.id === selectedId) return;
                  if (dirty && !window.confirm(t('settings.skills.discardConfirm'))) return;
                  setSelectedId(skill.id);
                }}
              >
                <div className="skills-list-item-head">
                  <span className="skills-list-item-name">{skill.name}</span>
                  {skill.builtin && (
                    <span className="skills-badge is-builtin">{t('settings.skills.builtin')}</span>
                  )}
                </div>
                <div className="skills-list-item-id">{skill.id}</div>
                {skill.description && (
                  <div className="skills-list-item-desc">{skill.description}</div>
                )}
                {skill.references.length > 0 && (
                  <div className="skills-list-item-meta">
                    {t('settings.skills.refsCount', { count: skill.references.length })}
                  </div>
                )}
              </button>
            ))
          )}
        </div>

        <div className="skills-editor-pane">
          {!detail ? (
            <div className="skills-empty">{t('settings.skills.selectHint')}</div>
          ) : (
            <>
              <div className="skills-editor-head">
                <div className="skills-file-tabs" role="tablist">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeFile === 'SKILL.md'}
                    className={`skills-file-tab${activeFile === 'SKILL.md' ? ' is-active' : ''}`}
                    onClick={() => switchFile('SKILL.md')}
                  >
                    SKILL.md
                  </button>
                  {detail.references.map(refName => (
                    <button
                      key={refName}
                      type="button"
                      role="tab"
                      aria-selected={activeFile === refName}
                      className={`skills-file-tab${activeFile === refName ? ' is-active' : ''}`}
                      onClick={() => switchFile(refName)}
                    >
                      references/{refName}
                    </button>
                  ))}
                </div>

                <div className="skills-editor-actions">
                  {!detail.builtin && (
                    <Button type="button" variant="danger" size="sm" onClick={() => void handleDelete()}>
                      {t('settings.skills.deleteBtn')}
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="raised"
                    size="sm"
                    disabled={!dirty}
                    onClick={() => setDraft(savedContent)}
                  >
                    {t('settings.skills.revertBtn')}
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    disabled={!dirty || saving}
                    onClick={() => void handleSave()}
                  >
                    {saving ? t('settings.skills.saving') : t('settings.skills.saveBtn')}
                  </Button>
                </div>
              </div>

              <textarea
                className="skills-editor-textarea"
                value={draft}
                spellCheck={false}
                onChange={e => setDraft(e.target.value)}
                onKeyDown={e => {
                  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                    e.preventDefault();
                    void handleSave();
                  }
                }}
              />
            </>
          )}
        </div>
      </div>
    </section>
  );
}
