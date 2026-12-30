import type { CanvasDocument, ShortVideoStage } from './canvas-store.js';
import type { AnyCanvasEdge, AnyCanvasNode, ConnectCanvasInput } from './canvas-ops.js';
import { canvasNodeHasOutput, canvasNodeHasProducedMedia, canvasNodeOutputKind } from './canvas-ops.js';
import { getCustomNodeManifest } from './canvas-nodes.js';
import type { WorkflowInput, WorkflowSpec } from './workflow.js';
import { buildWorkflowInputForm, normalizeFormSubmission, validateWorkflowForm } from './workflow-form.js';

export type CanvasGateWarningCode =
  | 'DUPLICATE_ASSET_SELECTED'
  | 'CROSS_MODEL_MIXING'
  | 'PROMPT_REF_MISMATCH'
  | 'INVALID_EDGE_SLOT'
  | 'UNPRODUCED_ASSET_IN_VIDEO_STAGE'
  | 'MISSING_REQUIRED_PARAM'
  | 'IMPLICIT_DEFAULT_PARAM';

export interface CanvasGateWarning {
  code: CanvasGateWarningCode;
  message: string;
  nodeId?: string;
  details?: Record<string, unknown>;
}

const KEY_PARAM_IDS = new Set(['megapixels', 'width', 'height', 'option', 'duration']);

export function extractAssetTag(text: string): string | null {
  if (!text) return null;
  const match = /(?:ASSET|资产)[\s_-]*(\d+)/i.exec(text);
  return match?.[1] ? `ASSET-${match[1]}` : null;
}

export function extractPromptPictureIndices(
  prompt?: string,
  textInputs?: Record<string, unknown>,
): number[] {
  const chunks: string[] = [];
  if (typeof prompt === 'string') chunks.push(prompt);
  if (textInputs && typeof textInputs === 'object') {
    for (const val of Object.values(textInputs)) {
      if (typeof val === 'string') chunks.push(val);
    }
  }
  const indices = new Set<number>();
  const re = /<Picture\s+(\d+)>/gi;
  for (const chunk of chunks) {
    let match: RegExpExecArray | null;
    re.lastIndex = 0;
    while ((match = re.exec(chunk)) !== null) {
      const idx = Number(match[1]);
      if (Number.isInteger(idx) && idx > 0) indices.add(idx);
    }
  }
  return [...indices].sort((a, b) => a - b);
}

export function modelFamilyOf(workflowId?: string): string | null {
  if (typeof workflowId !== 'string') return null;
  const trimmed = workflowId.trim().toLowerCase();
  if (!trimmed) return null;
  const first = trimmed.split(/[-_:/]/, 1)[0];
  return first || trimmed;
}

function visibleMediaInputs(spec: WorkflowSpec): WorkflowInput[] {
  return spec.inputs.filter(input => !input.hidden && (input.kind === 'image' || input.kind === 'video'));
}

function formatSlotList(slots: WorkflowInput[]): string {
  return slots.map(s => `${s.id} (${s.kind}, ${s.type})`).join('、');
}

function buildOutputMaps(nodes: AnyCanvasNode[], edges: AnyCanvasEdge[]) {
  const outputsByGenerator = new Map<string, AnyCanvasNode[]>();
  const sourceGeneratorByOutput = new Map<string, AnyCanvasNode>();
  const nodeMap = new Map(nodes.map(n => [n.id, n]));
  for (const edge of edges) {
    if (edge.kind !== 'output') continue;
    const src = nodeMap.get(edge.sourceId);
    const dst = nodeMap.get(edge.targetId);
    if (!src || !dst || src.kind !== 'generator') continue;
    if (dst.kind !== 'image' && dst.kind !== 'video') continue;
    const list = outputsByGenerator.get(src.id) ?? [];
    list.push(dst);
    outputsByGenerator.set(src.id, list);
    sourceGeneratorByOutput.set(dst.id, src);
  }
  return { outputsByGenerator, sourceGeneratorByOutput, nodeMap };
}

function isMediaRefEdgeForNode(edge: AnyCanvasEdge, nodeId: string, nodeMap: Map<string, AnyCanvasNode>): boolean {
  if (edge.kind !== 'reference' || edge.targetId !== nodeId) return false;
  const src = nodeMap.get(edge.sourceId);
  return Boolean(src && canvasNodeOutputKind(src) && (src.kind !== 'custom' || canvasNodeHasOutput(src)));
}

