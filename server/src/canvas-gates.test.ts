import { describe, expect, it } from 'vitest';
import type { CanvasDocument } from './canvas-store.js';
import type { AnyCanvasEdge, AnyCanvasNode } from './canvas-ops.js';
import type { WorkflowSpec } from './workflow.js';
import {
  auditCanvasGates,
  validateCanvasConnectLinks,
  validateRunCanvasNode,
  validateStageTransition,
} from './canvas-gates.js';

const SPECS: WorkflowSpec[] = [
  {
    id: 'krea2-t2i',
    name: 'KREA2 T2I',
    kind: 'image',
    inputs: [{ id: 'prompt', label: 'Prompt', kind: 'text', type: 'string', required: true, primary: true }],
    params: [
      { id: 'width', field: 'width', label: 'Width', type: 'number', default: 1024, required: true },
      { id: 'height', field: 'height', label: 'Height', type: 'number', default: 1024, required: true },
      { id: 'seed', field: 'seed', label: 'Seed', type: 'number', default: 42, required: true },
    ],
    outputs: [{ id: 'out', label: 'Image', kind: 'image' }],
  } as unknown as WorkflowSpec,
  {
    id: 'moss-t2i',
    name: 'Moss T2I',
    kind: 'image',
    inputs: [
      { id: 'prompt', label: 'Prompt', kind: 'text', type: 'string', required: true, primary: true },
      { id: 'negative', label: 'Negative', kind: 'text', type: 'string', required: true },
    ],
    params: [
      { id: 'width', field: 'width', label: 'Width', type: 'number', default: 1024, required: true },
      { id: 'height', field: 'height', label: 'Height', type: 'number', default: 1024, required: true },
      { id: 'seed', field: 'seed', label: 'Seed', type: 'number', default: 42, required: true },
    ],
    outputs: [{ id: 'out', label: 'Image', kind: 'image' }],
  } as unknown as WorkflowSpec,
  {
    id: 'mmh3-ref2v',
    name: 'Minimax-H3 Ref2V',
    kind: 'video',
    inputs: [
      { id: 'prompt', label: 'Prompt', kind: 'text', type: 'string', required: true, primary: true },
      { id: 'images', label: 'Reference Images', kind: 'image', type: 'file_list', required: true, min: 1, max: 3 },
    ],
    params: [
      { id: 'megapixels', field: 'megapixels', label: 'Megapixels', type: 'number', default: 0.6, required: true },
      { id: 'option', field: 'option', label: 'Aspect', type: 'select', options: ['16:9', '9:16'], default: '9:16', required: true },
    ],
    outputs: [{ id: 'out', label: 'Video', kind: 'video' }],
  } as unknown as WorkflowSpec,
];

function makeDoc(nodes: AnyCanvasNode[], edges: AnyCanvasEdge[], stage: 'script' | 'asset' | 'video' | 'assembly' = 'asset'): CanvasDocument {
  return {
    id: 'c-gates',
    title: 'Gates Test',
    version: 1,
    nodes,
    edges,
    viewport: { x: 0, y: 0, scale: 1 },
    workflow: { kind: 'short-video', stage },
    createdAt: 1,
    updatedAt: 2,
  };
}

