import fs from 'node:fs';
import path from 'node:path';
import { SKILLS_ROOT } from './paths.js';

/** 内置项目级 Skill（不可删除，但允许查看与编辑） */
export const BUILTIN_GLOBAL_SKILLS = new Set(['director-copilot', 'provider-model-onboarding']);
/** 标记用户通过界面创建的全局 Skill，避免被旧版迁移脚本误移到 providers/default */
export const GLOBAL_SKILL_MARKER = '.global-skill';

const VALID_SKILL_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const VALID_REF_FILE_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}\.md$/;

export interface GlobalSkillSummary {
  id: string;
  name: string;
  description: string;
  builtin: boolean;
  references: string[];
  updatedAt: number;
}

export interface GlobalSkillReferenceFile {
  name: string;
  content: string;
}

export interface GlobalSkillDetail extends GlobalSkillSummary {
  content: string;
  referenceFiles: GlobalSkillReferenceFile[];
}

export function assertValidSkillId(id: string): string {
  const trimmed = id.trim();
  if (trimmed === 'providers' || !VALID_SKILL_ID_RE.test(trimmed)) {
    throw new Error(`无效的 Skill ID: ${id}（仅支持小写字母、数字、-、_，且以字母或数字开头）`);
  }
  return trimmed;
}

export function assertValidRefFile(refFile: string): string {
  const trimmed = refFile.trim();
  if (!VALID_REF_FILE_RE.test(trimmed)) {
    throw new Error(`无效的参考文件名: ${refFile}`);
  }
  return trimmed;
}

function unquoteYaml(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export function parseSkillFrontmatter(markdown: string): { name: string; description: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(markdown);
  if (!match?.[1]) return { name: '', description: '' };
  let name = '';
  let description = '';
  for (const line of match[1].split(/\r?\n/)) {
    const nm = /^name:\s*(.+)$/.exec(line);
    if (nm?.[1]) name = unquoteYaml(nm[1]);
    const dm = /^description:\s*(.+)$/.exec(line);
    if (dm?.[1]) description = unquoteYaml(dm[1]);
  }
  return { name, description };
}

function listRefNames(skillDir: string): string[] {
  const refsDir = path.join(skillDir, 'references');
  if (!fs.existsSync(refsDir)) return [];
  try {
    return fs.readdirSync(refsDir)
      .filter(entry => VALID_REF_FILE_RE.test(entry) && fs.statSync(path.join(refsDir, entry)).isFile())
      .sort();
  } catch {
    return [];
  }
}

function writeFileAtomic(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, filePath);
}

export function listGlobalSkills(root: string = SKILLS_ROOT): GlobalSkillSummary[] {
  if (!fs.existsSync(root)) return [];
  const skills: GlobalSkillSummary[] = [];

  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'providers') continue;
    const skillDir = path.join(root, entry.name);
    const skillMd = path.join(skillDir, 'SKILL.md');
    if (!fs.existsSync(skillMd)) continue;
    try {
      const content = fs.readFileSync(skillMd, 'utf8');
      const meta = parseSkillFrontmatter(content);
      const stat = fs.statSync(skillMd);
      skills.push({
        id: entry.name,
        name: meta.name || entry.name,
        description: meta.description,
        builtin: BUILTIN_GLOBAL_SKILLS.has(entry.name),
        references: listRefNames(skillDir),
        updatedAt: Math.round(stat.mtimeMs),
      });
    } catch {
      /* ignore unreadable entries */
    }
  }

  return skills.sort((a, b) => {
    if (a.builtin !== b.builtin) return a.builtin ? -1 : 1;
    return a.id.localeCompare(b.id);
  });
}