function findSpecForNode(node: AnyCanvasNode, specs: WorkflowSpec[]): WorkflowSpec | undefined {
  const workflowId = String(node.workflowId || node.model || '').trim();
  if (!workflowId) return undefined;
  return specs.find(spec => spec.id === workflowId);
}

function slotMaxCap(slot: WorkflowInput): number {
  if (slot.type !== 'file_list') return 1;
  return typeof slot.max === 'number' && slot.max > 0 ? slot.max : Infinity;
}

function slotMinReq(slot: WorkflowInput): number {
  return Math.max(slot.required ? 1 : 0, typeof slot.min === 'number' && slot.min > 0 ? slot.min : 0);
}

export function auditCanvasGates(doc: CanvasDocument, specs: WorkflowSpec[] = []): CanvasGateWarning[] {
  const nodes = doc.nodes as AnyCanvasNode[];
  const edges = doc.edges as AnyCanvasEdge[];
  const { outputsByGenerator, sourceGeneratorByOutput, nodeMap } = buildOutputMaps(nodes, edges);
  const warnings: CanvasGateWarning[] = [];

  // 1. 同一 ASSET-x 下多张 image 同时 selected: true
  const selectedByTag = new Map<string, AnyCanvasNode[]>();
  for (const node of nodes) {
    if (node.kind !== 'image' || node.selected !== true) continue;
    const srcGen = sourceGeneratorByOutput.get(node.id);
    const tag = extractAssetTag(String(node.title || '')) ?? (srcGen ? extractAssetTag(String(srcGen.title || '')) : null);
    if (!tag) continue;
    const list = selectedByTag.get(tag) ?? [];
    list.push(node);
    selectedByTag.set(tag, list);
  }
  for (const [tag, list] of selectedByTag.entries()) {
    if (list.length > 1) {
      warnings.push({
        code: 'DUPLICATE_ASSET_SELECTED',
        message: `${tag} 同时有 ${list.length} 张图片标记为 selected: true（${list.map(n => `${n.title || n.id}[${n.id}]`).join('、')}）；同一资产仅应保留唯一采用版本`,
        details: { assetTag: tag, nodeIds: list.map(n => n.id) },
      });
    }
  }

  // 2. 进入 video 阶段后，检查是否仍有未产出的 asset/scene 生成器
  if (doc.workflow?.stage === 'video') {
    for (const node of nodes) {
      if (node.kind !== 'generator') continue;
      if (node.stage !== 'asset' && node.stage !== 'scene') continue;
      const outs = (outputsByGenerator.get(node.id) ?? []).filter(o => o.kind === 'image' && canvasNodeHasProducedMedia(o));
      if (outs.length === 0) {
        warnings.push({
          code: 'UNPRODUCED_ASSET_IN_VIDEO_STAGE',
          nodeId: node.id,
          message: `资产生成器「${node.title || node.id}」尚无真实产出图片（status=${String(node.status ?? 'idle')}）`,
          details: { status: node.status ?? 'idle' },
        });
      }
    }
  }

  // 3. 逐个 generator 节点校验连线槽位、混采、<Picture N> 与关键参数
  for (const node of nodes) {
    if (node.kind !== 'generator') continue;
    const spec = findSpecForNode(node, specs);
    const refEdges = edges.filter(edge => isMediaRefEdgeForNode(edge, node.id, nodeMap));

    // 3a. 跨模型混采检测（引用 >=2 张来自不同模型家族的图片）
    const families = new Map<string, string[]>();
    for (const edge of refEdges) {
      const src = nodeMap.get(edge.sourceId);
      if (!src || (src.kind !== 'image' && src.kind !== 'custom')) continue;
      const wfId = src.generation?.workflowId ?? sourceGeneratorByOutput.get(src.id)?.workflowId;
      const fam = modelFamilyOf(wfId);
      if (!fam) continue;
      const list = families.get(fam) ?? [];
      list.push(src.title || src.id);
      families.set(fam, list);
    }
    if (families.size > 1) {
      const summary = [...families.entries()].map(([fam, items]) => `${fam}(${items.join('、')})`).join(' + ');
      warnings.push({
        code: 'CROSS_MODEL_MIXING',
        nodeId: node.id,
        message: `节点「${node.title || node.id}」混用了多个模型系列的参考图：${summary}；A/B 对照时建议整套采用同一模型版本`,
        details: { families: Object.fromEntries(families.entries()) },
      });
    }

    // 3b. <Picture N> 数量/编号与连线比对
    const pictureIndices = extractPromptPictureIndices(node.prompt, node.textInputs);
    if (pictureIndices.length > 0) {
      const connectedCount = refEdges.length;
      const maxIdx = Math.max(...pictureIndices);
      if (maxIdx > connectedCount || pictureIndices.length !== connectedCount) {
        warnings.push({
          code: 'PROMPT_REF_MISMATCH',
          nodeId: node.id,
          message: `节点「${node.title || node.id}」提示词引用了 <Picture ${pictureIndices.join('>, <Picture ')}>（共 ${pictureIndices.length} 张，最大编号 ${maxIdx}），但实际连接了 ${connectedCount} 张参考素材`,
          details: { pictureIndices, connectedCount },
        });
      }
    }

    // 3c. 连线槽位合法性 & 参数完整性
    if (spec) {
      const mediaInputs = visibleMediaInputs(spec);
      const validIds = new Set(mediaInputs.map(input => input.id));
      for (const edge of refEdges) {
        if (edge.targetInputId && !validIds.has(edge.targetInputId)) {
          warnings.push({
            code: 'INVALID_EDGE_SLOT',
            nodeId: node.id,
            message: `节点「${node.title || node.id}」存在未知参考槽位 "${edge.targetInputId}"；合法槽位：${mediaInputs.length ? formatSlotList(mediaInputs) : '无（纯文生模型）'}`,
            details: { edgeId: edge.id, targetInputId: edge.targetInputId },
          });
        }
      }

      const form = buildWorkflowInputForm(spec);
      const paramValues = node.paramValues && typeof node.paramValues === 'object' ? node.paramValues : {};
      const textInputs = node.textInputs && typeof node.textInputs === 'object' ? node.textInputs : {};
      const mergedValues: Record<string, unknown> = {
        ...paramValues,
        ...textInputs,
        ...(typeof node.prompt === 'string' && node.prompt.trim() ? { prompt: node.prompt } : {}),
      };
      for (const field of form.fields) {
        if (field.section === 'media' || field.section === 'lora') continue;
        const val = mergedValues[field.id];
        const isMissing = val === undefined || val === null || (typeof val === 'string' && field.id === 'prompt' && !val.trim());
        if (field.required && isMissing && field.default === undefined) {
          warnings.push({
            code: 'MISSING_REQUIRED_PARAM',
            nodeId: node.id,
            message: `节点「${node.title || node.id}」缺少必填字段 ${field.id}`,
            details: { fieldId: field.id },
          });
        } else if (KEY_PARAM_IDS.has(field.id) && val === undefined && field.default !== undefined) {
          warnings.push({
            code: 'IMPLICIT_DEFAULT_PARAM',
            nodeId: node.id,
            message: `节点「${node.title || node.id}」未显式设置 ${field.id}，将隐式回落到网关默认值 ${JSON.stringify(field.default)}`,
            details: { fieldId: field.id, defaultValue: field.default },
          });
        }
      }
    }
  }

  return warnings;
}

