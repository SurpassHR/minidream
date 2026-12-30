import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  updateCanvasWorkflow,
  type CanvasFinalCutRecord,
  type CanvasSummary,
  type CanvasWorkflowMeta,
  type ShortVideoStage,
  type WorkflowSpec,
} from '../api';
import type { SessionAsset } from '../sessionAssets';
import Button from './Button';
import SessionAssetsPanel from './SessionAssetsPanel';
import { IconClose, IconMaximize, IconWorkflow } from './Icons';
import CanvasView from './canvas/CanvasView';
import FinalCutPanel from './canvas/FinalCutPanel';
import WorkflowStageBar from './canvas/WorkflowStageBar';
import type { CanvasEdge, CanvasNode } from './canvas/canvasTypes';

export type GenerateSplitTab = 'workflow' | 'assembly' | 'assets';

interface GenerateSplitPanelProps {
  activeTab: GenerateSplitTab;
  onSelectTab: (tab: GenerateSplitTab) => void;
  onClose: () => void;
  boundCanvasId: string | null;
  boundCanvasTitle: string;
  canvasList: CanvasSummary[];
  workflows: WorkflowSpec[];
  sessionAssets: SessionAsset[];
  sending?: boolean;
  onCreateWorkflowCanvas: () => void;
  onBindCanvas: (canvasId: string) => void;
  onOpenFullCanvas: (canvasId: string) => void;
  onCanvasSynced?: (summary: { id: string; title: string; updatedAt: number; nodeCount: number }) => void;
  onCanvasDeleted?: (id: string) => void;
  onAddNodeToContext?: (asset: SessionAsset) => void;
  onAdvanceStage: (nextStage: ShortVideoStage) => void;
}

