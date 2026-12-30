import { ratioToDimensions } from './canvasGeometry';
import type { CanvasEdge, CanvasNode, CanvasPersistedState, CanvasViewport } from './canvasTypes';

export const CANVAS_STORAGE_KEY = 'minidream.canvas.demo.v1';

const DEMO_PALETTES: Array<[string, string, string]> = [
  ['#1d3557', '#457b9d', '#f1faee'],
  ['#2b2d42', '#7c3aed', '#f472b6'],
  ['#0f172a', '#2563eb', '#38bdf8'],
  ['#1e293b', '#0d9488', '#fde68a'],
  ['#3b0764', '#9333ea', '#fb7185'],
  ['#172554', '#0ea5e9', '#a5f3fc'],
];

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function makeDemoPosterDataUrl(
  title: string,
  subtitle: string,
  palette: [string, string, string],
  width: number,
  height: number,
  badge?: string,
): string {
  const [c1, c2, c3] = palette;
  const safeTitle = escapeXml(title.slice(0, 26));
  const safeSubtitle = escapeXml(subtitle.slice(0, 44));
  const safeBadge = badge ? escapeXml(badge) : '';
  const cx1 = Math.round(width * 0.28);
  const cy1 = Math.round(height * 0.26);
  const cx2 = Math.round(width * 0.74);
  const cy2 = Math.round(height * 0.68);
  const r1 = Math.round(Math.max(width, height) * 0.42);
  const r2 = Math.round(Math.max(width, height) * 0.34);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${c1}" />
      <stop offset="55%" stop-color="${c2}" />
      <stop offset="100%" stop-color="${c1}" />
    </linearGradient>
    <radialGradient id="glow1" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="${c3}" stop-opacity="0.72" />
      <stop offset="100%" stop-color="${c3}" stop-opacity="0" />
    </radialGradient>
    <radialGradient id="glow2" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="${c2}" stop-opacity="0.88" />
      <stop offset="100%" stop-color="${c1}" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="scrim" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#05070c" stop-opacity="0" />
      <stop offset="100%" stop-color="#05070c" stop-opacity="0.62" />
    </linearGradient>
  </defs>
  <rect width="${width}" height="${height}" fill="url(#bg)" />
  <circle cx="${cx1}" cy="${cy1}" r="${r1}" fill="url(#glow1)" />
  <circle cx="${cx2}" cy="${cy2}" r="${r2}" fill="url(#glow2)" />
  <path d="M0 ${Math.round(height * 0.72)} Q ${Math.round(width * 0.35)} ${Math.round(height * 0.56)}, ${Math.round(width * 0.7)} ${Math.round(height * 0.68)} T ${width} ${Math.round(height * 0.62)} L ${width} ${height} L 0 ${height} Z" fill="${c1}" fill-opacity="0.52" />
  <path d="M0 ${Math.round(height * 0.8)} Q ${Math.round(width * 0.45)} ${Math.round(height * 0.7)}, ${width} ${Math.round(height * 0.82)} L ${width} ${height} L 0 ${height} Z" fill="${c3}" fill-opacity="0.16" />
  <rect width="${width}" height="${height}" fill="url(#scrim)" />
  ${safeBadge ? `<rect x="18" y="18" width="${Math.max(58, safeBadge.length * 10 + 20)}" height="26" rx="13" fill="rgba(10,12,18,0.48)" stroke="rgba(255,255,255,0.28)" /><text x="${18 + Math.max(58, safeBadge.length * 10 + 20) / 2}" y="35" text-anchor="middle" fill="#ffffff" font-family="-apple-system, BlinkMacSystemFont, PingFang SC, sans-serif" font-size="12" font-weight="600">${safeBadge}</text>` : ''}
  <text x="22" y="${height - 46}" fill="#ffffff" font-family="-apple-system, BlinkMacSystemFont, PingFang SC, sans-serif" font-size="${Math.max(18, Math.round(Math.min(width, height) * 0.055))}" font-weight="600">${safeTitle}</text>
  <text x="22" y="${height - 22}" fill="rgba(255,255,255,0.82)" font-family="-apple-system, BlinkMacSystemFont, PingFang SC, sans-serif" font-size="13">${safeSubtitle}</text>
</svg>`;

  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function buildMockGeneratedUrl(
  prompt: string,
  ratio: string,
  mode: 'image' | 'video',
  seed: number,
): string {
  const palette = DEMO_PALETTES[Math.abs(seed) % DEMO_PALETTES.length]!;
  const dims = ratioToDimensions(ratio, 512);
  const cleanPrompt = prompt.trim() || '创意画面预览';
  const title = cleanPrompt.length > 14 ? `${cleanPrompt.slice(0, 14)}…` : cleanPrompt;
  const subtitle = cleanPrompt.length > 14 ? cleanPrompt.slice(14, 54) : `${mode === 'video' ? '视频分镜预览' : 'AI 图像预览'} · #${seed % 1000}`;
  const badge = `${mode === 'video' ? 'VIDEO' : 'DEMO'} · ${ratio}`;
  return makeDemoPosterDataUrl(title, subtitle, palette, dims.width, dims.height, badge);
}