export function validateCanvasConnectLinks(
  nodes: AnyCanvasNode[],
  existingEdges: AnyCanvasEdge[],
  links: ConnectCanvasInput[],
  specs: WorkflowSpec[] = [],
): { links: ConnectCanvasInput[]; warnings: CanvasGateWarning[] } {
  const { outputsByGenerator, nodeMap } = buildOutputMaps(nodes, existingEdges);
  const normalizedLinks: ConnectCanvasInput[] = [];
  const simulatedEdges = [...existingEdges];
  const affectedTargets = new Set<string>();

  for (const link of links) {
    const source = nodeMap.get(link.sourceId);
    const target = nodeMap.get(link.targetId);
    if (!source) throw new Error(`找不到源节点: ${link.sourceId}`);
    if (!target) throw new Error(`找不到目标节点: ${link.targetId}`);

    if (source.kind === 'generator') {
      const outs = outputsByGenerator.get(source.id) ?? [];
      if (outs.length > 0) {
        const outIds = outs.map(o => `${o.title || o.id}[${o.id}]`).join('、');
        throw new Error(
          `禁止将 generator 节点「${source.title || source.id}」直接作为参考源；请改为连接它已产出的真实媒体节点：${outIds}`,
        );
      }
      throw new Error(
        `禁止将尚未产出的 generator 节点「${source.title || source.id}」（status=${String(source.status ?? 'idle')}）连为参考源；请先运行该节点生成真实素材后再连线`,
      );
    }
    const sourceKind = canvasNodeOutputKind(source);
    if (!sourceKind) {
      throw new Error(`只能将已产出的 image/video/custom 节点连接到 generator 或 custom 节点；「${source.title || source.id}」当前类型为 ${source.kind}`);
    }
    if (source.kind === 'custom' && !canvasNodeHasOutput(source)) {
      throw new Error(`自定义节点「${source.title || source.id}」尚未产出结果，请先运行该节点后再连线`);
    }
    if (target.kind === 'custom') {
      const manifest = getCustomNodeManifest(typeof target.pluginId === 'string' ? target.pluginId : undefined);
      if (!manifest) {
        throw new Error(`自定义节点「${target.title || target.id}」类型未知: ${String(target.pluginId ?? '')}`);
      }
      const rawInputId = typeof link.targetInputId === 'string' ? link.targetInputId.trim() : '';
      const slot = rawInputId
        ? manifest.inputs.find(input => input.id === rawInputId)
        : manifest.inputs.length === 1 ? manifest.inputs[0] : undefined;
      if (!slot) {
        const list = manifest.inputs.map(input => `${input.id} (${input.kind})`).join('、') || '无';
        throw new Error(`自定义节点「${target.title || target.id}」不存在输入槽位 "${rawInputId}"；合法槽位：${list}`);
      }
      if (slot.kind !== sourceKind) {
        throw new Error(`槽位 "${slot.id}" 仅接受 ${slot.kind} 类型素材，但「${source.title || source.id}」为 ${sourceKind}`);
      }
      if (!slot.multiple) {
        for (let i = simulatedEdges.length - 1; i >= 0; i--) {
          const edge = simulatedEdges[i]!;
          if (edge.kind === 'reference' && edge.targetId === target.id && edge.targetInputId === slot.id) {
            simulatedEdges.splice(i, 1);
          }
        }
      }
      simulatedEdges.push({
        id: `sim-${simulatedEdges.length}`,
        sourceId: source.id,
        targetId: target.id,
        targetInputId: slot.id,
        kind: 'reference',
      });
      affectedTargets.add(target.id);
      normalizedLinks.push({ ...link, targetInputId: slot.id, append: Boolean(slot.multiple) });
      continue;
    }
    if (target.kind !== 'generator') {
      throw new Error(`目标节点「${target.title || target.id}」必须是 generator 或 custom 类型（当前为 ${target.kind}）`);
    }

    let nextLink: ConnectCanvasInput = { ...link };
    const spec = findSpecForNode(target, specs);
    if (spec) {
      const mediaInputs = visibleMediaInputs(spec);
      if (mediaInputs.length === 0) {
        throw new Error(
          `目标节点「${target.title || target.id}」使用的模型 ${spec.id} 没有图片/视频参考输入槽位（纯文生模型），禁止连入参考素材`,
        );
      }
      const rawSlotId = typeof link.targetInputId === 'string' ? link.targetInputId.trim() : '';
      let slot: WorkflowInput | undefined;
      if (!rawSlotId) {
        if (mediaInputs.length === 1) {
          slot = mediaInputs[0]!;
        } else {
          throw new Error(
            `目标节点「${target.title || target.id}」有多个参考槽位，必须显式指定 targetInputId；合法槽位：${formatSlotList(mediaInputs)}`,
          );
        }
      } else {
        slot = mediaInputs.find(input => input.id === rawSlotId);
        if (!slot) {
          const listHint = mediaInputs.some(input => input.type === 'file_list')
            ? '；多图 file_list 槽位必须逐字使用原槽位 id 并设 append: true，严禁自造 _1/_2 后缀'
            : '';
          throw new Error(
            `目标节点「${target.title || target.id}」不存在输入槽位 "${rawSlotId}"；合法槽位：${formatSlotList(mediaInputs)}${listHint}`,
          );
        }
      }

      if (sourceKind !== slot.kind) {
        throw new Error(
          `槽位 "${slot.id}" 仅接受 ${slot.kind} 类型素材，但「${source.title || source.id}」为 ${sourceKind}`,
        );
      }

      const append = Boolean(link.append || slot.type === 'file_list');
      const slotEdges = simulatedEdges.filter(
        edge => edge.kind === 'reference' && edge.targetId === target.id && edge.targetInputId === slot!.id,
      );
      const alreadyConnected = slotEdges.some(edge => edge.sourceId === source.id);
      if (alreadyConnected && append) {
        affectedTargets.add(target.id);
        continue;
      }
      const nextCount = append
        ? slotEdges.length + (alreadyConnected ? 0 : 1)
        : 1;
      const cap = slotMaxCap(slot);
      if (nextCount > cap) {
        throw new Error(
          `槽位 "${slot.id}" 最多接受 ${cap} 个素材，当前连线将达到 ${nextCount} 个`,
        );
      }

      nextLink = {
        ...link,
        targetInputId: slot.id,
        append,
      };
      if (!append) {
        for (let i = simulatedEdges.length - 1; i >= 0; i--) {
          const edge = simulatedEdges[i]!;
          if (edge.kind === 'reference' && edge.targetId === target.id && edge.targetInputId === slot.id) {
            simulatedEdges.splice(i, 1);
          }
        }
      }
      simulatedEdges.push({
        id: `sim-${simulatedEdges.length}`,
        sourceId: source.id,
        targetId: target.id,
        targetInputId: slot.id,
        kind: 'reference',
      });
    } else {
      simulatedEdges.push({
        id: `sim-${simulatedEdges.length}`,
        sourceId: source.id,
        targetId: target.id,
        ...(link.targetInputId ? { targetInputId: link.targetInputId } : {}),
        kind: 'reference',
      });
    }

    affectedTargets.add(target.id);
    normalizedLinks.push(nextLink);
  }

  const simulatedDoc: CanvasDocument = {
    id: '__sim__',
    title: '__sim__',
    version: 1,
    nodes,
    edges: simulatedEdges,
    viewport: { x: 0, y: 0, scale: 1 },
    createdAt: 0,
    updatedAt: 0,
  };
  const allWarnings = auditCanvasGates(simulatedDoc, specs);
  const warnings = allWarnings.filter(w =>
    w.code === 'DUPLICATE_ASSET_SELECTED' || (w.nodeId !== undefined && affectedTargets.has(w.nodeId)),
  );
  return { links: normalizedLinks, warnings };
}

