import { describe, expect, it, afterEach } from 'vitest';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { migratePluginLayout } from './provider-migration.js';
import {
  DEFAULT_PROVIDER_ID,
  createProvider,
  ensureDefaultProvider,
  formatModelRef,
  getProvider,
  listProviders,
  parseModelRef,
  readProviders,
  removeProvider,
  updateProvider,
  writeProviders,
} from './providers.js';
import { createWorkflowPluginRouter, summarizeWorkflowsForLlm, type WorkflowPluginApiOptions, type WorkflowPluginContext } from './workflow-plugin-api.js';
import { readManifest, readWorkflowJson } from './workflow-plugin-store.js';
import { readPluginSkill } from './workflow-skill.js';
import { TaskQueue } from './tasks/queue.js';
import type { WorkflowSpec } from './workflow.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'providers-test-'));
  roots.push(root);
  return root;
}

async function withServer<T>(app: express.Express, fn: (baseUrl: string) => Promise<T>): Promise<T> {
  const server = await new Promise<http.Server>((resolve, reject) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    instance.once('error', reject);
  });
  const { port } = server.address() as { port: number };
  try {
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

const objectInfo = {
  CLIPTextEncode: { input: { required: { text: ['STRING', {}] } } },
  SaveImage: { input: { required: { images: ['IMAGE', {}] } } },
};

const apiWorkflow = {
  '1': { class_type: 'CLIPTextEncode', inputs: { text: 'prompt' } },
  '2': { class_type: 'SaveImage', inputs: { images: ['1', 0] } },
};

function providerContext(root: string, providerId: string): WorkflowPluginContext {
  const providerDir = path.join(root, 'providers', providerId);
  return {
    providerId,
    catalog: {
      bundledDir: path.join(providerDir, 'bundled'),
      importedDir: path.join(providerDir, 'workflows'),
      manifestDir: path.join(providerDir, 'models'),
      introspect: async (): Promise<WorkflowSpec> => ({
        id: '',
        name: 'Detected',
        inputs: [{ id: 'text-1', kind: 'text', label: 'Prompt', nodeId: '1', field: 'text', classType: 'CLIPTextEncode' }],
        params: [],
        outputs: [{ id: 'images-2', kind: 'image', label: 'Image', nodeId: '2', classType: 'SaveImage' }],
      }),
    },
    dataRoot: providerDir,
    skillsDir: path.join(root, 'skills', 'providers', providerId),
    objectInfo: async () => objectInfo,
    isWorkflowEnabled: () => true,
  };
}

describe('provider store', () => {
  it('默认提供商只创建一次，CRUD 校验地址且默认不可删除', () => {
    const file = path.join(tempRoot(), 'providers.json');
    const created = ensureDefaultProvider('http://127.0.0.1:8188', file);
    expect(created.map(p => p.id)).toEqual([DEFAULT_PROVIDER_ID]);
    // 已有配置不被覆盖
    updateProvider(DEFAULT_PROVIDER_ID, { baseUrl: 'http://10.0.0.2:8188' }, file);
    ensureDefaultProvider('http://127.0.0.1:9999', file);
    expect(getProvider(DEFAULT_PROVIDER_ID, file)?.baseUrl).toBe('http://10.0.0.2:8188');

    const second = createProvider({ name: 'Remote GPU', baseUrl: 'http://10.0.0.3:8188/' }, file);
    expect(second.id).toBe('remote-gpu');
    expect(second.baseUrl).toBe('http://10.0.0.3:8188');
    expect(listProviders(file)).toHaveLength(2);

    updateProvider(second.id, { name: 'Renamed', enabled: false }, file);
    expect(getProvider(second.id, file)).toMatchObject({ name: 'Renamed', enabled: false });
    expect(removeProvider(second.id, file)).toBe(true);
    expect(() => removeProvider(DEFAULT_PROVIDER_ID, file)).toThrow(/默认提供商不可删除/);
    expect(() => writeProviders([{ id: 'bad', name: 'bad', baseUrl: 'ftp://x' }], file)).toThrow(/http/);
  });

  it('解析与格式化 provider/model 引用', () => {
    expect(formatModelRef('gpu', 'krea')).toBe('gpu/krea');
    expect(parseModelRef('gpu/krea')).toEqual({ providerId: 'gpu', modelId: 'krea' });
    expect(parseModelRef('krea')).toEqual({ modelId: 'krea' });
  });
});

describe('legacy layout migration', () => {
  it('迁移旧插件清单/工作流/技能到默认提供商，且幂等', () => {
    const root = tempRoot();
    const dataRoot = path.join(root, 'data');
    const skillsRoot = path.join(root, 'skills');
    const providersFile = path.join(dataRoot, 'providers.json');
    fs.mkdirSync(path.join(dataRoot, 'workflow-plugins', 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(dataRoot, 'workflow-plugins', 'demo.json'), JSON.stringify({ id: 'demo' }));
    fs.writeFileSync(path.join(dataRoot, 'workflow-plugins', 'workflows', 'demo.json'), '{}');
    fs.mkdirSync(path.join(skillsRoot, 'demo'), { recursive: true });
    fs.writeFileSync(path.join(skillsRoot, 'demo', 'SKILL.md'), 'demo skill');
    fs.mkdirSync(path.join(skillsRoot, 'director-copilot'), { recursive: true });
    fs.writeFileSync(path.join(skillsRoot, 'director-copilot', 'SKILL.md'), 'global skill');

    const report = migratePluginLayout({ dataRoot, skillsRoot, providersFile, defaultBaseUrl: 'http://127.0.0.1:8188' });
    expect(report.manifestsMoved).toBe(1);
    expect(report.workflowsMoved).toBe(1);
    expect(report.skillsMoved).toBe(1);
    expect(fs.existsSync(path.join(dataRoot, 'providers', 'default', 'models', 'demo.json'))).toBe(true);
    expect(fs.existsSync(path.join(dataRoot, 'providers', 'default', 'workflows', 'demo.json'))).toBe(true);
    expect(fs.existsSync(path.join(skillsRoot, 'providers', 'default', 'demo', 'SKILL.md'))).toBe(true);
    // 全局 skill 保持原位
    expect(fs.existsSync(path.join(skillsRoot, 'director-copilot', 'SKILL.md'))).toBe(true);
    expect(readProviders(providersFile)).toHaveLength(1);

    const again = migratePluginLayout({ dataRoot, skillsRoot, providersFile, defaultBaseUrl: 'http://127.0.0.1:9999' });
    expect(again.manifestsMoved).toBe(0);
    expect(again.workflowsMoved).toBe(0);
    expect(again.skillsMoved).toBe(0);
    // 已存在 providers.json 时不覆盖提供商地址
    expect(readProviders(providersFile)[0]?.baseUrl).toBe('http://127.0.0.1:8188');
  });
});

describe('provider-scoped model routes', () => {
  it('两个提供商可导入同名模型且清单、工作流、Skill 物理隔离', async () => {
    const root = tempRoot();
    const alpha = providerContext(root, 'alpha');
    const beta = providerContext(root, 'beta');
    const contexts = new Map<string, WorkflowPluginContext>([['alpha', alpha], ['beta', beta]]);
    const legacy = providerContext(root, 'default');
    const options: WorkflowPluginApiOptions = {
      catalog: legacy.catalog,
      dataRoot: legacy.dataRoot,
      skillsDir: legacy.skillsDir,
      objectInfo: legacy.objectInfo,
      isWorkflowEnabled: () => true,
      invalidate: () => undefined,
      resolveProvider: id => contexts.get(id) ?? null,
    };
    const app = express();
    app.use(express.json({ limit: '5mb' }));
    app.use(createWorkflowPluginRouter(options));

    await withServer(app, async baseUrl => {
      for (const providerId of ['alpha', 'beta']) {
        const res = await fetch(`${baseUrl}/api/providers/${providerId}/models/import`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filename: 'shared_model.json', name: `${providerId} model`, workflow: apiWorkflow }),
        });
        expect(res.status).toBe(200);
      }
      expect(readManifest(alpha.catalog.manifestDir, 'shared_model').status).toBe('valid');
      expect(readManifest(beta.catalog.manifestDir, 'shared_model').status).toBe('valid');
      expect(readWorkflowJson(alpha.dataRoot, 'shared_model')).not.toBeNull();
      expect(readWorkflowJson(beta.dataRoot, 'shared_model')).not.toBeNull();
      expect(readPluginSkill('shared_model', alpha.skillsDir!)).toContain('alpha model');
      expect(readPluginSkill('shared_model', beta.skillsDir!)).toContain('beta model');

      const alphaList = await (await fetch(`${baseUrl}/api/providers/alpha/models`)).json();
      const betaList = await (await fetch(`${baseUrl}/api/providers/beta/models`)).json();
      expect(alphaList[0]).toMatchObject({ providerId: 'alpha', modelId: 'shared_model', name: 'alpha model' });
      expect(betaList[0]).toMatchObject({ providerId: 'beta', modelId: 'shared_model', name: 'beta model' });

      const missing = await fetch(`${baseUrl}/api/providers/ghost/models`);
      expect(missing.status).toBe(404);
    });
  });

  it('workflow.list 摘要：默认提供商保持裸 id，其它提供商返回 provider/model', () => {
    const spec: WorkflowSpec = {
      id: 'demo',
      name: 'Demo',
      inputs: [],
      params: [],
      outputs: [],
    };
    expect(summarizeWorkflowsForLlm([spec], 'default')[0]).toMatchObject({ id: 'demo' });
    expect(summarizeWorkflowsForLlm([spec], 'gpu')[0]).toMatchObject({ id: 'gpu/demo', providerId: 'gpu', modelId: 'demo' });
  });
});

describe('task provider routing', () => {
  it('任务记录 providerId；指向不存在提供商时明确失败', async () => {
    const root = tempRoot();
    const queue = new TaskQueue({
      dataFile: path.join(root, 'tasks.json'),
      autoStart: false,
      provider: () => undefined,
    });
    const task = queue.submit({ workflowId: 'demo', providerId: 'ghost', prompt: 'hi' });
    expect(task.providerId).toBe('ghost');
    // 重新构造队列触发执行，验证失败原因
    const queue2 = new TaskQueue({
      dataFile: path.join(root, 'tasks.json'),
      autoStart: true,
      provider: () => undefined,
    });
    const deadline = Date.now() + 2000;
    let current = queue2.get(task.id);
    while (Date.now() < deadline && current?.status !== 'failed') {
      await new Promise(resolve => setTimeout(resolve, 20));
      current = queue2.get(task.id);
    }
    expect(current?.status).toBe('failed');
    expect(current?.error).toContain('找不到模型所属提供商: ghost');
  });
});