export function createInitialDemoState(): {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  viewport: CanvasViewport;
} {
  const refUrl = makeDemoPosterDataUrl(
    '霓虹雨夜参考',
    '冷暖撞色 · 湿润路面反射 · 广角电影构图',
    ['#0f172a', '#2563eb', '#f472b6'],
    640,
    480,
    'REF · 4:3',
  );
  const outUrl = makeDemoPosterDataUrl(
    '雨夜赛博街景',
    '变体 01 · 电影级景深与蓝紫霓虹雾气',
    ['#1e1b4b', '#4f46e5', '#38bdf8'],
    768,
    432,
    'OUT · 16:9',
  );

  const nodes: CanvasNode[] = [
    {
      id: 'demo-ref-1',
      kind: 'image',
      title: '霓虹雨夜参考图',
      x: 80,
      y: 120,
      width: 280,
      height: 210,
      zIndex: 1,
      url: refUrl,
      naturalWidth: 640,
      naturalHeight: 480,
    },
    {
      id: 'demo-note-1',
      kind: 'text',
      title: '分镜与风格笔记',
      x: 80,
      y: 376,
      width: 280,
      height: 170,
      zIndex: 2,
      tone: 'blue',
      content: '镜头方向：低机位仰拍街道\n光线氛围：雨雾散射蓝青霓虹 + 暖色灯牌点缀\n提示：尝试拖动卡片触发对齐吸附，或从图片右侧端口拖线到生成器。',
    },
    {
      id: 'demo-gen-1',
      kind: 'generator',
      title: 'AI 画面生成器',
      x: 456,
      y: 150,
      width: 380,
      height: 360,
      zIndex: 3,
      providerId: 'default',
      workflowId: 'demo-flux',
      mode: 'image',
      prompt: '雨夜未来东京街景，湿润柏油路面反射粉蓝霓虹招牌，电影感景深，35mm 镜头',
      textInputs: {
        prompt: '雨夜未来东京街景，湿润柏油路面反射粉蓝霓虹招牌，电影感景深，35mm 镜头',
      },
      paramValues: {},
      paramsExpanded: false,
      model: 'demo-flux',
      ratio: '16:9',
      status: 'done',
      progress: 100,
    },
    {
      id: 'demo-out-1',
      kind: 'image',
      title: '雨夜赛博街景 · 变体 01',
      x: 936,
      y: 218,
      width: 336,
      height: 189,
      zIndex: 4,
      url: outUrl,
      naturalWidth: 768,
      naturalHeight: 432,
      generation: {
        prompt: '雨夜未来东京街景，湿润柏油路面反射粉蓝霓虹招牌，电影感景深，35mm 镜头',
        ratio: '16:9',
        workflowId: 'demo-flux',
      },
    },
  ];

  const edges: CanvasEdge[] = [
    {
      id: 'edge-demo-ref-1-demo-gen-1',
      sourceId: 'demo-ref-1',
      targetId: 'demo-gen-1',
      targetInputId: 'reference',
      kind: 'reference',
    },
    {
      id: 'edge-demo-gen-1-demo-out-1',
      sourceId: 'demo-gen-1',
      targetId: 'demo-out-1',
      kind: 'output',
    },
  ];

  return {
    nodes,
    edges,
    viewport: { x: 40, y: 48, scale: 0.92 },
  };
}

export function normalizeCanvasNodes(
  rawNodes: CanvasNode[],
  options: { resetTransient?: boolean } = {},
): CanvasNode[] {
  const resetTransient = Boolean(options.resetTransient);
  return rawNodes.map(node => {
    if (node.kind === 'custom') {
      if (!resetTransient || node.status !== 'running') return node;
      return { ...node, status: node.result?.url ? ('done' as const) : ('idle' as const), error: undefined };
    }
    if (node.kind !== 'generator') return node;
    const legacy = node as Partial<typeof node>;
    const isTransient = node.status === 'queued' || node.status === 'running';
    const base = {
      ...node,
      providerId: typeof legacy.providerId === 'string' && legacy.providerId ? legacy.providerId : 'default',
      workflowId: typeof legacy.workflowId === 'string' && legacy.workflowId ? legacy.workflowId : (legacy.model || 'demo-flux'),
      textInputs:
        legacy.textInputs && typeof legacy.textInputs === 'object'
          ? legacy.textInputs
          : legacy.prompt
            ? { prompt: legacy.prompt }
            : {},
      paramValues:
        legacy.paramValues && typeof legacy.paramValues === 'object'
          ? legacy.paramValues
          : {},
      paramsExpanded: Boolean(legacy.paramsExpanded),
    };
    if (!resetTransient) return base;
    return {
      ...base,
      status: isTransient ? ('idle' as const) : node.status,
      progress: isTransient ? 0 : node.progress,
      activeTaskId: undefined,
      error: undefined,
    };
  });
}

export function loadCanvasDemoState(): {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  viewport: CanvasViewport;
} {
  try {
    const raw = localStorage.getItem(CANVAS_STORAGE_KEY);
    if (!raw) return createInitialDemoState();
    const parsed = JSON.parse(raw) as Partial<CanvasPersistedState>;
    if (
      parsed.version !== 1 ||
      !Array.isArray(parsed.nodes) ||
      !Array.isArray(parsed.edges) ||
      !parsed.viewport ||
      typeof parsed.viewport.x !== 'number' ||
      typeof parsed.viewport.y !== 'number' ||
      typeof parsed.viewport.scale !== 'number'
    ) {
      return createInitialDemoState();
    }
    return {
      nodes: normalizeCanvasNodes(parsed.nodes, { resetTransient: true }),
      edges: parsed.edges,
      viewport: parsed.viewport,
    };
  } catch {
    return createInitialDemoState();
  }
}

export function saveCanvasDemoState(state: {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  viewport: CanvasViewport;
}): void {
  try {
    const sanitizedNodes = state.nodes.map(node =>
      node.kind === 'generator' && (node.status === 'queued' || node.status === 'running')
        ? { ...node, status: 'idle' as const, progress: 0 }
        : node,
    );
    const payload: CanvasPersistedState = {
      version: 1,
      nodes: sanitizedNodes,
      edges: state.edges,
      viewport: state.viewport,
    };
    localStorage.setItem(CANVAS_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    /* ignore storage quota errors */
  }
}
