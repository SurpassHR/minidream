import Button from './Button';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  fetchAgentModels,
  fetchAppSettings,
  refreshGatewayModels,
  saveAgentSettings,
  saveGatewaySettings,
  saveStorageSettings,
  type AgentModel,
  type AgentThinking,
  type ComfyStatus,
  type FabricatedHistoryMessage,
  type WorkflowSpec,
} from '../api';
import SkillsSettingsPanel from './SkillsSettingsPanel';
import PromptSettingsPanel from './PromptSettingsPanel';
import type { SettingsPanelHandle } from './settingsPanel';

interface Category {
  id: string;
  icon: React.ReactNode;
}

const CATEGORIES: Category[] = [
  {
    id: 'gateway',
    icon: (
      <svg width="18" height="18" viewBox="0 0 18 18" fill="none">
        <rect x="1.5" y="1.5" width="6.5" height="6.5" rx="1.5" stroke="currentColor" strokeWidth="1.3" />
        <rect x="10" y="1.5" width="6.5" height="6.5" rx="1.5" stroke="currentColor" strokeWidth="1.3" />
        <rect x="1.5" y="10" width="6.5" height="6.5" rx="1.5" stroke="currentColor" strokeWidth="1.3" />
        <rect x="10" y="10" width="6.5" height="6.5" rx="1.5" stroke="currentColor" strokeWidth="1.3" />
      </svg>
    ),
  },
  {
    id: 'agent',
    icon: (
      <svg width="18" height="18" viewBox="0 0 18 18" fill="none">
        <path d="M9 2.25a4 4 0 0 0-4 4v2.5a4 4 0 0 0 8 0v-2.5a4 4 0 0 0-4-4Z" stroke="currentColor" strokeWidth="1.3" />
        <path d="M2.75 8.5v1.25a6.25 6.25 0 0 0 12.5 0V8.5M9 14.75v1.5M6.5 16.25h5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      </svg>
    ),
  },
  {
    id: 'prompts',
    icon: (
      <svg width="18" height="18" viewBox="0 0 18 18" fill="none">
        <path d="M3.2 4.2h11.6M3.2 7.4h8.4M3.2 10.6h11.6M3.2 13.8h6.2" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      </svg>
    ),
  },
  {
    id: 'skills',
    icon: (
      <svg width="18" height="18" viewBox="0 0 18 18" fill="none">
        <path d="M3.5 3.5h8.2a2 2 0 0 1 2 2v9h-8.2a2 2 0 0 1-2-2v-9Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
        <path d="M6.2 6.8h4.8M6.2 9.5h4.8M6.2 12.2h3" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
      </svg>
    ),
  },
  {
    id: 'storage',
    icon: (
      <svg width="18" height="18" viewBox="0 0 18 18" fill="none">
        <path d="M2.5 5.5A1.5 1.5 0 0 1 4 4h3l1.5 1.5H14A1.5 1.5 0 0 1 15.5 7v6A1.5 1.5 0 0 1 14 14.5H4A1.5 1.5 0 0 1 2.5 13v-7.5Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
        <path d="M5.5 9.5h7" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      </svg>
    ),
  },
];

const CATEGORY_KEY: Record<string, string> = {
  gateway: 'settings.catGateway',
  agent: 'settings.catAgent',
  skills: 'settings.catSkills',
  prompts: 'settings.catPrompts',
  storage: 'settings.catStorage',
};

const ROLE_KEY: Record<string, string> = {
  system: 'settings.agent.roleSystem',
  user: 'settings.agent.roleUser',
  assistant: 'settings.agent.roleAssistant',
};