export function validateStageTransition(
  doc: CanvasDocument,
  nextStage: ShortVideoStage,
  specs: WorkflowSpec[] = [],
): { warnings: CanvasGateWarning[] } {
  const nodes = doc.nodes as AnyCanvasNode[];
  const edges = doc.edges as AnyCanvasEdge[];
  const { outputsByGenerator } = buildOutputMaps(nodes, edges);

  if (nextStage === 'video') {
    const assetGenerators = nodes.filter(
      node => node.kind === 'generator' && (node.stage === 'asset' || node.stage === 'scene'),
    );
    const unproduced = assetGenerators.filter(node => {
      const outs = (outputsByGenerator.get(node.id) ?? []).filter(o => o.kind === 'image' && canvasNodeHasProducedMedia(o));
      return outs.length === 0;
    });
    if (unproduced.length > 0) {
      const summary = unproduced.map(n => `${n.title || n.id}[${n.id}, status=${String(n.status ?? 'idle')}]`).join('、');
      throw new Error(
        `无法进入 video 阶段：以下资产生成器尚未产出真实图片节点：${summary}。请先完成资产生成并通过视觉复核后再切换阶段。`,
      );
    }
    const assetImages = nodes.filter(node => node.kind === 'image' && canvasNodeHasProducedMedia(node) && (node.stage === 'asset' || node.stage === 'scene' || !node.stage));
    if (assetImages.length === 0) {
      throw new Error('无法进入 video 阶段：当前画布还没有已生成的真实资产图片节点，请先在资产阶段生成并确认资产图。');
    }
  }

  if (nextStage === 'assembly') {
    const videoNodes = nodes.filter(node => node.kind === 'video' && canvasNodeHasProducedMedia(node));
    if (videoNodes.length === 0) {
      const videoGens = nodes.filter(node => node.kind === 'generator' && node.stage === 'video');
      const hint = videoGens.length > 0
        ? `（未产出视频节点：${videoGens.map(n => `${n.title || n.id}[${n.id}]`).join('、')}）`
        : '';
      throw new Error(`无法进入 assembly 阶段：当前画布还没有已生成的真实视频节点${hint}。`);
    }
  }

  const nextDoc: CanvasDocument = {
    ...doc,
    workflow: {
      kind: 'short-video',
      ...doc.workflow,
      stage: nextStage,
    },
  };
  return { warnings: auditCanvasGates(nextDoc, specs) };
}