export default function GenerateSplitPanel({
  activeTab,
  onSelectTab,
  onClose,
  boundCanvasId,
  boundCanvasTitle,
  canvasList,
  workflows,
  sessionAssets,
  sending = false,
  onCreateWorkflowCanvas,
  onBindCanvas,
  onOpenFullCanvas,
  onCanvasSynced,
  onCanvasDeleted,
  onAddNodeToContext,
  onAdvanceStage,
}: GenerateSplitPanelProps) {
  const { t } = useTranslation();
  const [canvasNodes, setCanvasNodes] = useState<CanvasNode[]>([]);
  const [canvasEdges, setCanvasEdges] = useState<CanvasEdge[]>([]);
  const [canvasWorkflow, setCanvasWorkflow] = useState<CanvasWorkflowMeta | undefined>(undefined);
  const [focusReq, setFocusReq] = useState<{ stage: ShortVideoStage; nonce: number } | null>(null);
  const [runReq, setRunReq] = useState<{ stage: 'asset' | 'video'; nonce: number } | null>(null);
  const [takeReq, setTakeReq] = useState<{ nodeId: string; takeId?: string; nonce: number } | null>(null);

  useEffect(() => {
    setCanvasNodes([]);
    setCanvasEdges([]);
    setCanvasWorkflow(undefined);
    setFocusReq(null);
    setRunReq(null);
    setTakeReq(null);
  }, [boundCanvasId]);

  const handleCanvasStateChange = useCallback(
    (state: { nodes: CanvasNode[]; edges: CanvasEdge[]; workflow?: CanvasWorkflowMeta }) => {
      setCanvasNodes(state.nodes);
      setCanvasEdges(state.edges);
      setCanvasWorkflow(state.workflow);
    },
    [],
  );

  const currentStage: ShortVideoStage = canvasWorkflow?.stage ?? 'script';

  const videoClipCount = useMemo(
    () => canvasNodes.filter(n => n.kind === 'video').length,
    [canvasNodes],
  );

  const handleFocusStage = useCallback(
    (stage: ShortVideoStage) => {
      if (stage === 'assembly') {
        onSelectTab('assembly');
        return;
      }
      if (activeTab !== 'workflow') {
        onSelectTab('workflow');
      }
      setFocusReq({ stage, nonce: Date.now() });
    },
    [activeTab, onSelectTab],
  );

  const handleRunStage = useCallback((stage: 'asset' | 'video') => {
    setRunReq({ stage, nonce: Date.now() });
  }, []);

  const handleSelectTake = useCallback((nodeId: string, takeId?: string) => {
    setTakeReq({ nodeId, ...(takeId ? { takeId } : {}), nonce: Date.now() });
  }, []);

  const handleUpdateShotOrder = useCallback(
    (shotOrder: string[]) => {
      if (!boundCanvasId) return;
      setCanvasWorkflow(prev => ({
        kind: 'short-video',
        stage: prev?.stage ?? 'assembly',
        ...prev,
        shotOrder,
      }));
      void updateCanvasWorkflow(boundCanvasId, { shotOrder }).catch(() => undefined);
    },
    [boundCanvasId],
  );

  const handleFinalCutExported = useCallback((finalCut: CanvasFinalCutRecord) => {
    setCanvasWorkflow(prev => ({
      kind: 'short-video',
      stage: 'assembly',
      ...prev,
      shotOrder: finalCut.clipNodeIds,
      finalCut,
    }));
  }, []);

  return (
    <aside className="session-assets-panel generate-split-panel" aria-label={t('split.aria')}>
      <div className="split-panel-head">
        <div className="split-panel-tabs" role="tablist" aria-label={t('split.tabsAria')}>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'workflow'}
            className={`split-panel-tab${activeTab === 'workflow' ? ' is-active' : ''}`}
            onClick={() => onSelectTab('workflow')}
          >
            <span>{t('split.tabWorkflow')}</span>
            {canvasNodes.length > 0 && <span className="split-panel-badge">{canvasNodes.length}</span>}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'assembly'}
            className={`split-panel-tab${activeTab === 'assembly' ? ' is-active' : ''}`}
            onClick={() => onSelectTab('assembly')}
          >
            <span>{t('split.tabAssembly')}</span>
            {videoClipCount > 0 && <span className="split-panel-badge">{videoClipCount}</span>}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'assets'}
            className={`split-panel-tab${activeTab === 'assets' ? ' is-active' : ''}`}
            onClick={() => onSelectTab('assets')}
          >
            <span>{t('split.tabAssets')}</span>
            {sessionAssets.length > 0 && <span className="split-panel-badge">{sessionAssets.length}</span>}
          </button>
        </div>

        <div className="split-panel-head-actions">
          {boundCanvasId && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="split-panel-icon-btn"
              onClick={() => onOpenFullCanvas(boundCanvasId)}
              title={t('split.openFullCanvas')}
              aria-label={t('split.openFullCanvas')}
            >
              <IconMaximize size={14} strokeWidth={1.85} />
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="split-panel-icon-btn"
            onClick={onClose}
            title={t('assets.collapse')}
            aria-label={t('assets.collapse')}
          >
            <IconClose size={14} strokeWidth={1.85} />
          </Button>
        </div>
      </div>

      <div className="split-panel-body">
        {boundCanvasId && (
          <div className={`split-panel-pane${activeTab === 'workflow' ? ' is-active' : ''}`}>
            <WorkflowStageBar
              stage={currentStage}
              nodes={canvasNodes}
              edges={canvasEdges}
              disabled={sending}
              onFocusStage={handleFocusStage}
              onRunStage={handleRunStage}
              onAdvanceStage={onAdvanceStage}
            />
            <div className="split-canvas-host">
              <CanvasView
                key={boundCanvasId}
                workflows={workflows}
                canvasId={boundCanvasId}
                canvasTitle={boundCanvasTitle}
                isActive={activeTab === 'workflow'}
                embedded
                focusStageRequest={focusReq}
                runStageRequest={runReq}
                selectTakeRequest={takeReq}
                onCanvasStateChange={handleCanvasStateChange}
                onCanvasSynced={onCanvasSynced}
                onCanvasDeleted={onCanvasDeleted}
                onAddNodeToContext={onAddNodeToContext}
              />
            </div>
          </div>
        )}

        {activeTab === 'workflow' && !boundCanvasId && (
          <div className="split-workflow-empty">
            <div className="split-workflow-empty-icon" aria-hidden="true">
              <IconWorkflow size={24} strokeWidth={1.6} />
            </div>
            <h3 className="split-workflow-empty-title">{t('split.emptyWorkflowTitle')}</h3>
            <p className="split-workflow-empty-desc">{t('split.emptyWorkflowDesc')}</p>
            <div className="split-workflow-empty-actions">
              <Button type="button" variant="primary" size="sm" onClick={onCreateWorkflowCanvas}>
                {t('split.createCanvas')}
              </Button>
              {canvasList.length > 0 && (
                <select
                  className="split-workflow-select"
                  defaultValue=""
                  aria-label={t('split.bindExisting')}
                  onChange={e => {
                    const id = e.target.value;
                    if (id) onBindCanvas(id);
                  }}
                >
                  <option value="" disabled>{t('split.bindExisting')}</option>
                  {canvasList.map(c => (
                    <option key={c.id} value={c.id}>{c.title}</option>
                  ))}
                </select>
              )}
            </div>
          </div>
        )}

        {activeTab === 'assembly' && (
          <div className="split-panel-pane is-active is-scrollable">
            <FinalCutPanel
              canvasId={boundCanvasId}
              canvasTitle={boundCanvasTitle}
              nodes={canvasNodes}
              edges={canvasEdges}
              workflow={canvasWorkflow}
              onSelectTake={handleSelectTake}
              onUpdateShotOrder={handleUpdateShotOrder}
              onFinalCutExported={handleFinalCutExported}
              onOpenWorkflow={() => onSelectTab('workflow')}
            />
          </div>
        )}

        {activeTab === 'assets' && (
          <div className="split-panel-pane is-active">
            <SessionAssetsPanel assets={sessionAssets} embedded />
          </div>
        )}
      </div>
    </aside>
  );
}