export function getGlobalSkill(id: string, root: string = SKILLS_ROOT): GlobalSkillDetail | null {
  const safeId = assertValidSkillId(id);
  const skillDir = path.join(root, safeId);
  const skillMd = path.join(skillDir, 'SKILL.md');
  if (!fs.existsSync(skillMd)) return null;

  const content = fs.readFileSync(skillMd, 'utf8');
  const meta = parseSkillFrontmatter(content);
  const stat = fs.statSync(skillMd);
  const references = listRefNames(skillDir);
  const referenceFiles = references.map(name => ({
    name,
    content: fs.readFileSync(path.join(skillDir, 'references', name), 'utf8'),
  }));

  return {
    id: safeId,
    name: meta.name || safeId,
    description: meta.description,
    builtin: BUILTIN_GLOBAL_SKILLS.has(safeId),
    references,
    updatedAt: Math.round(stat.mtimeMs),
    content,
    referenceFiles,
  };
}

export function createGlobalSkill(
  input: {
    id: string;
    name?: string;
    description?: string;
    content?: string;
  },
  root: string = SKILLS_ROOT,
): GlobalSkillDetail {
  const safeId = assertValidSkillId(input.id);
  const skillDir = path.join(root, safeId);
  const skillMd = path.join(skillDir, 'SKILL.md');
  if (fs.existsSync(skillMd)) {
    throw new Error(`Skill「${safeId}」已存在`);
  }

  const displayName = input.name?.trim() || safeId;
  const description = input.description?.trim() || '自定义项目 Skill';
  const body = input.content?.trim() || [
    '---',
    `name: ${displayName}`,
    `description: ${description}`,
    '---',
    '',
    `# ${displayName}`,
    '',
    '在此编写该 Skill 的使用规则、输入输出格式与注意事项。',
    '',
  ].join('\n');

  writeFileAtomic(skillMd, body);
  writeFileAtomic(path.join(skillDir, GLOBAL_SKILL_MARKER), '1\n');
  return getGlobalSkill(safeId, root)!;
}

export function saveGlobalSkillFile(
  id: string,
  content: string,
  refFile?: string,
  root: string = SKILLS_ROOT,
): GlobalSkillDetail {
  const safeId = assertValidSkillId(id);
  const skillDir = path.join(root, safeId);
  if (!fs.existsSync(path.join(skillDir, 'SKILL.md'))) {
    throw new Error(`Skill 不存在: ${safeId}`);
  }

  if (refFile && refFile.trim()) {
    const safeRef = assertValidRefFile(refFile);
    writeFileAtomic(path.join(skillDir, 'references', safeRef), content);
  } else {
    writeFileAtomic(path.join(skillDir, 'SKILL.md'), content);
  }
  return getGlobalSkill(safeId, root)!;
}

export function deleteGlobalSkill(id: string, root: string = SKILLS_ROOT): boolean {
  const safeId = assertValidSkillId(id);
  if (BUILTIN_GLOBAL_SKILLS.has(safeId)) {
    throw new Error(`内置 Skill「${safeId}」不允许删除`);
  }
  const skillDir = path.join(root, safeId);
  if (!fs.existsSync(skillDir)) return false;
  fs.rmSync(skillDir, { recursive: true, force: true });
  return true;
}

/** 返回供导演 Agent 加载的全部全局 SKILL.md 路径（排除 providers 与旧版 plugin-creator） */
export function listDirectorSkillPaths(root: string = SKILLS_ROOT): string[] {
  if (!fs.existsSync(root)) return [];
  const result: string[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'providers' || entry.name === 'plugin-creator') continue;
    const skillMd = path.join(root, entry.name, 'SKILL.md');
    if (fs.existsSync(skillMd)) {
      result.push(skillMd);
    }
  }
  return result.sort((a, b) => {
    const aIsCopilot = a.includes(`${path.sep}director-copilot${path.sep}`);
    const bIsCopilot = b.includes(`${path.sep}director-copilot${path.sep}`);
    if (aIsCopilot !== bIsCopilot) return aIsCopilot ? -1 : 1;
    return a.localeCompare(b);
  });
}