export function validateRunCanvasNode(
  doc: CanvasDocument,
  nodeId: string,
  specs: WorkflowSpec[] = [],
): { warnings: CanvasGateWarning[] } {
  const nodes = doc.nodes as AnyCanvasNode[];
  const edges = doc.edges as AnyCanvasEdge[];
  const { nodeMap } = buildOutputMaps(nodes, edges);
  const genNode = nodeMap.get(nodeId);
  if (!genNode || genNode.kind !== 'generator') {
    throw new Error(`找不到 generator 节点: ${nodeId}`);
  }

  const refEdges = edges.filter(edge => isMediaRefEdgeForNode(edge, nodeId, nodeMap));
  const pictureIndices = extractPromptPictureIndices(genNode.prompt, genNode.textInputs);
  if (pictureIndices.length > 0) {
    const connectedCount = refEdges.length;
    const maxIdx = Math.max(...pictureIndices);
    if (maxIdx > connectedCount) {
      throw new Error(
        `提示词引用了 <Picture ${maxIdx}>，但节点「${genNode.title || genNode.id}」实际仅连接了 ${connectedCount} 张参考图；请补齐连线或修正提示词编号。`,
      );
    }
    if (pictureIndices.length !== connectedCount) {
      throw new Error(
        `提示词引用了 ${pictureIndices.length} 张参考图（<Picture ${pictureIndices.join('>, <Picture ')}>），与节点「${genNode.title || genNode.id}」实际连接的 ${connectedCount} 张参考图数量不一致，请核对一一对应关系。`,
      );
    }
  }

  const spec = findSpecForNode(genNode, specs);
  if (spec) {
    const mediaInputs = visibleMediaInputs(spec);
    const validIds = new Set(mediaInputs.map(input => input.id));
    const files: Record<string, string | string[]> = {};
    const slotCounts = new Map<string, number>();

    for (const edge of refEdges) {
      const src = nodeMap.get(edge.sourceId)!;
      const slotId = edge.targetInputId?.trim() || (mediaInputs.length === 1 ? mediaInputs[0]!.id : '');
      if (!slotId || !validIds.has(slotId)) {
        throw new Error(
          `节点「${genNode.title || genNode.id}」存在非法参考连线槽位 "${edge.targetInputId ?? ''}"；合法槽位：${mediaInputs.length ? formatSlotList(mediaInputs) : '无（纯文生模型）'}`,
        );
      }
      const slot = mediaInputs.find(input => input.id === slotId)!;
      const count = (slotCounts.get(slot.id) ?? 0) + 1;
      slotCounts.set(slot.id, count);
      const token = src.title || src.id;
      if (slot.type === 'file_list') {
        const list = Array.isArray(files[slot.id]) ? (files[slot.id] as string[]) : [];
        list.push(token);
        files[slot.id] = list;
      } else {
        files[slot.id] = token;
      }
    }

    for (const slot of mediaInputs) {
      const count = slotCounts.get(slot.id) ?? 0;
      const min = slotMinReq(slot);
      const max = slotMaxCap(slot);
      if (count < min) {
        throw new Error(
          `节点「${genNode.title || genNode.id}」的必填参考槽位 "${slot.id}" 至少需要 ${min} 个 ${slot.kind} 素材，当前仅连接 ${count} 个。`,
        );
      }
      if (count > max) {
        throw new Error(
          `节点「${genNode.title || genNode.id}」的参考槽位 "${slot.id}" 最多允许 ${max} 个素材，当前连接了 ${count} 个。`,
        );
      }
    }

    const normalized = normalizeFormSubmission(spec, {
      prompt: typeof genNode.prompt === 'string' ? genNode.prompt : undefined,
      inputs: genNode.textInputs && typeof genNode.textInputs === 'object' ? genNode.textInputs : undefined,
      params: genNode.paramValues && typeof genNode.paramValues === 'object' ? genNode.paramValues : undefined,
      files,
    });
    const validation = validateWorkflowForm(spec, normalized);
    if (!validation.ok) {
      const summary = validation.errors.map(err => `${err.fieldId}: ${err.message}`).join('；');
      throw new Error(`节点「${genNode.title || genNode.id}」参数校验未通过：${summary}`);
    }
  }

  const allWarnings = auditCanvasGates(doc, specs);
  const warnings = allWarnings.filter(w => w.nodeId === nodeId || w.code === 'DUPLICATE_ASSET_SELECTED');
  return { warnings };
}
