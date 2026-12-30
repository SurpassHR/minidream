import { useTranslation } from 'react-i18next';
import type { CanvasCustomNodePlugin } from '../../api';
import type { CanvasNode } from './canvasTypes';
import { localizeText } from './customNodes';
import { formatShortcut, getShortcutBinding } from '../../shortcuts';

export interface CanvasMenuAction {
  id: string;
  label: string;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  separatorBefore?: boolean;
  onSelect: () => void;
}

interface CanvasContextMenuProps {
  x: number;
  y: number;
  viewWidth: number;
  viewHeight: number;
  kind: 'canvas' | 'node' | 'edge';
  node?: CanvasNode;
  selectedNodes?: CanvasNode[];
  nodeHasEdges?: boolean;
  nodeHasParams?: boolean;
  canUndo?: boolean;
  canRedo?: boolean;
  customPlugins?: CanvasCustomNodePlugin[];
  onOpenQuickAdd: () => void;
  onAddGenerator: () => void;
  onAddCustomNode?: (pluginId: string) => void;
  onAddText: () => void;
  onToggleAssets: () => void;
  onSelectAll: () => void;
  onFitView: () => void;
  onResetZoom: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onPreviewNode: (node: CanvasNode) => void;
  onReferenceToGenerator: (node: CanvasNode) => void;
  onAddNodeToContext?: (node: CanvasNode) => void;
  onGenerateNode: (nodeId: string) => void;
  onGenerateNodes: (nodeIds: string[]) => void;
  onCancelGenerateNode: (nodeId: string) => void;
  onToggleNodeParams: (nodeId: string) => void;
  onDuplicate: () => void;
  onBringToFront: (nodeId: string) => void;
  onSendToBack: (nodeId: string) => void;
  onDisconnectEdges: (nodeId: string) => void;
  onDelete: () => void;
  onClose: () => void;
}

const MENU_W = 216;
const ESTIMATED_H = 300;

