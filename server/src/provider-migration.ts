import fs from 'node:fs';
import path from 'node:path';
import { DATA_ROOT, SKILLS_ROOT } from './paths.js';
import { DEFAULT_PROVIDER_ID, PROVIDERS_FILE, ensureDefaultProvider } from './providers.js';

/** 全局 skill，不归属任何提供商，迁移时必须保留在原位。 */
export const GLOBAL_SKILL_IDS = new Set([
  'director-copilot',
  'provider-model-onboarding',
  'short-video-script',
  'moody-h3-prompt-writing',
]);

function moveFile(source: string, target: string): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  try {
    fs.renameSync(source, target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
    fs.copyFileSync(source, target);
    fs.rmSync(source, { force: true });
  }
}

function moveDir(source: string, target: string): void {
  if (fs.existsSync(target)) return;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  try {
    fs.renameSync(source, target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
    fs.cpSync(source, target, { recursive: true });
    fs.rmSync(source, { recursive: true, force: true });
  }
}

function removeIfEmpty(dir: string): void {
  if (!fs.existsSync(dir)) return;
  if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
}

export interface MigrationReport {
  providersCreated: boolean;
  manifestsMoved: number;
  workflowsMoved: number;
  skillsMoved: number;
}

/**
 * 把旧版“全局插件目录”一次性迁移到默认提供商目录。幂等：
 * 只有源存在且目标不存在时才移动，失败中途保留源文件供下次启动继续迁移。
 */
export function migratePluginLayout(options: {
  dataRoot?: string;
  skillsRoot?: string;
  providersFile?: string;
  defaultBaseUrl: string;
} ): MigrationReport {
  const dataRoot = options.dataRoot ?? DATA_ROOT;
  const skillsRoot = options.skillsRoot ?? SKILLS_ROOT;
  const providersFile = options.providersFile ?? PROVIDERS_FILE;
  const report: MigrationReport = { providersCreated: false, manifestsMoved: 0, workflowsMoved: 0, skillsMoved: 0 };

  if (!fs.existsSync(providersFile)) {
    ensureDefaultProvider(options.defaultBaseUrl, providersFile);
    report.providersCreated = true;
  }

  const legacyRoot = path.join(dataRoot, 'workflow-plugins');
  const providerRootDir = path.join(dataRoot, 'providers', DEFAULT_PROVIDER_ID);
  const modelsDir = path.join(providerRootDir, 'models');
  const workflowsDir = path.join(providerRootDir, 'workflows');
  if (fs.existsSync(legacyRoot)) {
    for (const entry of fs.readdirSync(legacyRoot, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.json')) {
        const target = path.join(modelsDir, entry.name);
        if (!fs.existsSync(target)) {
          moveFile(path.join(legacyRoot, entry.name), target);
          report.manifestsMoved++;
        }
      }
    }
    const legacyWorkflows = path.join(legacyRoot, 'workflows');
    if (fs.existsSync(legacyWorkflows)) {
      for (const name of fs.readdirSync(legacyWorkflows)) {
        const source = path.join(legacyWorkflows, name);
        const target = path.join(workflowsDir, name);
        if (fs.statSync(source).isFile() && !fs.existsSync(target)) {
          moveFile(source, target);
          report.workflowsMoved++;
        }
      }
      removeIfEmpty(legacyWorkflows);
    }
    removeIfEmpty(legacyRoot);
  }

  // 旧版技能目录位于 skillsRoot 顶层，排除全局 skill 与新的 providers 目录
  const defaultSkillsDir = path.join(skillsRoot, 'providers', DEFAULT_PROVIDER_ID);
  const legacyExists = fs.existsSync(skillsRoot);
  if (legacyExists) {
    for (const entry of fs.readdirSync(skillsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (entry.name === 'providers' || GLOBAL_SKILL_IDS.has(entry.name)) continue;
      const source = path.join(skillsRoot, entry.name);
      if (fs.existsSync(path.join(source, '.global-skill'))) continue;
      const target = path.join(defaultSkillsDir, entry.name);
      if (fs.existsSync(target)) continue;
      moveDir(source, target);
      report.skillsMoved++;
    }
  }
  return report;
}
