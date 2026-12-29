import Button from './Button';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  createProvider,
  deleteProvider,
  deleteWorkflowPlugin,
  fetchAgentModels,
  fetchAppSettings,
  fetchPlugins,
  fetchProviderHealth,
  fetchProviders,
  importWorkflowPlugin,
  redetectWorkflowManifest,
  saveAgentSettings,
  saveComfySettings,
  saveStorageSettings,
  savePluginsSettings,
  configureWorkflowPlugin,
  testProvider,
  updateProvider,
  type AgentModel,
  type AgentThinking,
  type ComfyStatus,
  type FabricatedHistoryMessage,
  type ProviderHealth,
  type ProviderRecord,
  type WorkflowManifest,
  type WorkflowNodePositions,
  type WorkflowParam,
  type WorkflowPluginRecord,
  type WorkflowSpec,
} from '../api';
import WorkflowMappingModal from './WorkflowMappingModal';
import SkillsSettingsPanel from './SkillsSettingsPanel';

interface Category {
  id: string;
  icon: React.ReactNode;
}

const MAX_ATTEMPTS = 12;
const RETRY_INTERVAL = 2000;

const CATEGORIES: Category[] = [
  {
    id: 'comfyui',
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

const PLUGIN_KIND_LABEL: Record<string, string> = {
  image: 'common.kindImage',
  video: 'common.kindVideo',
  text: 'common.kindText',
  number: 'common.kindNumber',
  boolean: 'common.kindBoolean',
};
const CATEGORY_KEY: Record<string, string> = {
  comfyui: 'settings.catComfyui',
  agent: 'settings.catAgent',
  skills: 'settings.catSkills',
  storage: 'settings.catStorage',
};
const ROLE_KEY: Record<string, string> = {
  system: 'settings.agent.roleSystem',
  user: 'settings.agent.roleUser',
  assistant: 'settings.agent.roleAssistant',
};

/** 两个 Set 内容是否一致 */
function setEquals(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const v of a) {
    if (!b.has(v)) return false;
  }
  return true;
}

/** 两个 JSON 可序列化对象是否一致 */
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
  const [baseUrl, setBaseUrl] = useState('');
  const [baseUrlSaved, setBaseUrlSaved] = useState('');
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [tip, setTip] = useState<string | null>(null);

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

  // 插件（工作流）状态：仅保留启用/停用；参数配置属于工作流 manifest。
  const [pluginDisabled, setPluginDisabled] = useState<string[]>([]);
  const [pluginDraft, setPluginDraft] = useState<Set<string> | null>(null);
  const [pluginsTip, setPluginsTip] = useState<string | null>(null);
  const [pluginsSaved, setPluginsSaved] = useState<string[] | null>(null);
  const [pluginRecords, setPluginRecords] = useState<WorkflowPluginRecord[]>([]);
  const [mappingTarget, setMappingTarget] = useState<WorkflowManifest | null>(null);
  const [mappingSaving, setMappingSaving] = useState(false);
  const [mappingError, setMappingError] = useState<string | null>(null);
  const [pluginImporting, setPluginImporting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [savingAll, setSavingAll] = useState(false);
  const [toastFlash, setToastFlash] = useState<'saved' | 'failed' | null>(null);
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [pluginsError, setPluginsError] = useState<string | null>(null);
  // 提供商与按提供商筛选模型
  const [providers, setProviders] = useState<ProviderRecord[]>([]);
  const [selectedProvider, setSelectedProvider] = useState('default');
  const [providerHealth, setProviderHealth] = useState<Record<string, ProviderHealth | 'loading'>>({});
  const [providerCreating, setProviderCreating] = useState(false);
  const [providerSearch, setProviderSearch] = useState('');
  const [providerNameDraft, setProviderNameDraft] = useState('');
  const [providerUrlDraft, setProviderUrlDraft] = useState('');
  const [providerBusy, setProviderBusy] = useState(false);
  const [providerTesting, setProviderTesting] = useState(false);
  const [providerTestResult, setProviderTestResult] = useState<ProviderHealth | null>(null);
  const [providerTip, setProviderTip] = useState<string | null>(null);
  const [providerError, setProviderError] = useState<string | null>(null);

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const statusRef = useRef<ComfyStatus | null>(comfyStatus);
  statusRef.current = comfyStatus;

  // 打开时同步设置
  useEffect(() => {
    if (!open) return;
    setError(null);
    setTip(null);
    setStorageTip(null);
    setStorageError(null);
    setAgentTip(null);
    setAgentError(null);
    setPluginsTip(null);
    setPluginsError(null);
    setReconnecting(false);
    setAttempt(0);
    setSettingsLoaded(false);
    setToastFlash(null);
    setSavingAll(false);
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }

    fetchAppSettings()
      .then(s => {
        const savedBase = s.comfyui?.baseUrl || comfyStatus?.baseUrl || '';
        setBaseUrl(savedBase);
        setBaseUrlSaved(savedBase);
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
        if (s.plugins) {
          setPluginDisabled(s.plugins.disabled);
          setPluginsSaved(s.plugins.disabled);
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
          setBaseUrl(comfyStatus.baseUrl);
          setBaseUrlSaved(comfyStatus.baseUrl);
        }
        setSettingsLoaded(true);
      });
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // 插件开关草稿：打开时以服务端值为初始值
  useEffect(() => {
    if (!open) return;
    setPluginDraft(new Set(pluginDisabled));
  }, [open, pluginDisabled]);

  const selectProvider = (provider: ProviderRecord) => {
    setSelectedProvider(provider.id);
    setProviderCreating(false);
    setProviderNameDraft(provider.name);
    setProviderUrlDraft(provider.baseUrl);
    setProviderTestResult(null);
    setProviderError(null);
    setProviderTip(null);
  };

  const startCreateProvider = () => {
    setProviderCreating(true);
    setProviderNameDraft('');
    setProviderUrlDraft('');
    setProviderTestResult(null);
    setProviderError(null);
    setProviderTip(null);
  };

  const refreshProviders = async (): Promise<ProviderRecord[]> => {
    try {
      const res = await fetchProviders();
      setProviders(res.providers);
      return res.providers;
    } catch {
      setProviders([]);
      return [];
    }
  };

  const refreshProviderHealth = async (list: ProviderRecord[]) => {
    for (const provider of list) {
      setProviderHealth(prev => ({ ...prev, [provider.id]: 'loading' }));
      try {
        const res = await fetchProviderHealth(provider.id);
        setProviderHealth(prev => ({ ...prev, [provider.id]: res.health }));
      } catch {
        setProviderHealth(prev => ({ ...prev, [provider.id]: { connected: false, baseUrl: provider.baseUrl, error: 'unreachable' } }));
      }
    }
  };

  useEffect(() => {
    if (!open) return;
    setProviderTip(null);
    setProviderError(null);
    setProviderCreating(false);
    setProviderSearch('');
    void refreshProviders().then(list => {
      const target = list.find(p => p.id === selectedProvider) ?? list.find(p => p.id === 'default') ?? list[0];
      if (target) selectProvider(target);
      void refreshProviderHealth(list);
    });
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;
    void fetchPlugins(selectedProvider).then(setPluginRecords).catch(() => setPluginRecords([]));
  }, [open, selectedProvider]);

  const refreshPluginRecords = async () => {
    const records = await fetchPlugins(selectedProvider);
    setPluginRecords(records);
    onRefreshWorkflows?.();
  };

  const openMappingEditor = (plugin: WorkflowPluginRecord) => {
    setMappingError(null);
    setMappingTarget(plugin as WorkflowManifest);
  };

  /** 提交映射：成功返回 true 并保持弹窗打开（由弹窗闪现“已保存”反馈），失败返回 false */
  const handleMappingSave = async (manifest: WorkflowManifest, nodePositions?: WorkflowNodePositions, positionsOnly?: boolean): Promise<boolean> => {
    setMappingSaving(true);
    setMappingError(null);
    try {
      const result = await configureWorkflowPlugin(manifest.id, manifest, { nodePositions, positionsOnly }, selectedProvider);
      setPluginRecords(records => records.map(record => record.id === result.plugin.id ? result.plugin : record));
      onRefreshWorkflows?.();
      return true;
    } catch (e) {
      setMappingError((e as Error).message);
      return false;
    } finally {
      setMappingSaving(false);
    }
  };

  const handleMappingRedetect = async () => {
    if (!mappingTarget) return;
    try {
      const detected = await redetectWorkflowManifest(mappingTarget.id, selectedProvider);
      setMappingTarget(detected);
    } catch (e) {
      setMappingError((e as Error).message);
    }
  };

  const handlePluginFile = async (file: File) => {
    setPluginImporting(true);
    setPluginsError(null);
    try {
      const workflow = JSON.parse(await file.text()) as Record<string, unknown>;
      let result;
      try {
        result = await importWorkflowPlugin({ filename: file.name, workflow }, selectedProvider);
      } catch (e) {
        if (!String((e as Error).message).includes('HTTP 409')) throw e;
        if (!window.confirm(t('settings.plugins.confirmOverwrite', { name: file.name.replace(/\.json$/i, '')}))) return;
        result = await importWorkflowPlugin({ filename: file.name, workflow, overwrite: true }, selectedProvider);
      }
      await refreshPluginRecords();
      await openMappingEditor(result.plugin);
    } catch (e) {
      setPluginsError((e as Error).message);
    } finally {
      setPluginImporting(false);
    }
  };

  const handleDeletePlugin = async (plugin: WorkflowPluginRecord) => {
    if (!window.confirm(t('settings.plugins.confirmDelete', { name: plugin.name }))) return;
    try {
      await deleteWorkflowPlugin(plugin.id, selectedProvider);
      if (mappingTarget?.id === plugin.id) setMappingTarget(null);
      await refreshPluginRecords();
    } catch (e) {
      setPluginsError((e as Error).message);
    }
  };

  const handleTestProvider = async () => {
    const baseUrl = providerUrlDraft.trim();
    if (!/^https?:\/\//i.test(baseUrl)) {
      setProviderError(t('settings.comfyui.urlInvalid'));
      return;
    }
    setProviderTesting(true);
    setProviderError(null);
    setProviderTestResult(null);
    try {
      const res = await testProvider(baseUrl);
      setProviderTestResult(res.health);
      if (!providerCreating) {
        setProviderHealth(prev => ({ ...prev, [selectedProvider]: res.health }));
      }
    } catch (e) {
      setProviderError((e as Error).message);
    } finally {
      setProviderTesting(false);
    }
  };

  const handleSaveProvider = async () => {
    const name = providerNameDraft.trim();
    const baseUrl = providerUrlDraft.trim();
    if (!/^https?:\/\//i.test(baseUrl)) {
      setProviderError(t('settings.comfyui.urlInvalid'));
      return;
    }
    setProviderBusy(true);
    setProviderError(null);
    setProviderTip(null);
    try {
      if (providerCreating) {
        const res = await createProvider({ name: name || undefined, baseUrl });
        const list = await refreshProviders();
        const created = list.find(p => p.id === res.provider.id) ?? res.provider;
        selectProvider(created);
        setProviderTip(t('settings.providers.created'));
        setProviderHealth(prev => ({ ...prev, [res.provider.id]: res.health }));
      } else {
        const res = await updateProvider(selectedProvider, { name: name || undefined, baseUrl });
        const list = await refreshProviders();
        const updated = list.find(p => p.id === selectedProvider) ?? res.provider;
        selectProvider(updated);
        setProviderTip(t('settings.providers.updated'));
        void fetchProviderHealth(updated.id)
          .then(healthRes => setProviderHealth(prev => ({ ...prev, [updated.id]: healthRes.health })))
          .catch(() => undefined);
      }
      void refreshProviderHealth(await refreshProviders());
      onRefreshWorkflows?.();
    } catch (e) {
      setProviderError((e as Error).message);
    } finally {
      setProviderBusy(false);
    }
  };

  const handleToggleProvider = async (provider: ProviderRecord) => {
    try {
      await updateProvider(provider.id, { enabled: provider.enabled === false });
      const list = await refreshProviders();
      const updated = list.find(p => p.id === provider.id);
      if (updated && !providerCreating) {
        setSelectedProvider(updated.id);
      }
      void refreshProviderHealth(list);
      onRefreshWorkflows?.();
    } catch (e) {
      setProviderError((e as Error).message);
    }
  };

  const handleDeleteProvider = async () => {
    if (selectedProvider === 'default') return;
    const target = providers.find(p => p.id === selectedProvider);
    if (!target) return;
    if (!window.confirm(t('settings.providers.confirmDelete', { name: target.name }))) return;
    try {
      await deleteProvider(target.id);
      const list = await refreshProviders();
      const fallback = list.find(p => p.id === 'default') ?? list[0];
      if (fallback) selectProvider(fallback);
      setProviderTip(t('settings.providers.deleted'));
      void refreshProviderHealth(list);
      onRefreshWorkflows?.();
    } catch (e) {
      setProviderError((e as Error).message);
    }
  };

  const togglePlugin = (id: string) => {
    setPluginDraft(prev => {
      const next = new Set(prev ?? []);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };


  const savePlugins = async (): Promise<boolean> => {
    setPluginsTip(null);
    setPluginsError(null);
    try {
      const disabled = pluginDraft ? [...pluginDraft] : [];
      const res = await savePluginsSettings(disabled);
      if (res.ok) {
        setPluginDisabled(res.plugins.disabled);
        setPluginsSaved(res.plugins.disabled);
        setPluginsTip(t('settings.plugins.savedTip'));
        return true;
      }
      setPluginsError(t('common.saveFailed'));
      return false;
    } catch (e) {
      setPluginsError((e as Error).message);
      return false;
    }
  };

  /** 各分类是否相对已保存值有未提交修改 */
  const dirty = useMemo(
    () => ({
      comfyui: settingsLoaded && baseUrl.trim() !== baseUrlSaved,
      agent:
        settingsLoaded &&
        agentSaved !== null &&
        (agentModel !== agentSaved.model ||
          agentThinking !== agentSaved.thinking ||
          agentPoll !== agentSaved.pollTaskStatus ||
          agentFabricatedEnabled !== agentSaved.fabricatedEnabled ||
          !objEquals(agentFabricated, agentSaved.fabricatedHistory)),
      storage: settingsLoaded && outputDir.trim() !== outputDirSaved,
      plugins:
        settingsLoaded &&
        pluginsSaved !== null &&
        !setEquals(pluginDraft ?? new Set(), new Set(pluginsSaved)),
    }),
    [settingsLoaded, baseUrl, baseUrlSaved, agentModel, agentThinking, agentPoll, agentFabricatedEnabled, agentFabricated, agentSaved, outputDir, outputDirSaved, pluginDraft, pluginsSaved],
  );
  const isDirty = dirty.comfyui || dirty.agent || dirty.storage || dirty.plugins;

  /** toast 闪现提示（已保存/保存失败） */
  const flashToast = (kind: 'saved' | 'failed') => {
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    setToastFlash(kind);
    flashTimerRef.current = setTimeout(() => setToastFlash(null), 2200);
  };

  /** 全局保存：仅保存有修改的分类，全部成功才算成功 */
  const handleSaveAll = async () => {
    if (savingAll) return;
    setSavingAll(true);
    let ok = true;
    if (dirty.comfyui) ok = (await saveComfy()) && ok;
    if (dirty.agent) ok = (await saveAgent()) && ok;
    if (dirty.storage) ok = (await saveStorage()) && ok;
    if (dirty.plugins) ok = (await savePlugins()) && ok;
    setSavingAll(false);
    flashToast(ok ? 'saved' : 'failed');
  };

  // 设置变更后自动保存，避免重复请求并保留统一 toast 反馈。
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
  }, [open, settingsLoaded, isDirty, savingAll, baseUrl, agentModel, agentThinking, agentPoll, agentFabricatedEnabled, agentFabricated, outputDir, pluginDraft]);

  // Esc 关闭；卸载时清理重连定时器
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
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

  const stopReconnect = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setReconnecting(false);
    setTip(null);
  };

  /** 保存后若未连上，自动周期性重试直到成功或达到上限 */
  const startAutoReconnect = () => {
    setReconnecting(true);
    setAttempt(0);
    let n = 0;
    const run = () => {
      onRefreshStatus();
      timerRef.current = setTimeout(() => {
        if (statusRef.current?.connected) {
          setReconnecting(false);
          setTip(t('settings.comfyui.connected'));
          onRefreshWorkflows?.();
          return;
        }
        n += 1;
        setAttempt(n);
        if (n >= MAX_ATTEMPTS) {
          setReconnecting(false);
          setTip(t('settings.comfyui.reconnectFailed'));
          return;
        }
        run();
      }, RETRY_INTERVAL);
    };
    run();
  };

  const saveComfy = async (): Promise<boolean> => {
    const url = baseUrl.trim();
    if (!/^https?:\/\//i.test(url)) {
      setError(t('settings.comfyui.urlInvalid'));
      return false;
    }
    setError(null);
    setTip(null);
    stopReconnect();
    try {
      const res = await saveComfySettings(url);
      if (!res.ok) {
        setError(res.error ?? t('common.saveFailed'));
        return false;
      }
      setBaseUrl(res.baseUrl);
      setBaseUrlSaved(res.baseUrl);
      void refreshProviders().then(list => void refreshProviderHealth(list));
      if (res.connected) {
        setTip(t('settings.comfyui.connected'));
        onRefreshStatus();
        onRefreshWorkflows?.();
      } else {
        setTip(t('settings.comfyui.savedReconnecting'));
        startAutoReconnect();
      }
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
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

  /** 更新某条虚构历史消息 */
  const updateFabricated = (index: number, patch: Partial<FabricatedHistoryMessage>) => {
    setAgentFabricated(prev => prev.map((m, i) => (i === index ? { ...m, ...patch } : m)));
  };

  const addFabricated = () => {
    setAgentFabricated(prev => [...prev, { role: 'user', content: '' }]);
  };

  const removeFabricated = (index: number) => {
    setAgentFabricated(prev => prev.filter((_, i) => i !== index));
  };

  if (!open) return null;

  const kindLabel = (kind: string) => t(PLUGIN_KIND_LABEL[kind] as 'common.kindImage');
  const connected = comfyStatus?.connected;
  const statusText = connected
    ? `${t('settings.connected', { url: comfyStatus?.baseUrl ?? baseUrl })}${comfyStatus?.system?.comfyui_version ? ` · v${comfyStatus.system.comfyui_version}` : ''}`
    : comfyStatus?.error
      ? t('settings.disconnectedWithError', { error: comfyStatus.error })
      : t('settings.disconnected');

  const selectedProviderRecord = providers.find(provider => provider.id === selectedProvider) ?? null;
  const filteredProviders = providers.filter(provider => {
    const keyword = providerSearch.trim().toLowerCase();
    if (!keyword) return true;
    return provider.name.toLowerCase().includes(keyword) || provider.id.toLowerCase().includes(keyword) || provider.baseUrl.toLowerCase().includes(keyword);
  });
  const detailHealth = providerTestResult
    ?? (selectedProviderRecord ? providerHealth[selectedProviderRecord.id] : undefined);
  const detailConnected = detailHealth && detailHealth !== 'loading' ? detailHealth.connected : false;
  const detailStatus = providerTesting || detailHealth === 'loading'
    ? t('settings.providers.checking')
    : detailHealth
      ? detailHealth.connected
        ? `${t('settings.comfyui.connected')}${detailHealth.system?.comfyui_version ? ` · v${detailHealth.system.comfyui_version}` : ''}`
        : t('settings.providers.disconnectedWithError', { error: detailHealth.error ?? t('settings.providers.disconnected') })
      : t('settings.providers.unchecked');

  // 模型列表：归属当前选中的提供商；导入、映射和启停都按提供商隔离。
  const pluginList = pluginRecords.length > 0 ? pluginRecords : selectedProvider === 'default' ? workflows : [];
  const modelListSection = (
    <div className="provider-models">
      <div className="provider-models-head">
        <div>
          <div className="settings-label">{t('settings.providers.modelsTitle')}</div>
          <div className="settings-field-hint">{t('settings.plugins.sectionDesc')}</div>
        </div>
        <div className="provider-models-actions">
          <input ref={fileInputRef} type="file" accept=".json,application/json" hidden onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void handlePluginFile(file); }} />
          <Button variant="primary" size="md" className="settings-btn" disabled={pluginImporting} onClick={() => fileInputRef.current?.click()}>
            {pluginImporting ? t('settings.plugins.importing') : t('settings.plugins.importBtn')}
          </Button>
        </div>
      </div>
      {pluginList.length === 0 ? (
        <div className="pref-empty provider-models-empty">{t('settings.plugins.empty')}</div>
      ) : (
        <div className="plugin-groups">
          {(['image', 'video'] as const).map(kind => {
            const list = pluginList.filter(w => {
              const outputs = w.outputs ?? [];
              return kind === 'video' ? outputs.some(o => o.kind === 'video') : !outputs.some(o => o.kind === 'video');
            });
            if (list.length === 0) return null;
            return (
              <div key={kind} className="plugin-group">
                <div className="plugin-group-title">{kind === 'image' ? t('settings.plugins.groupImage') : t('settings.plugins.groupVideo')}</div>
                <div className="plugin-list">
                  {list.map(w => {
                    const disabled = pluginDraft?.has(w.id) ?? false;
                    const record = pluginRecords.find(plugin => plugin.id === w.id);
                    return (
                      <div key={w.id} className={`plugin-card${disabled ? ' off' : ''}`}>
                        <div className="plugin-card-head">
                          <span className="plugin-card-name">{w.name}</span>
                          <div className="plugin-card-acts">
                            <Button variant="ghost" size="xs" className="plugin-mapping-btn" onClick={() => record && void openMappingEditor(record)} title={t('settings.plugins.mappingTitle')}>{t('settings.plugins.mappingBtn')}</Button>
                            {record && <Button variant="danger" size="xs" className="plugin-delete-btn" onClick={() => void handleDeletePlugin(record)} title={t('settings.plugins.deleteTitle')}>{t('common.delete')}</Button>}
                            <Button className={`plugin-toggle${disabled ? '' : ' on'}`} onClick={() => togglePlugin(w.id)} role="switch" aria-checked={!disabled} aria-label={t('settings.plugins.toggleAria', { action: disabled ? t('settings.plugins.enable') : t('settings.plugins.disable'), name: w.name })}>
                              <span className="plugin-toggle-knob" />
                            </Button>
                          </div>
                        </div>
                        {w.description && <div className="plugin-card-desc">{w.description}</div>}
                        {record?.manifestError && <div className="settings-error">{t('settings.plugins.manifestError', { error: record.manifestError })}</div>}
                        {record?.source && <div className="plugin-card-source">{record.source.type === 'imported' ? t('settings.plugins.sourceImported') : record.hasManifest ? t('settings.plugins.sourceEdited') : t('settings.plugins.sourceAuto')}</div>}
                        <div className="plugin-card-badges">
                          {(w.inputs ?? []).map(i => <em key={i.id} className={`wf-badge in ${i.kind}`}>{i.required ? t('settings.plugins.badgeInRequired', { kind: kindLabel(i.kind) }) : t('settings.plugins.badgeIn', { kind: kindLabel(i.kind) })}</em>)}
                          {(w.outputs ?? []).map(o => <em key={o.id} className={`wf-badge out ${o.kind}`}>{t('settings.plugins.badgeOut', { kind: kindLabel(o.kind) })}</em>)}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {pluginsError && <div className="settings-error">{pluginsError}</div>}
      {pluginsTip && <div className="settings-tip">{pluginsTip}</div>}
    </div>
  );
  const mappingModal = mappingTarget
    ? <WorkflowMappingModal manifest={mappingTarget} providerId={selectedProvider} saving={mappingSaving} error={mappingError} onSave={handleMappingSave} onRedetect={handleMappingRedetect} onClose={() => setMappingTarget(null)} />
    : null;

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
                <span>{t(CATEGORY_KEY[c.id] as 'settings.catComfyui')}</span>
              </Button>
            ))}
          </nav>
          <div className="settings-pane">
            {active === 'comfyui' && (
              <div className="provider-manager">
                <aside className="provider-sidebar">
                  <input
                    className="provider-search-input"
                    value={providerSearch}
                    onChange={e => setProviderSearch(e.target.value)}
                    placeholder={t('settings.providers.searchPlaceholder')}
                    spellCheck={false}
                  />
                  <div className="provider-sidebar-list">
                    {filteredProviders.map(provider => {
                      const health = providerHealth[provider.id];
                      const ok = health && health !== 'loading' && health.connected;
                      const active = !providerCreating && selectedProvider === provider.id;
                      return (
                        <button
                          key={provider.id}
                          type="button"
                          className={`provider-item${active ? ' active' : ''}${provider.enabled === false ? ' off' : ''}`}
                          onClick={() => selectProvider(provider)}
                        >
                          <span className="provider-avatar">{provider.name.trim().slice(0, 1).toUpperCase() || 'P'}</span>
                          <span className="provider-item-name">{provider.name}</span>
                          <span className={`settings-dot ${ok ? 'ok' : 'bad'}`} />
                        </button>
                      );
                    })}
                    {filteredProviders.length === 0 && (
                      <div className="provider-sidebar-empty">{t('settings.providers.noMatch')}</div>
                    )}
                  </div>
                  <button type="button" className="provider-add-btn" onClick={startCreateProvider}>
                    + {t('settings.providers.addBtn')}
                  </button>
                </aside>
                <div className="provider-detail">
                  {providerCreating || selectedProviderRecord ? (
                    <>
                      <div className="provider-detail-head">
                        <input
                          className="provider-name-input"
                          value={providerNameDraft}
                          onChange={e => setProviderNameDraft(e.target.value)}
                          placeholder={t('settings.providers.namePlaceholder')}
                          spellCheck={false}
                        />
                        {!providerCreating && selectedProviderRecord && (
                          <Button
                            className={`plugin-toggle${selectedProviderRecord.enabled !== false ? ' on' : ''}`}
                            onClick={() => void handleToggleProvider(selectedProviderRecord)}
                            role="switch"
                            aria-checked={selectedProviderRecord.enabled !== false}
                            aria-label={t('settings.providers.toggleAria', { name: selectedProviderRecord.name })}
                          >
                            <span className="plugin-toggle-knob" />
                          </Button>
                        )}
                      </div>
                      {!providerCreating && selectedProviderRecord && (
                        <div className="provider-id-line">{t('settings.providers.idLabel')}：<code>{selectedProviderRecord.id}</code></div>
                      )}
                      <div className="provider-field">
                        <span className="settings-label">{t('settings.providers.baseUrlLabel')}</span>
                        <div className="provider-url-row">
                          <input
                            className="settings-input"
                            value={providerUrlDraft}
                            onChange={e => { setProviderUrlDraft(e.target.value); setProviderTestResult(null); }}
                            placeholder="http://127.0.0.1:8188"
                            spellCheck={false}
                          />
                          <Button
                            variant="raised"
                            size="md"
                            className="settings-btn provider-test-btn"
                            disabled={providerTesting || !providerUrlDraft.trim()}
                            onClick={() => void handleTestProvider()}
                          >
                            {providerTesting ? t('settings.providers.testing') : t('settings.providers.testBtn')}
                          </Button>
                        </div>
                        <div className="settings-status">
                          <span className={`settings-dot ${detailConnected ? 'ok' : 'bad'}`} />
                          <span>{detailStatus}</span>
                        </div>
                      </div>
                      {providerError && <div className="settings-error">{providerError}</div>}
                      {providerTip && <div className="settings-tip">{providerTip}</div>}
                      <div className="provider-detail-actions">
                        <Button
                          variant="primary"
                          size="md"
                          className="settings-btn"
                          disabled={providerBusy || !providerUrlDraft.trim()}
                          onClick={() => void handleSaveProvider()}
                        >
                          {providerBusy
                            ? t('common.saving')
                            : providerCreating
                              ? t('settings.providers.createBtn')
                              : t('settings.providers.saveBtn')}
                        </Button>
                        {providerCreating && (
                          <Button
                            variant="ghost"
                            size="md"
                            className="settings-btn"
                            onClick={() => { const target = selectedProviderRecord ?? providers[0]; if (target) selectProvider(target); else setProviderCreating(false); }}
                          >
                            {t('common.cancel')}
                          </Button>
                        )}
                        {!providerCreating && selectedProviderRecord && selectedProviderRecord.id !== 'default' && (
                          <Button variant="danger" size="md" className="settings-btn provider-delete-btn" onClick={() => void handleDeleteProvider()}>
                            {t('settings.providers.deleteBtn')}
                          </Button>
                        )}
                      </div>
                      {!providerCreating && modelListSection}
                    </>
                  ) : null}
                </div>
              </div>
            )}

            {active === 'agent' && (
              <section className="settings-section">
                <h3 className="settings-section-title">{t('settings.agent.title')}</h3>
                <p className="settings-section-desc">
                  {t('settings.agent.desc')}
                </p>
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
                  <span className="settings-field-hint">
                    {t('settings.agent.pollHint')}
                  </span>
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
                  <span className="settings-field-hint">
                    {t('settings.agent.fabricatedHint')}
                  </span>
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

            {active === 'skills' && <SkillsSettingsPanel />}

            {active === 'storage' && (
              <section className="settings-section">
                <h3 className="settings-section-title">{t('settings.storage.title')}</h3>
                <p className="settings-section-desc">
                  {t('settings.storage.desc')}
                </p>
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
      {mappingModal}
    </div>
  );
}
