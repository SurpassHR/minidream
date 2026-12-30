import { useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import Button from '../Button';
import { nodesBounds } from './canvasGeometry';
import { getUiScaleFactor } from '../../uiScale';
import type { CanvasNode, CanvasViewport } from './canvasTypes';

interface CanvasMinimapProps {
  nodes: CanvasNode[];
  selectedIds: Set<string>;
  viewport: CanvasViewport;
  viewWidth: number;
  viewHeight: number;
  onPanToWorldCenter: (worldX: number, worldY: number) => void;
  onZoomStep: (factor: number) => void;
  onResetZoom: () => void;
  onFitView: () => void;
}

const MAP_W = 156;
const MAP_H = 98;
const MAP_PAD = 10;

export default function CanvasMinimap({
  nodes,
  selectedIds,
  viewport,
  viewWidth,
  viewHeight,
  onPanToWorldCenter,
  onZoomStep,
  onResetZoom,
  onFitView,
}: CanvasMinimapProps) {
  const { t } = useTranslation();
  const draggingRef = useRef(false);
  const svgRef = useRef<SVGSVGElement>(null);

  const mapMetrics = useMemo(() => {
    const viewWorldX = -viewport.x / viewport.scale;
    const viewWorldY = -viewport.y / viewport.scale;
    const viewWorldW = Math.max(1, viewWidth / viewport.scale);
    const viewWorldH = Math.max(1, viewHeight / viewport.scale);

    const nb = nodesBounds(nodes);
    const minX = nb ? Math.min(nb.x, viewWorldX) - 120 : viewWorldX - 200;
    const minY = nb ? Math.min(nb.y, viewWorldY) - 120 : viewWorldY - 200;
    const maxX = nb ? Math.max(nb.x + nb.width, viewWorldX + viewWorldW) + 120 : viewWorldX + viewWorldW + 200;
    const maxY = nb ? Math.max(nb.y + nb.height, viewWorldY + viewWorldH) + 120 : viewWorldY + viewWorldH + 200;

    const worldW = Math.max(1, maxX - minX);
    const worldH = Math.max(1, maxY - minY);
    const scale = Math.min((MAP_W - MAP_PAD * 2) / worldW, (MAP_H - MAP_PAD * 2) / worldH);
    const offsetX = (MAP_W - worldW * scale) / 2 - minX * scale;
    const offsetY = (MAP_H - worldH * scale) / 2 - minY * scale;

    return {
      scale,
      offsetX,
      offsetY,
      viewRect: {
        x: viewWorldX * scale + offsetX,
        y: viewWorldY * scale + offsetY,
        width: viewWorldW * scale,
        height: viewWorldH * scale,
      },
    };
  }, [nodes, viewport, viewWidth, viewHeight]);

  const panFromPointer = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const uiScale = getUiScaleFactor();
    const mx = (clientX - rect.left) / uiScale;
    const my = (clientY - rect.top) / uiScale;
    const worldX = (mx - mapMetrics.offsetX) / mapMetrics.scale;
    const worldY = (my - mapMetrics.offsetY) / mapMetrics.scale;
    onPanToWorldCenter(worldX, worldY);
  };

  return (
    <div
      className="canvas-minimap-wrap"
      onPointerDown={e => e.stopPropagation()}
      onWheel={e => e.stopPropagation()}
    >
      <div className="canvas-minimap">
        <svg
          ref={svgRef}
          width={MAP_W}
          height={MAP_H}
          viewBox={`0 0 ${MAP_W} ${MAP_H}`}
          className="canvas-minimap-svg"
          role="img"
          aria-label={t('canvas.minimap.aria')}
          onPointerDown={e => {
            if (e.button !== 0) return;
            e.preventDefault();
            e.currentTarget.setPointerCapture(e.pointerId);
            draggingRef.current = true;
            panFromPointer(e.clientX, e.clientY);
          }}
          onPointerMove={e => {
            if (!draggingRef.current) return;
            panFromPointer(e.clientX, e.clientY);
          }}
          onPointerUp={() => {
            draggingRef.current = false;
          }}
          onPointerCancel={() => {
            draggingRef.current = false;
          }}
        >
          {nodes.map(node => (
            <rect
              key={node.id}
              x={node.x * mapMetrics.scale + mapMetrics.offsetX}
              y={node.y * mapMetrics.scale + mapMetrics.offsetY}
              width={Math.max(3, node.width * mapMetrics.scale)}
              height={Math.max(2, node.height * mapMetrics.scale)}
              rx={1.5}
              className={`canvas-minimap-node is-${node.kind}${selectedIds.has(node.id) ? ' is-selected' : ''}`}
            />
          ))}
          <rect
            x={mapMetrics.viewRect.x}
            y={mapMetrics.viewRect.y}
            width={Math.max(4, mapMetrics.viewRect.width)}
            height={Math.max(4, mapMetrics.viewRect.height)}
            rx={2}
            className="canvas-minimap-viewport"
          />
        </svg>
      </div>
      <div className="canvas-zoom-bar">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="canvas-zoom-btn"
          onClick={() => onZoomStep(0.84)}
          title={t('canvas.minimap.zoomOut')}
          aria-label={t('canvas.minimap.zoomOut')}
        >
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none"><path d="M3.5 8h9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="canvas-zoom-readout"
          onClick={onResetZoom}
          title={t('canvas.minimap.resetZoomHint')}
        >
          {Math.round(viewport.scale * 100)}%
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="canvas-zoom-btn"
          onClick={() => onZoomStep(1.18)}
          title={t('canvas.minimap.zoomIn')}
          aria-label={t('canvas.minimap.zoomIn')}
        >
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none"><path d="M8 3.5v9M3.5 8h9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
        </Button>
        <span className="canvas-toolbar-sep is-short" aria-hidden="true" />
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="canvas-zoom-btn"
          onClick={onFitView}
          title={t('canvas.minimap.fitHint')}
          aria-label={t('canvas.minimap.fit')}
        >
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none"><path d="M2.5 6V3.5a1 1 0 0 1 1-1H6M10 2.5h2.5a1 1 0 0 1 1 1V6M13.5 10v2.5a1 1 0 0 1-1 1H10M6 13.5H3.5a1 1 0 0 1-1-1V10" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </Button>
      </div>
    </div>
  );
}
