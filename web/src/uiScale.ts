export const UI_SCALE_STORAGE_KEY = 'minidream.uiScale';
export const DEFAULT_UI_SCALE = 100;
export const MIN_UI_SCALE = 50;
export const MAX_UI_SCALE = 200;

let activeUiScale = 1;

function readCssUiScale(): number {
  try {
    const raw = document.documentElement.style.getPropertyValue('--ui-scale');
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? value : 1;
  } catch {
    return 1;
  }
}

activeUiScale = readCssUiScale();

export function clampUiScale(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_UI_SCALE;
  return Math.min(MAX_UI_SCALE, Math.max(MIN_UI_SCALE, Math.round(value)));
}

export function readStoredUiScale(): number {
  try {
    const raw = localStorage.getItem(UI_SCALE_STORAGE_KEY);
    if (raw === null) return DEFAULT_UI_SCALE;
    const value = Number(raw);
    return clampUiScale(value);
  } catch {
    return DEFAULT_UI_SCALE;
  }
}

export function applyUiScale(scalePercent: number): number {
  const scale = clampUiScale(scalePercent);
  activeUiScale = scale / 100;
  try {
    document.documentElement.style.setProperty('--ui-scale', String(activeUiScale));
  } catch {
    /* ignore */
  }
  try {
    localStorage.setItem(UI_SCALE_STORAGE_KEY, String(scale));
  } catch {
    /* ignore */
  }
  return scale;
}

export function getUiScaleFactor(): number {
  return activeUiScale;
}
