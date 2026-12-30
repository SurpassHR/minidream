import type { CanvasCustomNodePlugin } from '../../api';
import type { CanvasNode, CustomCanvasNode } from './canvasTypes';

export type LocalizedText = string | Record<string, string> | undefined;

export function localizeText(value: LocalizedText, language: string, fallback = ''): string {
  if (typeof value === 'string') return value;
  if (!value) return fallback;
  const key = language.toLowerCase().startsWith('zh') ? 'zh' : 'en';
  return value[key] || value[Object.keys(value)[0] ?? ''] || fallback;
}

export function customPluginMap(plugins: CanvasCustomNodePlugin[]): Map<string, CanvasCustomNodePlugin> {
  return new Map(plugins.map(plugin => [plugin.id, plugin]));
}

export function pluginFieldDefault(plugin: CanvasCustomNodePlugin | undefined, fieldId: string): unknown {
  return plugin?.fields.find(field => field.id === fieldId)?.default;
}

export function defaultCustomParams(plugin: CanvasCustomNodePlugin, overrides?: Record<string, unknown>): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  for (const field of plugin.fields) {
    if (field.default !== undefined) params[field.id] = field.default;
  }
  return sanitizeCustomParams(plugin, overrides, params);
}

export function sanitizeCustomParams(
  plugin: CanvasCustomNodePlugin,
  raw: Record<string, unknown> | undefined,
  base?: Record<string, unknown>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...(base ?? {}) };
  for (const field of plugin.fields) {
    if (!raw || !(field.id in raw)) continue;
    const value = raw[field.id];
    if (field.type === 'number') {
      const num = typeof value === 'number' ? value : Number(value);
      if (!Number.isFinite(num)) continue;
      let normalized = field.integer ? Math.trunc(num) : num;
      if (typeof field.min === 'number') normalized = Math.max(field.min, normalized);
      if (typeof field.max === 'number') normalized = Math.min(field.max, normalized);
      next[field.id] = normalized;
    } else if (field.type === 'boolean') {
      next[field.id] = value === true || value === 'true' || value === 1;
    } else if (field.type === 'select') {
      const str = String(value ?? '');
      const allowed = (field.options ?? []).map(option => typeof option === 'string' ? option : option.value);
      if (allowed.length === 0 || allowed.includes(str)) next[field.id] = str;
    } else {
      next[field.id] = value === undefined || value === null ? '' : String(value);
    }
  }
  return next;
}

export function nodeMediaKind(
  node: CanvasNode | undefined,
  plugins: Map<string, CanvasCustomNodePlugin>,
): 'image' | 'video' | undefined {
  if (!node) return undefined;
  if (node.kind === 'image') return 'image';
  if (node.kind === 'video') return 'video';
  if (node.kind === 'custom') {
    return plugins.get(node.pluginId)?.output.kind;
  }
  return undefined;
}

export function nodeHasMediaOutput(
  node: CanvasNode | undefined,
  plugins: Map<string, CanvasCustomNodePlugin>,
): boolean {
  if (!node) return false;
  if (node.kind === 'image' || node.kind === 'video') return true;
  if (node.kind === 'custom') {
    return Boolean(plugins.get(node.pluginId)) && typeof node.result?.url === 'string' && Boolean(node.result.url);
  }
  return false;
}

export function customNodeResultUrl(node: CustomCanvasNode): string {
  return typeof node.result?.url === 'string' ? node.result.url : '';
}