describe('canvas-gates', () => {
  it('validateCanvasConnectLinks strictly rejects fabricated slot ids, T2I targets, and generator sources', () => {
    const nodes: AnyCanvasNode[] = [
      { id: 'gen-asset', kind: 'generator', title: 'ASSET-1 空镜', stage: 'asset', workflowId: 'krea2-t2i', status: 'done', x: 0, y: 0, width: 320, height: 320, zIndex: 1 },
      { id: 'gen-idle', kind: 'generator', title: 'ASSET-5 道具', stage: 'asset', workflowId: 'krea2-t2i', status: 'idle', x: 0, y: 400, width: 320, height: 320, zIndex: 2 },
      { id: 'img-1', kind: 'image', title: 'ASSET-1 KREA2', stage: 'asset', selected: true, url: '/api/drafts/d1/file', generation: { workflowId: 'krea2-t2i' }, x: 400, y: 0, width: 240, height: 180, zIndex: 3 },
      { id: 'img-2', kind: 'image', title: 'ASSET-2 Moss', stage: 'asset', selected: true, url: '/api/drafts/d2/file', generation: { workflowId: 'moss-t2i' }, x: 400, y: 200, width: 240, height: 180, zIndex: 4 },
      { id: 'vid-1', kind: 'video', title: 'Shot 1 Clip', stage: 'video', url: '/api/drafts/v1/file', x: 900, y: 0, width: 240, height: 180, zIndex: 5 },
      { id: 'gen-vid', kind: 'generator', title: 'Shot 1', stage: 'video', workflowId: 'mmh3-ref2v', prompt: '<Picture 1> and <Picture 2>', x: 800, y: 0, width: 320, height: 320, zIndex: 6 },
    ];
    const edges: AnyCanvasEdge[] = [
      { id: 'out-1', kind: 'output', sourceId: 'gen-asset', targetId: 'img-1' },
    ];

    expect(() =>
      validateCanvasConnectLinks(nodes, edges, [{ sourceId: 'img-1', targetId: 'gen-vid', targetInputId: 'images_1' }], SPECS),
    ).toThrow(/不存在输入槽位 "images_1".*images/);

    expect(() =>
      validateCanvasConnectLinks(nodes, edges, [{ sourceId: 'img-1', targetId: 'gen-idle', targetInputId: 'image' }], SPECS),
    ).toThrow(/没有图片\/视频参考输入槽位/);

    expect(() =>
      validateCanvasConnectLinks(nodes, edges, [{ sourceId: 'gen-asset', targetId: 'gen-vid', targetInputId: 'images' }], SPECS),
    ).toThrow(/img-1/);

    expect(() =>
      validateCanvasConnectLinks(nodes, edges, [{ sourceId: 'gen-idle', targetId: 'gen-vid', targetInputId: 'images' }], SPECS),
    ).toThrow(/尚未产出的 generator/);

    expect(() =>
      validateCanvasConnectLinks(nodes, edges, [{ sourceId: 'vid-1', targetId: 'gen-vid', targetInputId: 'images' }], SPECS),
    ).toThrow(/仅接受 image 类型素材/);

    const frame: AnyCanvasNode = {
      id: 'custom-1', kind: 'custom', pluginId: 'video-frame', title: '末帧抽帧', params: { frame: -1 }, x: 1200, y: 0, width: 300, height: 220, zIndex: 7,
    };
    const frameNodes = [...nodes, frame];
    const toFrame = validateCanvasConnectLinks(frameNodes, edges, [
      { sourceId: 'vid-1', targetId: 'custom-1' },
    ], SPECS);
    expect(toFrame.links[0]).toMatchObject({ targetInputId: 'video', append: false });
    expect(() =>
      validateCanvasConnectLinks(frameNodes, edges, [{ sourceId: 'img-1', targetId: 'custom-1' }], SPECS),
    ).toThrow(/仅接受 video 类型素材/);

    const producedFrame = { ...frame, result: { url: '/api/drafts/frame-1/file' } };
    const frameToGen = validateCanvasConnectLinks(
      [...nodes, producedFrame],
      edges,
      [{ sourceId: 'custom-1', targetId: 'gen-vid', targetInputId: 'images' }],
      SPECS,
    );
    expect(frameToGen.links[0]).toMatchObject({ targetInputId: 'images', append: true });

    const ok = validateCanvasConnectLinks(nodes, edges, [
      { sourceId: 'img-1', targetId: 'gen-vid', targetInputId: 'images' },
      { sourceId: 'img-2', targetId: 'gen-vid', targetInputId: 'images' },
    ], SPECS);
    expect(ok.links).toHaveLength(2);
    expect(ok.links.every(link => link.targetInputId === 'images' && link.append === true)).toBe(true);
    expect(ok.warnings.some(w => w.code === 'CROSS_MODEL_MIXING')).toBe(true);
  });

  it('validateStageTransition blocks entering video with idle asset generators and warns on duplicate selected', () => {
    const nodes: AnyCanvasNode[] = [
      { id: 'gen-a1', kind: 'generator', title: 'ASSET-1 KREA2', stage: 'asset', workflowId: 'krea2-t2i', status: 'done', x: 0, y: 0, width: 320, height: 320, zIndex: 1 },
      { id: 'gen-a5', kind: 'generator', title: 'ASSET-5 道具', stage: 'asset', workflowId: 'krea2-t2i', status: 'idle', x: 0, y: 400, width: 320, height: 320, zIndex: 2 },
      { id: 'img-a1-k', kind: 'image', title: 'ASSET-1 KREA2 版', stage: 'asset', selected: true, url: '/api/drafts/k1/file', generation: { workflowId: 'krea2-t2i' }, x: 400, y: 0, width: 240, height: 180, zIndex: 3 },
      { id: 'img-a1-m', kind: 'image', title: 'ASSET-1 Moss 版', stage: 'asset', selected: true, url: '/api/drafts/m1/file', generation: { workflowId: 'moss-t2i' }, x: 400, y: 220, width: 240, height: 180, zIndex: 4 },
    ];
    const edges: AnyCanvasEdge[] = [
      { id: 'e-out-1', kind: 'output', sourceId: 'gen-a1', targetId: 'img-a1-k' },
    ];
    expect(() => validateStageTransition(makeDoc(nodes, edges, 'asset'), 'video', SPECS)).toThrow(/ASSET-5/);

    const imgA5: AnyCanvasNode = { id: 'img-a5', kind: 'image', title: 'ASSET-5 道具图', stage: 'asset', selected: true, url: '/api/drafts/a5/file', generation: { workflowId: 'krea2-t2i' }, x: 400, y: 420, width: 240, height: 180, zIndex: 5 };
    const passed = validateStageTransition(
      makeDoc([...nodes, imgA5], [...edges, { id: 'e-out-5', kind: 'output', sourceId: 'gen-a5', targetId: 'img-a5' }], 'asset'),
      'video',
      SPECS,
    );
    expect(passed.warnings.some(w => w.code === 'DUPLICATE_ASSET_SELECTED')).toBe(true);
  });

  it('validateRunCanvasNode enforces <Picture N> alignment and required workflow form fields', () => {
    const nodes: AnyCanvasNode[] = [
      { id: 'img-1', kind: 'image', title: 'ASSET-1 场景', stage: 'asset', selected: true, url: '/api/drafts/d1/file', generation: { workflowId: 'krea2-t2i' }, x: 0, y: 0, width: 240, height: 180, zIndex: 1 },
      { id: 'img-2', kind: 'image', title: 'ASSET-2 主角', stage: 'asset', selected: true, url: '/api/drafts/d2/file', generation: { workflowId: 'krea2-t2i' }, x: 0, y: 200, width: 240, height: 180, zIndex: 2 },
      {
        id: 'gen-vid',
        kind: 'generator',
        title: 'Shot 1',
        stage: 'video',
        workflowId: 'mmh3-ref2v',
        prompt: 'subject_definitions: <Picture 1>, <Picture 2>, <Picture 3>',
        paramValues: { megapixels: 1.0, option: '9:16' },
        x: 400,
        y: 0,
        width: 320,
        height: 320,
        zIndex: 3,
      },
    ];
    const edges: AnyCanvasEdge[] = [
      { id: 'e1', kind: 'reference', sourceId: 'img-1', targetId: 'gen-vid', targetInputId: 'images' },
      { id: 'e2', kind: 'reference', sourceId: 'img-2', targetId: 'gen-vid', targetInputId: 'images' },
    ];

    expect(() => validateRunCanvasNode(makeDoc(nodes, edges, 'video'), 'gen-vid', SPECS)).toThrow(/<Picture 3>/);

    // Fix prompt to match 2 connected images, omit megapixels to check implicit default warning
    const fixedNodes = nodes.map(n => n.id === 'gen-vid'
      ? { ...n, prompt: 'subject_definitions: <Picture 1> and <Picture 2>', paramValues: { option: '9:16' } }
      : n);
    const audited = auditCanvasGates(makeDoc(fixedNodes, edges, 'video'), SPECS);
    expect(audited.some(w => w.code === 'IMPLICIT_DEFAULT_PARAM' && w.details?.fieldId === 'megapixels')).toBe(true);

    // Explicit required params pass validation
    const explicitNodes = nodes.map(n => n.id === 'gen-vid'
      ? { ...n, prompt: 'subject_definitions: <Picture 1> and <Picture 2>', paramValues: { megapixels: 1.0, option: '9:16' } }
      : n);
    const ok = validateRunCanvasNode(makeDoc(explicitNodes, edges, 'video'), 'gen-vid', SPECS);
    expect(ok.warnings).toHaveLength(0);
  });
});