export default function CanvasContextMenu(props: CanvasContextMenuProps) {
  const { t, i18n } = useTranslation();
  const { x, y, viewWidth, viewHeight, kind, node, onClose } = props;

  const actions: CanvasMenuAction[] = [];
  const shortcutOf = (actionId: string) => {
    const binding = getShortcutBinding(actionId);
    return binding ? formatShortcut(binding) : undefined;
  };

  if (kind === 'canvas') {
    actions.push(
      { id: 'quick-add', label: t('canvas.contextMenu.addNodeSearch'), shortcut: shortcutOf('canvas.quickAdd'), onSelect: props.onOpenQuickAdd },
      { id: 'add-gen', label: t('canvas.contextMenu.addGenerator'), shortcut: shortcutOf('canvas.addGenerator'), onSelect: props.onAddGenerator },
      ...(props.customPlugins ?? []).map(plugin => ({
        id: `add-custom-${plugin.id}`,
        label: localizeText(plugin.title, i18n.language, plugin.id),
        onSelect: () => props.onAddCustomNode?.(plugin.id),
      })),
      { id: 'add-text', label: t('canvas.contextMenu.addText'), shortcut: shortcutOf('canvas.addText'), onSelect: props.onAddText },
      { id: 'assets', label: t('canvas.contextMenu.toggleAssets'), shortcut: shortcutOf('canvas.toggleAssets'), onSelect: props.onToggleAssets },
      { id: 'select-all', label: t('canvas.contextMenu.selectAll'), shortcut: shortcutOf('canvas.selectAll'), separatorBefore: true, onSelect: props.onSelectAll },
      { id: 'fit', label: t('canvas.contextMenu.fitView'), shortcut: shortcutOf('canvas.fitView'), onSelect: props.onFitView },
      { id: 'reset-zoom', label: t('canvas.contextMenu.resetZoom'), shortcut: shortcutOf('canvas.resetZoom'), onSelect: props.onResetZoom },
      { id: 'undo', label: t('canvas.toolbar.undo'), shortcut: shortcutOf('canvas.undo'), disabled: !props.canUndo, separatorBefore: true, onSelect: props.onUndo },
      { id: 'redo', label: t('canvas.toolbar.redo'), shortcut: shortcutOf('canvas.redo'), disabled: !props.canRedo, onSelect: props.onRedo },
    );
  } else if (kind === 'node' && node) {
    const selectedNodesForMenu = props.selectedNodes?.length ? props.selectedNodes : [node];
    const selectedGenerators = selectedNodesForMenu.filter((item): item is CanvasNode & { kind: 'generator' } => item.kind === 'generator');
    if ((node.kind === 'image' || node.kind === 'video') && !node.pendingTaskId) {
      if (node.url) {
        actions.push(
          { id: 'preview', label: t('canvas.contextMenu.preview'), onSelect: () => props.onPreviewNode(node) },
        );
      }
      actions.push(
        { id: 'ref-gen', label: t('canvas.selection.referenceToGen'), onSelect: () => props.onReferenceToGenerator(node) },
      );
    } else if (node.kind === 'custom' && node.result?.url) {
      actions.push(
        { id: 'preview', label: t('canvas.contextMenu.preview'), onSelect: () => props.onPreviewNode(node) },
        { id: 'ref-gen', label: t('canvas.selection.referenceToGen'), onSelect: () => props.onReferenceToGenerator(node) },
      );
    }
    if (node.kind === 'custom') {
      const running = node.status === 'running';
      actions.push({
        id: 'custom-run',
        label: running ? t('canvas.custom.running') : t('canvas.custom.run'),
        disabled: running,
        onSelect: () => props.onGenerateNode(node.id),
      });
    } else if (node.kind === 'generator') {
      const multipleGenerators = selectedGenerators.length > 1;
      const runnableIds = selectedGenerators
        .filter(item => item.status !== 'queued' && item.status !== 'running')
        .map(item => item.id);
      const running = node.status === 'queued' || node.status === 'running';
      if (multipleGenerators) {
        actions.push({
          id: 'gen-run',
          label: t('canvas.contextMenu.runSelected', { count: runnableIds.length }),
          disabled: runnableIds.length === 0,
          onSelect: () => props.onGenerateNodes(runnableIds),
        });
      } else {
        actions.push({
          id: 'gen-run',
          label: running ? t('canvas.gen.cancel') : t('canvas.contextMenu.runNode'),
          onSelect: () => (running ? props.onCancelGenerateNode(node.id) : props.onGenerateNode(node.id)),
        });
      }
      if (props.nodeHasParams) {
        actions.push({
          id: 'gen-params',
          label: node.paramsExpanded ? t('canvas.contextMenu.collapseParams') : t('canvas.contextMenu.expandParams'),
          onSelect: () => props.onToggleNodeParams(node.id),
        });
      }
    }

    const canAddToContext = (
      ((node.kind === 'image' || node.kind === 'video') && !node.pendingTaskId && Boolean(node.url)) ||
      (node.kind === 'custom' && Boolean(node.result?.url))
    );
    if (props.onAddNodeToContext && canAddToContext) {
      actions.push({
        id: 'add-to-context',
        label: t('canvas.contextMenu.addToContext'),
        separatorBefore: actions.length > 0,
        onSelect: () => props.onAddNodeToContext?.(node),
      });
    }

    actions.push(
      { id: 'dup', label: t('canvas.contextMenu.duplicate'), shortcut: shortcutOf('canvas.duplicate'), separatorBefore: actions.length > 0, onSelect: props.onDuplicate },
      { id: 'front', label: t('canvas.contextMenu.bringToFront'), onSelect: () => props.onBringToFront(node.id) },
      { id: 'back', label: t('canvas.contextMenu.sendToBack'), onSelect: () => props.onSendToBack(node.id) },
      { id: 'unlink', label: t('canvas.contextMenu.disconnectEdges'), disabled: !props.nodeHasEdges, onSelect: () => props.onDisconnectEdges(node.id) },
      { id: 'delete', label: t('canvas.selection.delete'), shortcut: '⌫', danger: true, separatorBefore: true, onSelect: props.onDelete },
    );
  } else if (kind === 'edge') {
    actions.push({
      id: 'delete-edge',
      label: t('canvas.contextMenu.deleteEdge'),
      shortcut: '⌫',
      danger: true,
      onSelect: props.onDelete,
    });
  }

  const clampedX = Math.max(8, Math.min(x, Math.max(8, viewWidth - MENU_W - 8)));
  const clampedY = Math.max(8, Math.min(y, Math.max(8, viewHeight - ESTIMATED_H - 8)));

  return (
    <div
      className="canvas-context-menu"
      style={{ left: clampedX, top: clampedY, width: MENU_W }}
      role="menu"
      onPointerDown={e => e.stopPropagation()}
      onContextMenu={e => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onWheel={e => e.stopPropagation()}
    >
      {actions.map(action => (
        <div key={action.id}>
          {action.separatorBefore && <div className="canvas-menu-sep" role="separator" />}
          <button
            type="button"
            role="menuitem"
            className={`canvas-menu-item${action.danger ? ' is-danger' : ''}`}
            disabled={action.disabled}
            onClick={() => {
              onClose();
              action.onSelect();
            }}
          >
            <span>{action.label}</span>
            {action.shortcut && <kbd className="canvas-menu-shortcut">{action.shortcut}</kbd>}
          </button>
        </div>
      ))}
    </div>
  );
}