function objEquals(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export default function SettingsModal({
  open,
  onClose,
  comfyStatus,
  workflows,
  onRefreshStatus,
  onRefreshWorkflows,
}: {
  open: boolean;
  onClose: () => void;
  comfyStatus: ComfyStatus | null;
  workflows: WorkflowSpec[];
  onRefreshStatus: () => void;
  onRefreshWorkflows?: () => void;
}) {
  const { t } = useTranslation();
  const [active, setActive] = useState(CATEGORIES[0]!.id);
  const [gatewayUrl, setGatewayUrl] = useState('');
  const [gatewayApiKey, setGatewayApiKey] = useState('');
  const [gatewayUrlSaved, setGatewayUrlSaved] = useState('');
  const [gatewayApiKeySaved, setGatewayApiKeySaved] = useState('');
  const [gatewayTip, setGatewayTip] = useState<string | null>(null);
  const [gatewayError, setGatewayError] = useState<string | null>(null);
  const [refreshingModels, setRefreshingModels] = useState(false);
  const [settingsLoaded, setSettingsLoaded] = useState(false);

  const [outputDir, setOutputDir] = useState('');
  const [outputDirSaved, setOutputDirSaved] = useState('');
  const [storageTip, setStorageTip] = useState<string | null>(null);
  const [storageError, setStorageError] = useState<string | null>(null);

  const [agentModel, setAgentModel] = useState('');
  const [agentThinking, setAgentThinking] = useState<AgentThinking>('minimal');
  const [agentPoll, setAgentPoll] = useState(false);
  const [agentModels, setAgentModels] = useState<AgentModel[]>([]);
  const [agentModelsLoading, setAgentModelsLoading] = useState(false);
  const [agentTip, setAgentTip] = useState<string | null>(null);
  const [agentError, setAgentError] = useState<string | null>(null);
  const [agentFabricatedEnabled, setAgentFabricatedEnabled] = useState(false);
  const [agentFabricated, setAgentFabricated] = useState<FabricatedHistoryMessage[]>([]);
  const [agentSaved, setAgentSaved] = useState<{
    model: string;
    thinking: AgentThinking;
    pollTaskStatus: boolean;
    fabricatedEnabled: boolean;
    fabricatedHistory: FabricatedHistoryMessage[];
  } | null>(null);

  const [promptsDirty, setPromptsDirty] = useState(false);
  const [skillsDirty, setSkillsDirty] = useState(false);
  const promptPanelRef = useRef<SettingsPanelHandle>(null);
  const skillsPanelRef = useRef<SettingsPanelHandle>(null);
  const [savingAll, setSavingAll] = useState(false);
  const [toastFlash, setToastFlash] = useState<'saved' | 'failed' | null>(null);
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!open) return;
    setGatewayError(null);
    setGatewayTip(null);
    setStorageTip(null);
    setStorageError(null);
    setAgentTip(null);
    setAgentError(null);
    setSettingsLoaded(false);
    setPromptsDirty(false);
    setSkillsDirty(false);
    setToastFlash(null);
    setSavingAll(false);
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }

    fetchAppSettings()
      .then(s => {
        const savedBase = s.gateway?.baseUrl || comfyStatus?.baseUrl || '';
        const savedKey = s.gateway?.apiKey || '';
        setGatewayUrl(savedBase);
        setGatewayUrlSaved(savedBase);
        setGatewayApiKey(savedKey);
        setGatewayApiKeySaved(savedKey);
        if (s.storage?.outputDir) {
          setOutputDir(s.storage.outputDir);
          setOutputDirSaved(s.storage.outputDir);
        }
        if (s.agent) {
          setAgentModel(s.agent.model);
          setAgentThinking(s.agent.thinking);
          setAgentPoll(s.agent.pollTaskStatus);
          setAgentFabricatedEnabled(s.agent.fabricatedEnabled);
          setAgentFabricated(s.agent.fabricatedHistory ?? []);
          setAgentSaved({
            model: s.agent.model,
            thinking: s.agent.thinking,
            pollTaskStatus: s.agent.pollTaskStatus,
            fabricatedEnabled: s.agent.fabricatedEnabled,
            fabricatedHistory: s.agent.fabricatedHistory ?? [],
          });
        }
        setSettingsLoaded(true);
        setAgentModelsLoading(true);
        void fetchAgentModels()
          .then(result => setAgentModels(result.models))
          .catch(() => setAgentModels([]))
          .finally(() => setAgentModelsLoading(false));
      })
      .catch(() => {
        if (comfyStatus?.baseUrl) {
          setGatewayUrl(comfyStatus.baseUrl);
          setGatewayUrlSaved(comfyStatus.baseUrl);
        }
        setSettingsLoaded(true);
      });
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const dirty = useMemo(
    () => ({
      gateway:
        settingsLoaded &&
        (gatewayUrl.trim() !== gatewayUrlSaved || gatewayApiKey.trim() !== gatewayApiKeySaved),
      agent:
        settingsLoaded &&
        agentSaved !== null &&
        (agentModel !== agentSaved.model ||
          agentThinking !== agentSaved.thinking ||
          agentPoll !== agentSaved.pollTaskStatus ||
          agentFabricatedEnabled !== agentSaved.fabricatedEnabled ||
          !objEquals(agentFabricated, agentSaved.fabricatedHistory)),
      storage: settingsLoaded && outputDir.trim() !== outputDirSaved,
      prompts: promptsDirty,
      skills: skillsDirty,
    }),
    [settingsLoaded, gatewayUrl, gatewayApiKey, gatewayUrlSaved, gatewayApiKeySaved, agentModel, agentThinking, agentPoll, agentFabricatedEnabled, agentFabricated, agentSaved, outputDir, outputDirSaved, promptsDirty, skillsDirty],
  );
  const isDirty = dirty.gateway || dirty.agent || dirty.storage || dirty.prompts || dirty.skills;

  const flashToast = (kind: 'saved' | 'failed') => {
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    setToastFlash(kind);
    flashTimerRef.current = setTimeout(() => setToastFlash(null), 2200);
  };

  const saveGateway = async (): Promise<boolean> => {
    const url = gatewayUrl.trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(url)) {
      setGatewayError(t('settings.gateway.urlInvalid'));
      return false;
    }
    setGatewayError(null);
    setGatewayTip(null);
    try {
      const res = await saveGatewaySettings(url, gatewayApiKey.trim());
      if (!res.ok) {
        setGatewayError(res.error ?? t('common.saveFailed'));
        return false;
      }
      setGatewayUrl(res.gateway.baseUrl);
      setGatewayUrlSaved(res.gateway.baseUrl);
      setGatewayApiKey(res.gateway.apiKey ?? '');
      setGatewayApiKeySaved(res.gateway.apiKey ?? '');
      if (res.connected) {
        setGatewayTip(t('settings.gateway.connected', { count: res.modelCount ?? workflows.length }));
      } else {
        setGatewayTip(t('settings.gateway.savedReconnecting'));
      }
      onRefreshStatus();
      onRefreshWorkflows?.();
      return true;
    } catch (e) {
      setGatewayError((e as Error).message ?? t('common.saveFailed'));
      return false;
    }
  };

  const handleRefreshModels = async () => {
    setRefreshingModels(true);
    setGatewayError(null);
    setGatewayTip(null);
    try {
      const res = await refreshGatewayModels();
      setGatewayTip(t('settings.gateway.modelsRefreshed', { count: res.count }));
      onRefreshStatus();
      onRefreshWorkflows?.();
    } catch (e) {
      setGatewayError((e as Error).message);
    } finally {
      setRefreshingModels(false);
    }
  };

  const saveStorage = async (): Promise<boolean> => {
    const value = outputDir.trim();
    if (!value.startsWith('/')) {
      setStorageError(t('settings.storage.absoluteRequired'));
      return false;
    }
    setStorageTip(null);
    setStorageError(null);
    try {
      const res = await saveStorageSettings(value);
      setOutputDir(res.storage.outputDir);
      setOutputDirSaved(res.storage.outputDir);
      setStorageTip(t('settings.storage.savedTip'));
      return true;
    } catch (e) {
      setStorageError((e as Error).message);
      return false;
    }
  };

  const saveAgent = async (): Promise<boolean> => {
    setAgentTip(null);
    setAgentError(null);
    try {
      const result = await saveAgentSettings({
        model: agentModel,
        thinking: agentThinking,
        pollTaskStatus: agentPoll,
        fabricatedEnabled: agentFabricatedEnabled,
        fabricatedHistory: agentFabricated,
      });
      if (!result.ok) {
        setAgentError(result.error ?? t('common.saveFailed'));
        return false;
      }
      setAgentModel(result.agent.model);
      setAgentThinking(result.agent.thinking);
      setAgentPoll(result.agent.pollTaskStatus);
      setAgentFabricatedEnabled(result.agent.fabricatedEnabled);
      setAgentFabricated(result.agent.fabricatedHistory ?? []);
      setAgentSaved({
        model: result.agent.model,
        thinking: result.agent.thinking,
        pollTaskStatus: result.agent.pollTaskStatus,
        fabricatedEnabled: result.agent.fabricatedEnabled,
        fabricatedHistory: result.agent.fabricatedHistory ?? [],
      });
      setAgentTip(t('settings.agent.savedTip'));
      return true;
    } catch (e) {
      setAgentError((e as Error).message);
      return false;
    }
  };

  const handleSaveAll = async () => {
    if (savingAll) return;
    setSavingAll(true);
    let ok = true;
    if (dirty.gateway) ok = (await saveGateway()) && ok;
    if (dirty.agent) ok = (await saveAgent()) && ok;
    if (dirty.storage) ok = (await saveStorage()) && ok;
    if (dirty.prompts) {
      const saved = (await promptPanelRef.current?.save()) ?? true;
      ok = saved && ok;
    }
    if (dirty.skills) {
      const saved = (await skillsPanelRef.current?.save()) ?? true;
      ok = saved && ok;
    }
    setSavingAll(false);
    flashToast(ok ? 'saved' : 'failed');
  };

  useEffect(() => {
    if (!open || !settingsLoaded || !isDirty || savingAll) return;
    if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
    autoSaveTimerRef.current = setTimeout(() => {
      autoSaveTimerRef.current = null;
      void handleSaveAll();
    }, 500);
    return () => {
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
    };
  }, [open, settingsLoaded, isDirty, savingAll, gatewayUrl, gatewayApiKey, agentModel, agentThinking, agentPoll, agentFabricatedEnabled, agentFabricated, outputDir, promptsDirty, skillsDirty]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (flashTimerRef.current) {
        clearTimeout(flashTimerRef.current);
        flashTimerRef.current = null;
      }
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
    };
  }, [open, onClose]);

  const updateFabricated = (index: number, patch: Partial<FabricatedHistoryMessage>) => {
    setAgentFabricated(prev => prev.map((m, i) => (i === index ? { ...m, ...patch } : m)));
  };
  const addFabricated = () => setAgentFabricated(prev => [...prev, { role: 'user', content: '' }]);
  const removeFabricated = (index: number) => setAgentFabricated(prev => prev.filter((_, i) => i !== index));

  if (!open) return null;

  const connected = comfyStatus?.connected;
  const statusText = connected
    ? t('settings.gateway.connected', { count: comfyStatus?.modelCount ?? workflows.length })
    : comfyStatus?.error
      ? t('settings.disconnectedWithError', { error: comfyStatus.error })
      : t('settings.disconnected');

  return (
    <div className="settings-overlay" onClick={onClose}>
      <div className="settings-modal" role="dialog" aria-modal="true" aria-label={t('common.settings')} onClick={e => e.stopPropagation()}>
        <header className="settings-header">
          <h2 className="settings-title">{t('common.settings')}</h2>
          <Button variant="ghost" size="icon" className="settings-close" onClick={onClose} aria-label={t('common.close')}>
            ×
          </Button>
        </header>
        <div className="settings-body">
          <nav className="settings-cats" aria-label={t('settings.catsAria')}>
            {CATEGORIES.map(c => (
              <Button
                key={c.id}
                className={`settings-cat${active === c.id ? ' active' : ''}`}
                onClick={() => setActive(c.id)}
              >
                {c.icon}
                <span>{t(CATEGORY_KEY[c.id] as 'settings.catGateway')}</span>
              </Button>
            ))}
          </nav>
          <div className="settings-pane">
            {active === 'gateway' && (
              <section className="settings-section">
                <h3 className="settings-section-title">{t('settings.gateway.title')}</h3>
                <p className="settings-section-desc">{t('settings.gateway.desc')}</p>
                <label className="settings-field">
                  <span className="settings-label">{t('settings.gateway.url')}</span>
                  <div className="provider-url-row">
                    <input
                      className="settings-input"
                      value={gatewayUrl}
                      onChange={e => setGatewayUrl(e.target.value)}
                      placeholder="http://127.0.0.1:8788"
                      spellCheck={false}
                    />
                    <Button
                      variant="raised"
                      size="md"
                      className="settings-btn"
                      disabled={refreshingModels}
                      onClick={() => void handleRefreshModels()}
                    >
                      {refreshingModels ? t('settings.gateway.refreshing') : t('settings.gateway.refreshModels')}
                    </Button>
                  </div>
                </label>
                <label className="settings-field">
                  <span className="settings-label">{t('settings.gateway.apiKey')}</span>
                  <input
                    className="settings-input"
                    type="password"
                    value={gatewayApiKey}
                    onChange={e => setGatewayApiKey(e.target.value)}
                    placeholder={t('settings.gateway.apiKeyPlaceholder')}
                    spellCheck={false}
                    autoComplete="off"
                  />
                  <span className="settings-field-hint">{t('settings.gateway.apiKeyHint')}</span>
                </label>
                <div className="settings-field">
                  <span className="settings-label">{t('settings.gateway.status')}</span>
                  <div className="settings-status">
                    <span className={`settings-dot ${connected ? 'ok' : 'bad'}`} />
                    <span>{statusText}</span>
                  </div>
                </div>
                <div className="settings-field">
                  <span className="settings-label">{t('settings.gateway.modelsTitle')}</span>
                  {workflows.length === 0 ? (
                    <div className="settings-field-hint">{t('settings.gateway.modelsEmpty')}</div>
                  ) : (
                    <div className="plugin-list">
                      {workflows.map(w => (
                        <div key={w.id} className="plugin-card">
                          <div className="plugin-card-head">
                            <span className="plugin-card-name">{w.name}</span>
                            <span className="settings-field-hint">{w.id}</span>
                          </div>
                          {w.description && <div className="plugin-card-desc">{w.description}</div>}
                          <div className="plugin-card-badges">
                            {(w.inputs ?? []).filter(i => i.kind === 'image' || i.kind === 'video').map(i => (
                              <em key={i.id} className={`wf-badge in ${i.kind}`}>{i.label}{i.required ? ' *' : ''}</em>
                            ))}
                            {(w.outputs ?? []).map(o => (
                              <em key={o.id} className={`wf-badge out ${o.kind}`}>{o.label}</em>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                {gatewayError && <div className="settings-error">{gatewayError}</div>}
                {gatewayTip && <div className="settings-tip">{gatewayTip}</div>}
              </section>
            )}

            {active === 'agent' && (
              <section className="settings-section">
                <h3 className="settings-section-title">{t('settings.agent.title')}</h3>
                <p className="settings-section-desc">{t('settings.agent.desc')}</p>
                <label className="settings-field">
                  <span className="settings-label">{t('settings.agent.model')}</span>
                  <select
                    className="settings-select"
                    value={agentModel}
                    onChange={e => setAgentModel(e.target.value)}
                  >
                    <option value="">{t('settings.agent.useDefault')}</option>
                    {agentModel && !agentModels.some(model => model.id === agentModel) && (
                      <option value={agentModel}>{t('settings.agent.currentValue', { model: agentModel })}</option>
                    )}
                    {agentModels.map(model => (
                      <option key={model.id} value={model.id}>
                        {model.id}{model.thinking ? t('settings.agent.supportsThinking') : ''}{model.images ? t('settings.agent.supportsImages') : ''}
                      </option>
                    ))}
                  </select>
                  <span className="settings-field-hint">
                    {agentModelsLoading ? t('settings.agent.modelsLoading') : t('settings.agent.modelsHint')}
                  </span>
                </label>
                <label className="settings-field">
                  <span className="settings-label">{t('settings.agent.thinkingLabel')}</span>
                  <select
                    className="settings-select"
                    value={agentThinking}
                    onChange={e => setAgentThinking(e.target.value as AgentThinking)}
                  >
                    <option value="off">{t('settings.agent.thinkingOff')}</option>
                    <option value="minimal">{t('settings.agent.thinkingMinimal')}</option>
                    <option value="low">{t('settings.agent.thinkingLow')}</option>
                    <option value="medium">{t('settings.agent.thinkingMedium')}</option>
                    <option value="high">{t('settings.agent.thinkingHigh')}</option>
                    <option value="xhigh">{t('settings.agent.thinkingXhigh')}</option>
                    <option value="max">{t('settings.agent.thinkingMax')}</option>
                  </select>
                  <span className="settings-field-hint">{t('settings.agent.thinkingHint')}</span>
                </label>
                <label className="settings-field">
                  <span className="settings-switch-head">
                    <span className="settings-label">{t('settings.agent.pollLabel')}</span>
                    <Button
                      className={`plugin-toggle${agentPoll ? ' on' : ''}`}
                      onClick={() => setAgentPoll(v => !v)}
                      role="switch"
                      aria-checked={agentPoll}
                      aria-label={t('settings.agent.pollAria')}
                    >
                      <span className="plugin-toggle-knob" />
                    </Button>
                  </span>
                  <span className="settings-field-hint">{t('settings.agent.pollHint')}</span>
                </label>
                <div className="settings-field">
                  <span className="settings-switch-head">
                    <span className="settings-label">{t('settings.agent.fabricatedLabel')}</span>
                    <Button
                      className={`plugin-toggle${agentFabricatedEnabled ? ' on' : ''}`}
                      onClick={() => setAgentFabricatedEnabled(v => !v)}
                      role="switch"
                      aria-checked={agentFabricatedEnabled}
                      aria-label={t('settings.agent.fabricatedAria')}
                    >
                      <span className="plugin-toggle-knob" />
                    </Button>
                  </span>
                  <span className="settings-field-hint">{t('settings.agent.fabricatedHint')}</span>
                  <div className="fabricated-list">
                    {agentFabricated.length === 0 && (
                      <div className="fabricated-empty">{t('settings.agent.fabricatedEmpty')}</div>
                    )}
                    {agentFabricated.map((m, i) => (
                      <div key={i} className="fabricated-row">
                        <select
                          className="settings-select fabricated-role"
                          value={m.role}
                          onChange={e => updateFabricated(i, { role: e.target.value as FabricatedHistoryMessage['role'] })}
                          aria-label={t('settings.agent.fabricatedRoleAria', { n: i + 1 })}
                        >
                          {(Object.keys(ROLE_KEY) as FabricatedHistoryMessage['role'][]).map(r => (
                            <option key={r} value={r}>
                              {t(ROLE_KEY[r] as 'settings.agent.roleSystem')}
                            </option>
                          ))}
                        </select>
                        <input
                          className="settings-input fabricated-content"
                          value={m.content}
                          onChange={e => updateFabricated(i, { content: e.target.value })}
                          placeholder={t('settings.agent.messageContent')}
                        />
                        <Button
                          variant="danger"
                          size="icon-sm"
                          className="fabricated-del"
                          onClick={() => removeFabricated(i)}
                          aria-label={t('settings.agent.fabricatedDeleteAria', { n: i + 1 })}
                        >
                          ×
                        </Button>
                      </div>
                    ))}
                  </div>
                  <Button variant="raised" size="md" className="settings-btn fabricated-add" onClick={addFabricated}>
                    {t('settings.agent.addMessage')}
                  </Button>
                </div>
                {agentError && <div className="settings-error">{agentError}</div>}
                {agentTip && <div className="settings-tip">{agentTip}</div>}
              </section>
            )}

            <div style={{ display: active === 'prompts' ? undefined : 'none' }}>
              <PromptSettingsPanel ref={promptPanelRef} onDirtyChange={setPromptsDirty} />
            </div>

            <div style={{ display: active === 'skills' ? undefined : 'none' }}>
              <SkillsSettingsPanel ref={skillsPanelRef} onDirtyChange={setSkillsDirty} />
            </div>

            {active === 'storage' && (
              <section className="settings-section">
                <h3 className="settings-section-title">{t('settings.storage.title')}</h3>
                <p className="settings-section-desc">{t('settings.storage.desc')}</p>
                <label className="settings-field">
                  <span className="settings-label">{t('settings.storage.dir')}</span>
                  <input
                    className="settings-input"
                    value={outputDir}
                    onChange={e => setOutputDir(e.target.value)}
                    placeholder="/path/to/minidream/server/data/drafts"
                    spellCheck={false}
                  />
                </label>
                <div className="storage-path-hint">{t('settings.storage.dirHint')}</div>
                {storageError && <div className="settings-error">{storageError}</div>}
                {storageTip && <div className="settings-tip">{storageTip}</div>}
              </section>
            )}
          </div>
        </div>
        {(isDirty || savingAll || toastFlash) && (
          <div className="settings-save-toast" role="status">
            <span className="settings-save-toast-msg">
              {savingAll
                ? t('common.saving')
                : toastFlash === 'saved'
                  ? t('common.saved')
                  : toastFlash === 'failed'
                    ? t('common.saveFailedToast')
                    : t('common.unsavedPrompt')}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
