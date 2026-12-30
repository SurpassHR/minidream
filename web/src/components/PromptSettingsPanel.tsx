import Button from './Button';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  createPromptTemplate,
  deletePromptTemplate,
  fetchPromptStore,
  fetchWorkflows,
  saveModelPromptDefaults,
  saveJailbreakPrompts,
  savePromptTemplate,
  saveSystemPrompt,
  type JailbreakPromptSegment,
  type PromptTemplate,
  type WorkflowSpec,
} from '../api';
import type { SettingsPanelHandle } from './settingsPanel';
import './PromptSettingsPanel.css';

interface PromptSettingsPanelProps {
  onDirtyChange?: (dirty: boolean) => void;
}

interface TemplateSnapshot {
  id: string | null;
  name: string;
  description: string;
  content: string;
}

const PromptSettingsPanel = forwardRef<SettingsPanelHandle, PromptSettingsPanelProps>(function PromptSettingsPanel(
  { onDirtyChange },
  ref,
) {
  const { t } = useTranslation();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [systemPrompt, setSystemPrompt] = useState('');
  const [systemSaved, setSystemSaved] = useState('');
  const [jailbreakPrompts, setJailbreakPrompts] = useState<JailbreakPromptSegment[]>([]);
  const [jailbreakSaved, setJailbreakSaved] = useState<JailbreakPromptSegment[]>([]);

  const [templates, setTemplates] = useState<PromptTemplate[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const [templateName, setTemplateName] = useState('');
  const [templateDesc, setTemplateDesc] = useState('');
  const [templateContent, setTemplateContent] = useState('');
  const [templateSaved, setTemplateSaved] = useState<TemplateSnapshot>({ id: null, name: '', description: '', content: '' });

  const [models, setModels] = useState<WorkflowSpec[]>([]);
  const [selectedModelId, setSelectedModelId] = useState('');
  const [modelDefaults, setModelDefaults] = useState<Record<string, { positive?: string; negative?: string; style?: string }>>({});
  const [modelPositive, setModelPositive] = useState('');
  const [modelNegative, setModelNegative] = useState('');
  const [modelStyle, setModelStyle] = useState('');

  const savingRef = useRef(false);
  const loadedRef = useRef(false);

  const applyTemplate = (item: PromptTemplate | null) => {
    setSelectedTemplateId(item?.id ?? null);
    setTemplateName(item?.name ?? '');
    setTemplateDesc(item?.description ?? '');
    setTemplateContent(item?.content ?? '');
    setTemplateSaved({
      id: item?.id ?? null,
      name: item?.name ?? '',
      description: item?.description ?? '',
      content: item?.content ?? '',
    });
  };

  const applyModelDefaults = (modelId: string, defaults: Record<string, { positive?: string; negative?: string; style?: string }>) => {
    setModelPositive(defaults[modelId]?.positive ?? '');
    setModelNegative(defaults[modelId]?.negative ?? '');
    setModelStyle(defaults[modelId]?.style ?? '');
  };

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [store, workflowList] = await Promise.all([
        fetchPromptStore(),
        fetchWorkflows().catch(() => [] as WorkflowSpec[]),
      ]);
      setSystemPrompt(store.systemPrompt ?? '');
      setSystemSaved(store.systemPrompt ?? '');
      const savedJailbreak = store.jailbreakPrompts ?? [];
      setJailbreakPrompts(savedJailbreak);
      setJailbreakSaved(savedJailbreak);
      setTemplates(store.templates ?? []);
      setModelDefaults(store.modelDefaults ?? {});
      setModels(workflowList);
      const firstModel = workflowList[0]?.id ?? '';
      setSelectedModelId(firstModel);
      applyModelDefaults(firstModel, store.modelDefaults ?? {});
      applyTemplate(store.templates?.[0] ?? null);
      loadedRef.current = true;
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const systemDirty = loadedRef.current && systemPrompt !== systemSaved;
  const activeJailbreakPrompts = jailbreakPrompts.filter(item => item.content.trim().length > 0);
  const jailbreakDirty = loadedRef.current && JSON.stringify(activeJailbreakPrompts) !== JSON.stringify(jailbreakSaved);
  const templateDirty = loadedRef.current && (
    templateName.trim() !== templateSaved.name.trim()
    || templateDesc.trim() !== templateSaved.description.trim()
    || templateContent.trim() !== templateSaved.content.trim()
  );
  const currentModelDefaults = modelDefaults[selectedModelId] ?? {};
  const modelDirty = loadedRef.current && Boolean(selectedModelId) && (
    modelPositive.trim() !== (currentModelDefaults.positive ?? '')
    || modelNegative.trim() !== (currentModelDefaults.negative ?? '')
    || modelStyle.trim() !== (currentModelDefaults.style ?? '')
  );
  const dirty = systemDirty || jailbreakDirty || templateDirty || modelDirty;

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const save = useCallback(async (): Promise<boolean> => {
    if (savingRef.current) return true;
    savingRef.current = true;
    setError(null);
    try {
      if (systemDirty) {
        const res = await saveSystemPrompt(systemPrompt);
        setSystemSaved(res.systemPrompt);
        setSystemPrompt(res.systemPrompt);
      }
      if (jailbreakDirty) {
        const res = await saveJailbreakPrompts(activeJailbreakPrompts.map(item => ({ id: item.id, content: item.content })));
        setJailbreakPrompts(res.jailbreakPrompts);
        setJailbreakSaved(res.jailbreakPrompts);
      }
      if (templateDirty) {
        if (selectedTemplateId) {
          const res = await savePromptTemplate(selectedTemplateId, {
            name: templateName,
            description: templateDesc,
            content: templateContent,
          });
          setTemplates(res.templates);
          const saved = res.templates.find(item => item.id === selectedTemplateId);
          if (saved) {
            setTemplateName(saved.name);
            setTemplateDesc(saved.description ?? '');
            setTemplateContent(saved.content);
            setTemplateSaved({
              id: saved.id,
              name: saved.name,
              description: saved.description ?? '',
              content: saved.content,
            });
          }
        } else {
          const res = await createPromptTemplate({
            name: templateName,
            description: templateDesc,
            content: templateContent,
          });
          setTemplates(res.templates);
          const created = res.templates[res.templates.length - 1] ?? null;
          if (created) {
            setSelectedTemplateId(created.id);
            setTemplateName(created.name);
            setTemplateDesc(created.description ?? '');
            setTemplateContent(created.content);
            setTemplateSaved({
              id: created.id,
              name: created.name,
              description: created.description ?? '',
              content: created.content,
            });
          }
        }
      }
      if (modelDirty) {
        const res = await saveModelPromptDefaults(selectedModelId, {
          positive: modelPositive,
          negative: modelNegative,
          style: modelStyle,
        });
        setModelDefaults(res.modelDefaults);
        applyModelDefaults(selectedModelId, res.modelDefaults);
      }
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      savingRef.current = false;
    }
  }, [
    systemDirty, systemPrompt,
    jailbreakDirty, activeJailbreakPrompts,
    templateDirty, selectedTemplateId, templateName, templateDesc, templateContent,
    modelDirty, selectedModelId, modelPositive, modelNegative, modelStyle,
  ]);

  useImperativeHandle(ref, () => ({ save }), [save]);

  const handleNewTemplate = async () => {
    if (templateDirty && !(await save())) return;
    applyTemplate(null);
  };

  const handleSelectTemplate = async (item: PromptTemplate) => {
    if (item.id === selectedTemplateId) return;
    if (templateDirty && !(await save())) return;
    applyTemplate(item);
  };

  const handleDeleteTemplate = async () => {
    if (!selectedTemplateId) return;
    if (!window.confirm(t('settings.prompts.templateDeleteConfirm', { name: templateName || selectedTemplateId }))) return;
    setError(null);
    try {
      const res = await deletePromptTemplate(selectedTemplateId);
      setTemplates(res.templates);
      applyTemplate(res.templates[0] ?? null);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleSelectModel = async (nextId: string) => {
    if (nextId === selectedModelId) return;
    if (modelDirty && !(await save())) return;
    setSelectedModelId(nextId);
    applyModelDefaults(nextId, modelDefaults);
  };

  if (loading) {
    return <section className="settings-section"><div className="settings-field-hint">{t('common.loading')}</div></section>;
  }

  return (
    <section className="settings-section prompt-settings-panel">
      {error && <div className="settings-error">{error}</div>}

      <div className="prompt-settings-block">
        <h3 className="settings-section-title">{t('settings.prompts.systemTitle')}</h3>
        <p className="settings-section-desc">{t('settings.prompts.systemDesc')}</p>
        <textarea
          className="settings-input prompt-settings-textarea"
          value={systemPrompt}
          onChange={e => setSystemPrompt(e.target.value)}
          placeholder={t('settings.prompts.systemPlaceholder')}
          rows={8}
        />
      </div>

      <div className="prompt-settings-block">
        <div className="prompt-settings-head">
          <div>
            <h3 className="settings-section-title">{t('settings.prompts.jailbreakTitle')}</h3>
            <p className="settings-section-desc">{t('settings.prompts.jailbreakDesc')}</p>
          </div>
          <Button
            variant="raised"
            size="md"
            className="settings-btn"
            onClick={() => setJailbreakPrompts(prev => [
              ...prev,
              {
                id: `jb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
                content: '',
              },
            ])}
          >
            {t('settings.prompts.jailbreakAdd')}
          </Button>
        </div>
        {jailbreakPrompts.length === 0 ? (
          <div className="settings-field-hint">{t('settings.prompts.jailbreakEmpty')}</div>
        ) : (
          <div className="prompt-settings-jailbreak-list">
            {jailbreakPrompts.map((segment, index) => (
              <div key={segment.id} className="prompt-settings-segment">
                <div className="prompt-settings-segment-head">
                  <span className="settings-label">{t('settings.prompts.jailbreakSegment', { index: index + 1 })}</span>
                  <Button
                    variant="danger"
                    size="xs"
                    onClick={() => setJailbreakPrompts(prev => prev.filter(item => item.id !== segment.id))}
                  >
                    {t('settings.prompts.jailbreakRemove')}
                  </Button>
                </div>
                <textarea
                  className="settings-input prompt-settings-textarea"
                  value={segment.content}
                  onChange={e => {
                    const content = e.target.value;
                    setJailbreakPrompts(prev => prev.map(item => (item.id === segment.id ? { ...item, content } : item)));
                  }}
                  placeholder={t('settings.prompts.jailbreakPlaceholder')}
                  rows={5}
                />
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="prompt-settings-block">
        <div className="prompt-settings-head">
          <div>
            <h3 className="settings-section-title">{t('settings.prompts.templatesTitle')}</h3>
            <p className="settings-section-desc">{t('settings.prompts.templatesDesc')}</p>
          </div>
          <Button variant="raised" size="md" className="settings-btn" onClick={() => void handleNewTemplate()}>
            {t('settings.prompts.newTemplate')}
          </Button>
        </div>
        <div className="prompt-settings-templates">
          <div className="prompt-settings-template-list">
            {templates.length === 0 ? (
              <div className="settings-field-hint">{t('settings.prompts.templatesEmpty')}</div>
            ) : templates.map(item => (
              <button
                key={item.id}
                type="button"
                className={`prompt-settings-template-item${selectedTemplateId === item.id ? ' is-active' : ''}`}
                onClick={() => void handleSelectTemplate(item)}
              >
                <span className="prompt-settings-template-name">{item.name}</span>
                {item.description && <span className="prompt-settings-template-desc">{item.description}</span>}
              </button>
            ))}
          </div>
          <div className="prompt-settings-template-editor">
            <label className="settings-field">
              <span className="settings-label">{t('settings.prompts.templateName')}</span>
              <input
                className="settings-input"
                value={templateName}
                onChange={e => setTemplateName(e.target.value)}
                placeholder={t('settings.prompts.templateNamePlaceholder')}
              />
            </label>
            <label className="settings-field">
              <span className="settings-label">{t('settings.prompts.templateDesc')}</span>
              <input
                className="settings-input"
                value={templateDesc}
                onChange={e => setTemplateDesc(e.target.value)}
                placeholder={t('settings.prompts.templateDescPlaceholder')}
              />
            </label>
            <label className="settings-field">
              <span className="settings-label">{t('settings.prompts.templateContent')}</span>
              <textarea
                className="settings-input prompt-settings-textarea"
                value={templateContent}
                onChange={e => setTemplateContent(e.target.value)}
                placeholder={t('settings.prompts.templateContentPlaceholder')}
                rows={7}
              />
            </label>
            <div className="prompt-settings-actions">
              {selectedTemplateId && (
                <Button variant="danger" size="md" className="settings-btn" onClick={() => void handleDeleteTemplate()}>
                  {t('common.delete')}
                </Button>
              )}
              {!selectedTemplateId && (templateName.trim() || templateContent.trim()) && (
                <span className="settings-field-hint">{t('settings.prompts.templateAutoCreateHint')}</span>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="prompt-settings-block">
        <h3 className="settings-section-title">{t('settings.prompts.modelDefaultsTitle')}</h3>
        <p className="settings-section-desc">{t('settings.prompts.modelDefaultsDesc')}</p>
        <label className="settings-field">
          <span className="settings-label">{t('settings.prompts.modelLabel')}</span>
          <select
            className="settings-select"
            value={selectedModelId}
            onChange={e => void handleSelectModel(e.target.value)}
          >
            {models.map(model => (
              <option key={model.id} value={model.id}>{model.name}（{model.id}）</option>
            ))}
          </select>
        </label>
        <label className="settings-field">
          <span className="settings-label">{t('settings.prompts.positive')}</span>
          <input
            className="settings-input"
            value={modelPositive}
            onChange={e => setModelPositive(e.target.value)}
            placeholder={t('settings.prompts.positivePlaceholder')}
          />
        </label>
        <label className="settings-field">
          <span className="settings-label">{t('settings.prompts.negative')}</span>
          <input
            className="settings-input"
            value={modelNegative}
            onChange={e => setModelNegative(e.target.value)}
            placeholder={t('settings.prompts.negativePlaceholder')}
          />
        </label>
        <label className="settings-field">
          <span className="settings-label">{t('settings.prompts.style')}</span>
          <input
            className="settings-input"
            value={modelStyle}
            onChange={e => setModelStyle(e.target.value)}
            placeholder={t('settings.prompts.stylePlaceholder')}
          />
        </label>
      </div>
    </section>
  );
});

export default PromptSettingsPanel;
