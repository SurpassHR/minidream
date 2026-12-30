export type TaskType = 'image_generation' | 'video_generation';

export type TaskStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'failed'
  | 'canceled'
  | 'interrupted';

export interface TaskStage {
  id: string;
  name: string;
  status: 'pending' | 'active' | 'completed' | 'failed';
  progress?: number; // 0 - 100
  step?: number;
  totalSteps?: number;
  logs: string[];
}

export interface TaskMediaUpload {
  name?: string;
  dataUrl: string;
}

export interface TaskOutput {
  kind: 'image' | 'video' | 'audio' | 'text' | 'number' | 'boolean';
  label?: string;
  url: string;
  filename: string;
  text?: string;
  value?: string | number | boolean;
  subfolder?: string;
  type?: string;
  /** 生成产物对应的非敏感元数据，供预览面板展示 */
  generation?: {
    taskId: string;
    workflowId: string;
    prompt: string;
    params?: Record<string, unknown>;
    ratio?: string;
    size?: number;
    createdAt: number;
  };
}

/** 队列内部完成态输出，data 只在转存前存在，不会写入任务索引。 */
export interface TaskOutputCandidate extends TaskOutput {
  data?: Buffer;
  mime?: string;
}

export interface TaskItem {
  id: string;
  type: TaskType;
  status: TaskStatus;
  workflowId: string;
  /** 网关侧任务 id，服务端用于代理 latent preview 等网关接口 */
  gatewayTaskId?: string;
  /** 模型所属提供商；旧任务缺失时按 default 处理 */
  providerId?: string;
  prompt: string;
  images?: string[];
  videos?: string[];
  imageUploads?: TaskMediaUpload[];
  videoUploads?: TaskMediaUpload[];
  params?: Record<string, unknown>;
  /** 用户定义的通用输入接口值，键为 WorkflowInput.id */
  inputValues?: Record<string, unknown>;
  /** 预先上传到目标提供商 input 目录的具名媒体输入映射（键为 WorkflowInput.id） */
  uploaded?: Record<string, string>;
  /** 直接指定的参考文件槽位（键为模型 file 输入名，值为 data URL / URL 列表） */
  files?: Record<string, string[]>;
  /** 工作流实际执行后解析出的有效参数，供产物预览展示 */
  generationParams?: Record<string, unknown>;
  sessionId?: string;
  promptGraph?: Record<string, unknown>;
  /** 生成比例（如 16:9 / 智能），用于计算目标分辨率 */
  ratio?: string;
  /** 生成尺寸（MP） */
  size?: number;
  stages: TaskStage[];
  outputs?: TaskOutput[];
  error?: string;
  createdAt: number;
  updatedAt: number;
}

export interface TaskSubmitInput {
  type?: TaskType;
  workflowId: string;
  /** 模型所属提供商；缺省为 default */
  providerId?: string;
  prompt: string;
  images?: string[];
  videos?: string[];
  imageUploads?: TaskMediaUpload[];
  videoUploads?: TaskMediaUpload[];
  params?: Record<string, unknown>;
  /** 用户定义的通用输入接口值，键为 WorkflowInput.id */
  inputValues?: Record<string, unknown>;
  /** 预先上传到目标提供商 input 目录的具名媒体输入映射（键为 WorkflowInput.id） */
  uploaded?: Record<string, string>;
  /** 直接指定的参考文件槽位（键为模型 file 输入名，值为 data URL / URL 列表） */
  files?: Record<string, string[]>;
  sessionId?: string;
  promptGraph?: Record<string, unknown>;
  /** 生成比例（如 16:9 / 智能），用于计算目标分辨率 */
  ratio?: string;
  /** 生成尺寸（MP） */
  size?: number;
}
