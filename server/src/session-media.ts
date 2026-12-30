export interface SessionMediaAsset {
  kind: 'image' | 'video';
  name: string;
  url: string;
  filename?: string;
}

function nextSessionAssetName(kind: 'image' | 'video', assets: SessionMediaAsset[]): string {
  const prefix = kind;
  const indexes = assets
    .filter(asset => asset.kind === kind)
    .map(asset => new RegExp(`^${prefix}(\\d+)$`, 'i').exec(asset.name)?.[1])
    .filter((value): value is string => Boolean(value))
    .map(Number)
    .filter(Number.isInteger);
  return `${prefix}${Math.max(0, ...indexes) + 1}`;
}

function resolveKind(kind: unknown, filename?: string, url?: string): 'image' | 'video' | null {
  if (kind === 'image' || kind === 'video') return kind;
  const text = `${filename ?? ''} ${url ?? ''}`.toLowerCase();
  if (/\.(mp4|webm|mov|m4v|ogv)(?:[?#]|$)/.test(text) || /\/video\//.test(text)) return 'video';
  if (/\.(png|jpe?g|webp|gif|bmp|avif)(?:[?#]|$)/.test(text) || /\/image\//.test(text)) return 'image';
  return null;
}

/** 与前端 extractSessionAssets 保持相同的 imageN/videoN 命名顺序。 */
export function extractSessionMediaAssets(messages: unknown[]): SessionMediaAsset[] {
  const assets: SessionMediaAsset[] = [];
  const seen = new Set<string>();
  const addAsset = (raw: { kind?: unknown; url?: string; name?: unknown; filename?: string }) => {
    if (!raw.url) return;
    if (seen.has(raw.url)) return;
    const kind = resolveKind(raw.kind, raw.filename, raw.url);
    if (!kind) return;
    seen.add(raw.url);
    const explicitName = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : '';
    const name = explicitName || nextSessionAssetName(kind, assets);
    assets.push({
      kind,
      name,
      url: raw.url,
      ...(raw.filename ? { filename: raw.filename } : {}),
    });
  };

  for (const rawMessage of messages) {
    if (!rawMessage || typeof rawMessage !== 'object') continue;
    const message = rawMessage as {
      assets?: unknown[];
      tasks?: unknown[];
      stages?: unknown[];
    };
    if (Array.isArray(message.assets)) {
      for (const item of message.assets) {
        if (!item || typeof item !== 'object') continue;
        const asset = item as { kind?: unknown; url?: unknown; name?: unknown; filename?: unknown };
        if (typeof asset.url !== 'string') continue;
        addAsset({
          kind: asset.kind,
          url: asset.url,
          name: asset.name,
          filename: typeof asset.filename === 'string' ? asset.filename : undefined,
        });
      }
    }
    const outputs: unknown[] = [];
    if (Array.isArray(message.tasks)) {
      for (const task of message.tasks) {
        if (!task || typeof task !== 'object') continue;
        const list = (task as { outputs?: unknown[] }).outputs;
        if (Array.isArray(list)) outputs.push(...list);
      }
    }
    if (Array.isArray(message.stages)) {
      for (const stage of message.stages) {
        if (!stage || typeof stage !== 'object') continue;
        const list = (stage as { outputs?: unknown[] }).outputs;
        if (Array.isArray(list)) outputs.push(...list);
      }
    }
    for (const item of outputs) {
      if (!item || typeof item !== 'object') continue;
      const output = item as { kind?: unknown; url?: unknown; filename?: unknown };
      if (typeof output.url !== 'string') continue;
      const filename = typeof output.filename === 'string' ? output.filename : undefined;
      const kind = resolveKind(output.kind, filename, output.url);
      if (!kind) continue;
      addAsset({
        kind,
        url: output.url,
        name: nextSessionAssetName(kind, assets),
        filename,
      });
    }
  }
  return assets;
}

export function findSessionMediaAsset(messages: unknown[], reference: string): SessionMediaAsset | undefined {
  const raw = reference.trim().replace(/^@/, '');
  if (!raw) return undefined;
  const lower = raw.toLowerCase();
  const assets = extractSessionMediaAssets(messages);
  return assets.find(asset =>
    asset.name.toLowerCase() === lower
    || (asset.filename && asset.filename.toLowerCase() === lower)
    || asset.url === reference
  );
}
