import type {
  AlignAction,
  CanvasNode,
  CanvasPoint,
  CanvasRect,
  CanvasViewport,
  SnapGuide,
} from './canvasTypes';
import { getUiScaleFactor } from '../../uiScale';

export const MIN_SCALE = 0.15;
export const MAX_SCALE = 3;

export function clampScale(scale: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

export function screenToWorld(
  clientX: number,
  clientY: number,
  rect: DOMRect,
  viewport: CanvasViewport,
): CanvasPoint {
  const uiScale = getUiScaleFactor();
  return {
    x: ((clientX - rect.left) / uiScale - viewport.x) / viewport.scale,
    y: ((clientY - rect.top) / uiScale - viewport.y) / viewport.scale,
  };
}

export function worldToScreen(
  worldX: number,
  worldY: number,
  viewport: CanvasViewport,
): CanvasPoint {
  return {
    x: worldX * viewport.scale + viewport.x,
    y: worldY * viewport.scale + viewport.y,
  };
}

export function zoomAroundPoint(
  viewport: CanvasViewport,
  nextScale: number,
  anchorX: number,
  anchorY: number,
): CanvasViewport {
  const clamped = clampScale(nextScale);
  const worldX = (anchorX - viewport.x) / viewport.scale;
  const worldY = (anchorY - viewport.y) / viewport.scale;
  return {
    scale: clamped,
    x: anchorX - worldX * clamped,
    y: anchorY - worldY * clamped,
  };
}

export function nodesBounds(nodes: CanvasNode[]): CanvasRect | null {
  if (nodes.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const node of nodes) {
    minX = Math.min(minX, node.x);
    minY = Math.min(minY, node.y);
    maxX = Math.max(maxX, node.x + node.width);
    maxY = Math.max(maxY, node.y + node.height);
  }
  return {
    x: minX,
    y: minY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  };
}

export function fitBoundsViewport(
  nodes: CanvasNode[],
  viewWidth: number,
  viewHeight: number,
  padding = 72,
): CanvasViewport {
  const bounds = nodesBounds(nodes);
  if (!bounds || viewWidth <= 0 || viewHeight <= 0) {
    return { x: 80, y: 80, scale: 1 };
  }
  const availW = Math.max(80, viewWidth - padding * 2);
  const availH = Math.max(80, viewHeight - padding * 2);
  const rawScale = Math.min(availW / bounds.width, availH / bounds.height);
  const scale = Math.min(1.2, Math.max(0.2, rawScale));
  const x = (viewWidth - bounds.width * scale) / 2 - bounds.x * scale;
  const y = (viewHeight - bounds.height * scale) / 2 - bounds.y * scale;
  return { x, y, scale };
}

export function normalizeRect(start: CanvasPoint, end: CanvasPoint): CanvasRect {
  return {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    width: Math.abs(end.x - start.x),
    height: Math.abs(end.y - start.y),
  };
}

export function rectsIntersect(a: CanvasRect, b: CanvasRect): boolean {
  return (
    a.x <= b.x + b.width &&
    a.x + a.width >= b.x &&
    a.y <= b.y + b.height &&
    a.y + a.height >= b.y
  );
}

export function pointInRect(point: CanvasPoint, rect: CanvasRect): boolean {
  return (
    point.x >= rect.x &&
    point.x <= rect.x + rect.width &&
    point.y >= rect.y &&
    point.y <= rect.y + rect.height
  );
}

export function computeSnapGuides(
  _movingIds: Set<string>,
  proposedBounds: CanvasRect,
  staticNodes: CanvasNode[],
  thresholdWorld: number,
): { dx: number; dy: number; guides: SnapGuide[] } {
  const movingX = [
    proposedBounds.x,
    proposedBounds.x + proposedBounds.width / 2,
    proposedBounds.x + proposedBounds.width,
  ];
  const movingY = [
    proposedBounds.y,
    proposedBounds.y + proposedBounds.height / 2,
    proposedBounds.y + proposedBounds.height,
  ];

  let bestDx = Infinity;
  let bestXGuide: SnapGuide | null = null;
  let bestDy = Infinity;
  let bestYGuide: SnapGuide | null = null;

  for (const node of staticNodes) {
    const staticX = [node.x, node.x + node.width / 2, node.x + node.width];
    const staticY = [node.y, node.y + node.height / 2, node.y + node.height];

    for (const mx of movingX) {
      for (const sx of staticX) {
        const diff = sx - mx;
        if (Math.abs(diff) <= thresholdWorld && Math.abs(diff) < Math.abs(bestDx)) {
          bestDx = diff;
          bestXGuide = {
            orientation: 'vertical',
            position: sx,
            start: Math.min(proposedBounds.y, node.y) - 18,
            end: Math.max(proposedBounds.y + proposedBounds.height, node.y + node.height) + 18,
          };
        }
      }
    }

    for (const my of movingY) {
      for (const sy of staticY) {
        const diff = sy - my;
        if (Math.abs(diff) <= thresholdWorld && Math.abs(diff) < Math.abs(bestDy)) {
          bestDy = diff;
          bestYGuide = {
            orientation: 'horizontal',
            position: sy,
            start: Math.min(proposedBounds.x, node.x) - 18,
            end: Math.max(proposedBounds.x + proposedBounds.width, node.x + node.width) + 18,
          };
        }
      }
    }
  }

  const dx = Number.isFinite(bestDx) ? bestDx : 0;
  const dy = Number.isFinite(bestDy) ? bestDy : 0;
  const guides: SnapGuide[] = [];

  if (bestXGuide) {
    guides.push({
      ...bestXGuide,
      start: Math.min(bestXGuide.start, proposedBounds.y + dy - 18),
      end: Math.max(bestXGuide.end, proposedBounds.y + dy + proposedBounds.height + 18),
    });
  }
  if (bestYGuide) {
    guides.push({
      ...bestYGuide,
      start: Math.min(bestYGuide.start, proposedBounds.x + dx - 18),
      end: Math.max(bestYGuide.end, proposedBounds.x + dx + proposedBounds.width + 18),
    });
  }

  return { dx, dy, guides };
}

export function alignOrDistributeNodes(
  nodes: CanvasNode[],
  selectedIds: Set<string>,
  action: AlignAction,
): CanvasNode[] {
  const selected = nodes.filter(node => selectedIds.has(node.id));
  if (selected.length < 2) return nodes;

  const updates = new Map<string, { x?: number; y?: number }>();
  const minX = Math.min(...selected.map(n => n.x));
  const maxX = Math.max(...selected.map(n => n.x + n.width));
  const minY = Math.min(...selected.map(n => n.y));
  const maxY = Math.max(...selected.map(n => n.y + n.height));
  const midX = (minX + maxX) / 2;
  const midY = (minY + maxY) / 2;

  switch (action) {
    case 'left':
      selected.forEach(n => updates.set(n.id, { x: minX }));
      break;
    case 'centerH':
      selected.forEach(n => updates.set(n.id, { x: Math.round(midX - n.width / 2) }));
      break;
    case 'right':
      selected.forEach(n => updates.set(n.id, { x: maxX - n.width }));
      break;
    case 'top':
      selected.forEach(n => updates.set(n.id, { y: minY }));
      break;
    case 'centerV':
      selected.forEach(n => updates.set(n.id, { y: Math.round(midY - n.height / 2) }));
      break;
    case 'bottom':
      selected.forEach(n => updates.set(n.id, { y: maxY - n.height }));
      break;
    case 'distributeH': {
      if (selected.length < 3) return nodes;
      const sorted = [...selected].sort((a, b) => a.x - b.x);
      const totalWidth = sorted.reduce((sum, n) => sum + n.width, 0);
      const span = sorted[sorted.length - 1]!.x + sorted[sorted.length - 1]!.width - sorted[0]!.x;
      const gap = (span - totalWidth) / (sorted.length - 1);
      let cursor = sorted[0]!.x;
      for (const n of sorted) {
        updates.set(n.id, { x: Math.round(cursor) });
        cursor += n.width + gap;
      }
      break;
    }
    case 'distributeV': {
      if (selected.length < 3) return nodes;
      const sorted = [...selected].sort((a, b) => a.y - b.y);
      const totalHeight = sorted.reduce((sum, n) => sum + n.height, 0);
      const span = sorted[sorted.length - 1]!.y + sorted[sorted.length - 1]!.height - sorted[0]!.y;
      const gap = (span - totalHeight) / (sorted.length - 1);
      let cursor = sorted[0]!.y;
      for (const n of sorted) {
        updates.set(n.id, { y: Math.round(cursor) });
        cursor += n.height + gap;
      }
      break;
    }
  }

  return nodes.map(node => {
    const patch = updates.get(node.id);
    return patch ? { ...node, ...patch } : node;
  });
}

export function portPosition(node: CanvasNode, side: 'input' | 'output'): CanvasPoint {
  return {
    x: side === 'input' ? node.x : node.x + node.width,
    y: node.y + node.height / 2,
  };
}

export function computeEdgePath(source: CanvasPoint, target: CanvasPoint): string {
  const dx = Math.max(60, Math.abs(target.x - source.x) * 0.45);
  return `M ${source.x} ${source.y} C ${source.x + dx} ${source.y}, ${target.x - dx} ${target.y}, ${target.x} ${target.y}`;
}

export function ratioToDimensions(ratio: string, base = 280): { width: number; height: number } {
  switch (ratio) {
    case '16:9':
      return { width: Math.round(base * 1.25), height: Math.round((base * 1.25 * 9) / 16) };
    case '9:16':
      return { width: Math.round((base * 9) / 12), height: Math.round((base * 16) / 12) };
    case '4:3':
      return { width: Math.round(base * 1.12), height: Math.round((base * 1.12 * 3) / 4) };
    case '3:4':
      return { width: Math.round((base * 3) / 3.4), height: Math.round((base * 4) / 3.4) };
    case '1:1':
    default:
      return { width: base, height: base };
  }
}
