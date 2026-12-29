import fs from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createGlobalSkill,
  deleteGlobalSkill,
  getGlobalSkill,
  listDirectorSkillPaths,
  listGlobalSkills,
  saveGlobalSkillFile,
} from './global-skills.js';

describe('global-skills', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'minidream-global-skills-'));
    // Seed builtin director-copilot, provider-model-onboarding, and providers folder
    fs.mkdirSync(path.join(root, 'director-copilot'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'director-copilot', 'SKILL.md'),
      '---\nname: director-copilot\ndescription: 导演工作台\n---\n\n# Director\n',
      'utf8',
    );
    fs.mkdirSync(path.join(root, 'provider-model-onboarding'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'provider-model-onboarding', 'SKILL.md'),
      '---\nname: provider-model-onboarding\ndescription: 提供商与模型接入\n---\n\n# Onboarding\n',
      'utf8',
    );
    fs.mkdirSync(path.join(root, 'providers', 'default', 'ignored'), { recursive: true });
    fs.writeFileSync(path.join(root, 'providers', 'default', 'ignored', 'SKILL.md'), '# ignored', 'utf8');
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('lists global skills while skipping providers directory', () => {
    const list = listGlobalSkills(root);
    expect(list.map(s => s.id)).toEqual(['director-copilot', 'provider-model-onboarding']);
    expect(list.find(s => s.id === 'director-copilot')?.builtin).toBe(true);
    expect(list.find(s => s.id === 'provider-model-onboarding')?.builtin).toBe(false);
  });

  it('creates, reads, edits SKILL.md and reference files, and deletes custom skill', () => {
    const created = createGlobalSkill(
      { id: 'my-story', name: '悬疑剧本', description: '写悬疑分镜' },
      root,
    );
    expect(created.id).toBe('my-story');
    expect(created.builtin).toBe(false);
    expect(fs.existsSync(path.join(root, 'my-story', '.global-skill'))).toBe(true);

    const updated = saveGlobalSkillFile('my-story', '---\nname: my-story\ndescription: 更新后\n---\n\n# Updated\n', undefined, root);
    expect(updated.description).toBe('更新后');

    const withRef = saveGlobalSkillFile('my-story', '# Ref guide\n', 'guide.md', root);
    expect(withRef.references).toEqual(['guide.md']);
    expect(getGlobalSkill('my-story', root)?.referenceFiles).toEqual([{ name: 'guide.md', content: '# Ref guide\n' }]);

    const directorPaths = listDirectorSkillPaths(root);
    expect(directorPaths[0]).toContain('director-copilot');
    expect(directorPaths.some(p => p.includes('my-story'))).toBe(true);
    expect(directorPaths.some(p => p.includes('provider-model-onboarding'))).toBe(true);

    expect(deleteGlobalSkill('my-story', root)).toBe(true);
    expect(getGlobalSkill('my-story', root)).toBeNull();
  });

  it('prevents deleting builtin skills and rejects invalid ids or ref files', () => {
    expect(() => deleteGlobalSkill('director-copilot', root)).toThrow(/不允许删除/);
    expect(() => createGlobalSkill({ id: 'providers' }, root)).toThrow(/无效/);
    expect(() => getGlobalSkill('../etc', root)).toThrow(/无效/);
    expect(() => saveGlobalSkillFile('director-copilot', 'x', '../evil.md', root)).toThrow(/无效/);
  });
});
