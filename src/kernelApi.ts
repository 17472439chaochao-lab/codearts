import { invoke } from "@tauri-apps/api/core";

/** 所有请求都经 Rust 代理：端口、Basic 凭据、服务密码不进 WebView。 */
export async function api<T>(
  method: string,
  path: string,
  body?: unknown,
  directory?: string | null,
): Promise<T> {
  return invoke<T>("api_request", {
    method,
    path,
    body: body ?? null,
    directory: directory ?? null,
  });
}

export type MessageInfo = {
  id: string;
  role: "user" | "assistant";
  sessionID: string;
  time: { created: number; completed?: number };
  agent?: string;
  model?: { providerID: string; modelID: string };
  modelID?: string;
  providerID?: string;
  cost?: number;
  tokens?: Record<string, any>;
  error?: { name: string; data?: { message?: string } };
};

export type ToolState =
  | { status: "pending"; input: unknown; raw?: string }
  | { status: "running"; input: unknown; title?: string; metadata?: unknown; time?: { start: number } }
  | {
      status: "completed";
      input: unknown;
      output: string;
      title?: string;
      metadata?: unknown;
      attachments?: unknown[];
      time?: { start: number; end?: number };
    }
  | { status: "error"; input: unknown; error: string; time?: { start: number; end?: number } };

export type Part = {
  id: string;
  sessionID: string;
  messageID: string;
  type: string;
  text?: string;
  mime?: string;
  url?: string;
  filename?: string;
  callID?: string;
  tool?: string;
  state?: ToolState;
  /** 内核往消息里塞的提示（如语言说明），不属于用户/助手写的内容 */
  synthetic?: boolean;
  metadata?: Record<string, unknown>;
  time?: { start?: number; end?: number };
  reason?: string;
  cost?: number;
  tokens?: Record<string, number>;
};

export const isSyntheticPart = (p: Part): boolean =>
  !!(p.synthetic || p.metadata?.synthetic);

export type Message = { info: MessageInfo; parts: Part[] };

/** `todowrite` 的一项：内核按 (sessionID, position) 存整份清单，改一次就整体覆盖 */
export type Todo = {
  content: string;
  status: "pending" | "in_progress" | "completed" | "cancelled";
  priority: "high" | "medium" | "low";
};

export type Session = {
  id: string;
  title: string;
  projectID?: string;
  directory?: string;
  /** 子任务会话才有；顶层会话的 payload 里不带这个键 */
  parentID?: string;
  time: { created: number; updated: number };
  /** 内核的自动发布：非空说明这条会话的全文已经挂到公网 opncd.ai 上了 */
  share?: { url: string };
  /** 撤销锚点（= /undo 打的那次），非空表示这个 messageID 起都被撤掉了 */
  revert?: { messageID: string; partID?: string };
  /** session.updated / 列表接口会带上当前改动汇总，diffs 是逐文件明细 */
  summary?: { additions: number; deletions: number; files: number; diffs?: FileDiff[] };
};

/**
 * session.diff 事件的每一行；file 是绝对路径。
 * `/session/:id/diff` 还会给出改动前后全文（before/after），壳子用它算逐行 diff。
 */
export type FileDiff = {
  file: string;
  before?: string;
  after?: string;
  additions?: number;
  deletions?: number;
  status?: "added" | "deleted" | "modified";
};

/**
 * `kernel-event` 的一帧。/global/event 是所有目录实例的并集流，Rust 侧把信封拆掉后
 * 把 `directory` 提到顶层；`server.connected` / `server.heartbeat` / `project.updated`
 * 这三类帧内核本身不带目录，所以是 undefined。
 */
export type KernelEvent = {
  type: string;
  properties: Record<string, any>;
  directory?: string;
};

export type ModelRef = { providerID: string; modelID: string };

export type ModelInfo = {
  providerID: string;
  modelID: string;
  name: string;
  /** 下拉框第二行用的提供商显示名 */
  providerName: string;
  context?: number;
  reasoning?: boolean;
  /** 是不是接进来的第三方提供商；内核自带的那两家不算 */
  custom: boolean;
};

export type EnvCheck = {
  kernelInstalled: boolean;
  kernelBin: string | null;
  hasCredentials: boolean;
  projectDir: string | null;
  projects: string[];
  kernelHome: string;
  /** 会话跑动期间是否握着阻止休眠的断言 */
  keepAwake: boolean;
  /** 点红叉是收进托盘还是退出 */
  closeToTray: boolean;
};

/** /provider → { all:[{id,name,models:{...}}], default:{providerID:modelID} } */
export function normalizeProviders(root: any): { models: ModelInfo[]; default: ModelRef | null } {
  const models: ModelInfo[] = [];
  for (const p of root?.all ?? []) {
    for (const m of Object.values<any>(p.models ?? {})) {
      models.push({
        providerID: p.id,
        modelID: m.id,
        name: m.name || m.id,
        providerName: providerLabel(p.id, p.name),
        context: m.limit?.context,
        reasoning: m.capabilities?.reasoning,
        custom: isCustomProvider(p.id),
      });
    }
  }
  const entry = Object.entries(root?.default ?? {})[0];
  return {
    models,
    default: entry ? { providerID: entry[0], modelID: entry[1] as string } : null,
  };
}

/** 内核自带的提供商；它们的显示名是英文 id，界面里换个说法 */
const PROVIDER_NAMES: Record<string, string> = {
  "huaweicloud-maas": "华为云 MaaS",
  "benefit-model": "码道权益",
};

export function providerLabel(id: string, name?: string) {
  return PROVIDER_NAMES[id] ?? name ?? id;
}

/** 除内核自带那两家，其余提供商都是设置页接进来的第三方 */
export function isCustomProvider(id: string) {
  return !(id in PROVIDER_NAMES);
}

export type CustomModel = {
  id: string;
  name: string;
  context: number;
  output: number;
  reasoning: boolean;
};

/** 写进内核全局配置的第三方提供商；keyMask 是 Rust 脱敏后的形态，真实密钥不来这趟 */
export type CustomProvider = {
  id: string;
  name: string;
  npm: string;
  baseUrl: string;
  keyMask: string | null;
  models: CustomModel[];
};

export type PulledModel = {
  id: string;
  name?: string | null;
  context: number | null;
  output?: number | null;
  reasoning?: boolean | null;
  source?: "api" | "ollama" | "inferred" | "default";
};

export type CustomProviderDraft = {
  id: string;
  name?: string;
  npm?: string;
  baseUrl: string;
  /** 留空 = 沿用配置里已有的密钥 */
  apiKey?: string;
  models: { id: string; name?: string; context: number; output: number; reasoning?: boolean }[];
};

export const customProviders = {
  list: () => invoke<CustomProvider[]>("providers_list"),
  save: (draft: CustomProviderDraft) => invoke<CustomProvider[]>("providers_save", { draft }),
  remove: (id: string) => invoke<CustomProvider[]>("providers_remove", { id }),
  fetchModels: (baseUrl: string, apiKey: string, providerId?: string) =>
    invoke<PulledModel[]>("providers_fetch_models", { baseUrl, apiKey, providerId }),
};

/** 真凭据实测：permission.asked 的 properties 就是这个形状 */
export type PermissionRequest = {
  id: string;
  sessionID: string;
  permission: string;
  patterns: string[];
  always?: unknown[];
  executeMode?: string;
  metadata?: Record<string, unknown>;
  tool?: { messageID: string; callID: string };
};

export const permissions = {
  list: (dir?: string | null) => api<PermissionRequest[]>("GET", "/permission", undefined, dir),
  reply: (id: string, reply: "once" | "always" | "reject", dir?: string | null) =>
    api<boolean>("POST", `/permission/${id}/reply`, { reply }, dir),
};

/**
 * 内核让模型反问用户的通道：`GET /question` 是待答队列，`question.asked` 的 properties
 * 就是下面这个对象原样。回答按 questions 的顺序回一组 label 数组。
 */
export type QuestionOption = { label: string; description?: string };

export type QuestionInfo = {
  question: string;
  /** 一句话短标题，卡片上摊开的是它 */
  header?: string;
  options: QuestionOption[];
  /** 允许多选，缺省单选 */
  multiple?: boolean;
  /** 允许自己写答案，内核默认开 */
  custom?: boolean;
};

export type QuestionRequest = {
  id: string;
  sessionID: string;
  questions: QuestionInfo[];
  tool?: { messageID: string; callID: string };
};

export const questions = {
  list: (dir?: string | null) => api<QuestionRequest[]>("GET", "/question", undefined, dir),
  reply: (id: string, answers: string[][], dir?: string | null) =>
    api<unknown>("POST", `/question/${id}/reply`, { answers }, dir),
  reject: (id: string, dir?: string | null) =>
    api<unknown>("POST", `/question/${id}/reject`, undefined, dir),
};

/**
 * 事前策略（实测 26.9.26）：`/permission/global` 是除 bash 外全部工具的规则，
 * bash 单独走 `/permission/bash/mode`；两者都落盘到 cli-data/storage/permission/，
 * 重启内核不丢，所以壳子只需要读一次、改的时候写一次。
 */
export type PermAction = "allow" | "deny" | "ask";
export type PermRule = { permission: string; pattern: string; action: PermAction };
export type BashMode = "always_allow" | "always_ask" | "sandbox";

export const permissionConfig = {
  rules: (dir?: string | null) => api<PermRule[]>("GET", "/permission/global", undefined, dir),
  setRules: (rules: PermRule[], dir?: string | null) =>
    api<unknown>("PUT", "/permission/global", rules, dir),
  bashMode: (dir?: string | null) =>
    api<{ mode: BashMode }>("GET", "/permission/bash/mode", undefined, dir),
  setBashMode: (mode: BashMode, dir?: string | null) =>
    api<{ mode: BashMode; permissions: PermRule[] }>("POST", "/permission/bash/mode", { mode }, dir),
};

export const sessions = {
  list: (dir?: string | null) => api<Session[]>("GET", "/session", undefined, dir),
  get: (id: string, dir?: string | null) =>
    api<Session>("GET", `/session/${id}`, undefined, dir),
  create: (title: string, dir?: string | null) =>
    api<Session>("POST", "/session", { title }, dir),
  /** 内核的自动起名偶发失败会停在「新会话」，壳侧在首轮发送后用它兜底 */
  update: (id: string, title: string, dir?: string | null) =>
    api<Session>("PATCH", `/session/${id}`, { title }, dir),
  remove: (id: string, dir?: string | null) =>
    api<Session>("DELETE", `/session/${id}`, undefined, dir),
  /** 分叉：空 body 即可，内核复制整段历史，标题自动带「(fork #n)」 */
  fork: (id: string, dir?: string | null) => api<Session>("POST", `/session/${id}/fork`, {}, dir),
  /**
   * 撤销到某条消息（原生 TUI 的 /undo 就是它）：该条起的历史从会话里摘掉，
   * 并按快照恢复文件。revert.partID 能细到某条消息内部的第几个分片，壳侧不用。
   */
  revert: (id: string, messageID: string, dir?: string | null) =>
    api<Session>("POST", `/session/${id}/revert`, { messageID }, dir),
  /** 恢复撤销（/redo）：无 body */
  unrevert: (id: string, dir?: string | null) =>
    api<Session>("POST", `/session/${id}/unrevert`, {}, dir),
  /**
   * 删除单条消息。注意与 revert 不同：不恢复文件，也不留 revert 锚点。
   * 消息不存在时内核直接 404，不像 revert 那样静默成功。
   */
  deleteMessage: (id: string, messageID: string, dir?: string | null) =>
    api<unknown>("DELETE", `/session/${id}/message/${messageID}`, undefined, dir),
  /**
   * 发布到 opncd.ai 拿外链。⚠️ 会话全文会离开本机，界面必须先警告再发。
   * 回参就是带 share.url 的会话。
   */
  share: (id: string, dir?: string | null) => api<Session>("POST", `/session/${id}/share`, {}, dir),
  unshare: (id: string, dir?: string | null) =>
    api<Session>("DELETE", `/session/${id}/share`, undefined, dir),
  /**
   * 在项目里跑一条命令并把结果带进会话（原生 TUI 的 `!`）：
   * 输出直接入上下文，不派模型，所以会话忙不忙都能发。
   */
  shell: (id: string, agent: string, command: string, dir?: string | null) =>
    api<Session>("POST", `/session/${id}/shell`, { agent, command }, dir),
  /** 生成/更新项目说明文件，等价于原生的 /init；需要一条消息做锚点 */
  init: (
    id: string,
    model: ModelRef,
    messageID: string,
    dir?: string | null,
  ) =>
    api<Session>(
      "POST",
      `/session/${id}/init`,
      { providerID: model.providerID, modelID: model.modelID, messageID },
      dir,
    ),
  messages: (id: string, dir?: string | null) =>
    api<Message[]>("GET", `/session/${id}/message`, undefined, dir),
  /** 主链路：204 立即返回，内容全靠 SSE。agent 只认 GET /agent 返回的名字，写错内核不报错 */
  prompt: (
    id: string,
    parts: unknown[],
    dir?: string | null,
    model?: ModelRef | null,
    agent?: string | null,
  ) =>
    api<null>("POST", `/session/${id}/prompt_async`, { parts, model: model ?? undefined, agent: agent ?? undefined }, dir),
  abort: (id: string, dir?: string | null) =>
    api<boolean>("POST", `/session/${id}/abort`, undefined, dir),
  /** task 工具派出去的子会话 */
  children: (id: string, dir?: string | null) =>
    api<Session[]>("GET", `/session/${id}/children`, undefined, dir),
  /** spec 里没写但内核确实提供：当前整份待办清单，顺序即内核的 position */
  todos: (id: string, dir?: string | null) =>
    api<Todo[]>("GET", `/session/${id}/todo`, undefined, dir),
  /** 会话累计改动；每项带 before/after 全文，可直接算 diff */
  diff: (id: string, dir?: string | null) =>
    api<FileDiff[]>("GET", `/session/${id}/diff`, undefined, dir),
  /** 所有非 idle 会话的运行态；断线重连后用来对齐 busy / Stop */
  status: (dir?: string | null) =>
    api<Record<string, { type?: string; attempt?: number; message?: string }>>(
      "GET",
      "/session/status",
      undefined,
      dir,
    ),
};

export type AgentInfo = {
  name: string;
  description?: string;
  mode?: "primary" | "subagent" | "all";
  native?: boolean;
  hidden?: boolean;
};

export type CommandInfo = {
  name: string;
  description?: string;
  source?: string;
  template?: string;
  /** 占位符列表，实测最多就是 ["$ARGUMENTS"] */
  hints?: string[];
  /** true 表示内核 TUI 会把它丢给子会话跑；HTTP 侧没有对应开关，壳按普通 prompt 发 */
  subtask?: boolean;
  agent?: string;
  model?: string;
};

export type SkillInfo = { name: string; description?: string; location?: string };
export type V1Skill = {
  name: string;
  source?: string;
  description?: string;
  open?: boolean;
  filePath?: string;
};

export const agents = {
  list: (dir?: string | null) => api<AgentInfo[]>("GET", "/agent", undefined, dir),
};

export const commands = {
  list: (dir?: string | null) => api<CommandInfo[]>("GET", "/command", undefined, dir),
};

export const skills = {
  /** 本地安装的 skill（带正文） */
  list: (dir?: string | null) => api<SkillInfo[]>("GET", "/skill", undefined, dir),
  /** 内核内置的 skill 目录，华为侧还有 /v1/skills/sync 等管理端点 */
  system: (dir?: string | null) =>
    api<{ count: number; skills: V1Skill[] }>("GET", "/v1/skills", undefined, dir),
};

/**
 * 让内核重载当前目录的实例，重新扫一遍技能目录。
 * 实测 26.9.26：serve 运行中新建 `<root>/skills/<name>/SKILL.md`，等 60s 也不会自己进 `/skill`，
 * 只有这个接口能立刻同步（新增和删除都一样）。directory 走查询参数，`x-opencode-directory` 头它不认。
 * `GET /v1/skills?reload=true` 只刷 `/v1/skills` 自己那份目录，`/skill` 照旧看不到，替代不了实例重载。
 * 注意：重载会把实例状态清掉，跑到一半的会话消息可能丢，所以只能在空闲时用。
 */
export function reloadInstance(dir: string) {
  return api<unknown>("POST", `/cag/instance/reload?directory=${encodeURIComponent(dir)}`, undefined, dir);
}

/** 有非 idle 会话就说明正在出活，别去重载实例 */
export async function kernelBusy(dir?: string | null) {
  const st = await sessions.status(dir);
  return Object.keys(st).length > 0;
}

/** GET /mcp 当前是空对象；有注册时键是 server 名，值是状态。先按宽松类型接 */
export const mcp = {
  list: (dir?: string | null) =>
    api<Record<string, { status?: string; error?: string } | string>>("GET", "/mcp", undefined, dir),
};

/**
 * 写内核全局配置里的 `mcp` 段。壳子不解释内核的 mcp schema（不同传输方式字段不一样），
 * 所以整段配置按用户填的原始 JSON 存，壳只负责名字校验和整体写入。
 */
export type McpServer = { name: string; config: unknown };

export const mcpAdmin = {
  list: () => invoke<McpServer[]>("mcp_list"),
  save: (name: string, raw: string) => invoke<McpServer[]>("mcp_save", { name, raw }),
  remove: (name: string) => invoke<McpServer[]>("mcp_remove", { name }),
};

/** `git status --porcelain` 的一条；`status` 是壳侧归一化过的英文标签，给界面着色用 */
export type GitChange = {
  path: string;
  index: string;
  worktree: string;
  staged: boolean;
  untracked: boolean;
  status: "added" | "modified" | "deleted" | "renamed" | "untracked";
};

/** `repo = false` 表示工作区不在 git 仓库里，界面据此不画未提交那一段 */
export type GitStatus = {
  repo: boolean;
  changes: GitChange[];
};

/** 未提交清单：与「当前会话改过什么」不是一回事，看的是整个工作区 */
export const workspaceGit = {
  status: (dir?: string | null) => invoke<GitStatus>("git_status", { directory: dir ?? null }),
};

/**
 * 把文件写回某次改动之前的样子：content 为 null 表示这份文件改动前不存在，
 * 还原即删除。路径由 Rust 侧按工作区 jail 校验，前端传相对路径。
 */
export function restoreFile(rel: string, content: string | null, dir?: string | null) {
  return invoke<string>("file_restore", { rel, content, directory: dir ?? null });
}

export type FileSaved = { size: number; mtime: number };

/** 编辑器保存；expectedMtime 用来发现别处改动，force 表示用户确认覆盖 */
export function saveFile(
  rel: string,
  content: string,
  expectedMtime: number | null,
  dir?: string | null,
  force = false,
) {
  return invoke<FileSaved>("file_write", {
    rel,
    content,
    expectedMtime,
    force,
    directory: dir ?? null,
  });
}

export function savePlan(
  path: string,
  content: string,
  expectedMtime: number | null,
  dir?: string | null,
  force = false,
) {
  return invoke<FileSaved>("plan_write", {
    path,
    content,
    expectedMtime,
    force,
    directory: dir ?? null,
  });
}

/** 会话导出：path 必须是保存对话框给出的绝对路径 */
export function exportMarkdown(path: string, content: string) {
  return invoke<string>("export_write", { path, content });
}

/**
 * 内核侧的 ripgrep 检索：ignore 规则、大小写、多实例目录都由内核负责，壳只传参。
 * 实测 26.9.26：`/find/file` 认 `type`（file|directory，别的值报 invalid_value）与 `limit`，
 * 返回相对实例目录的路径，目录项带尾斜杠；`/find` 只有 `pattern`（正则，非法正则静默回 []）
 * 和 `include`/`path`（后两个实测在这份构建里完全不生效，传什么都不改变结果集），**没有 limit**，
 * 宽模式在大型工程里能回几千条匹配、几 MB，前端必须自己截。
 */
export type FindMatch = {
  path: { text: string };
  /** 整行原文，带行尾 \n */
  lines: { text: string };
  line_number: number;
  absolute_offset: number;
  /** start/end 是这一行内的 UTF-8 字节偏移，不是 JS 字符串下标 */
  submatches: { match: { text: string }; start: number; end: number }[];
};

export const find = {
  files: (query: string, dir?: string | null, limit = 40) =>
    api<string[]>(
      "GET",
      `/find/file?query=${encodeURIComponent(query)}&type=file&limit=${limit}`,
      undefined,
      dir,
    ),
  text: (pattern: string, dir?: string | null) =>
    api<FindMatch[]>("GET", `/find?pattern=${encodeURIComponent(pattern)}`, undefined, dir),
};

/** GET /vcs：非 git 工作区内核回空对象，分支名按当前实例的目录头取 */
export type VcsInfo = { branch?: string; default_branch?: string };

export const vcs = {
  info: (dir?: string | null) => api<VcsInfo>("GET", "/vcs", undefined, dir),
};

export type OverviewStats = {
  sessions: number;
  messages: number;
  days: number;
};

export type CostTokensStats = {
  total_cost: string;
  avg_cost_per_day: string;
  avg_tokens_per_session: string;
  median_tokens_per_session: string;
  input_tokens: string;
  output_tokens: string;
  cache_read: string;
  cache_write: string;
};

export type ToolUsageItem = {
  tool: string;
  count: number;
  percent: number;
};

export type ModelUsageItem = {
  model: string;
  messages: number;
  input_tokens: string;
  output_tokens: string;
  cache_read: string;
  cache_write: string;
  cost: string;
};

export type StatsReport = {
  overview: OverviewStats;
  cost_tokens: CostTokensStats;
  tool_usage: ToolUsageItem[];
  model_usage: ModelUsageItem[];
  raw: string;
  cached_at?: number | null;
  from_db?: boolean;
};

export const statsApi = {
  report: (days?: number, project?: string, force = false) =>
    invoke<StatsReport>("stats_report", {
      days: days ?? null,
      project: project ?? null,
      force,
    }),
  lspStatus: () => invoke<boolean>("lsp_status"),
  lspToggle: (enable: boolean) => invoke<boolean>("lsp_toggle", { enable }),
  exportNative: (sessionId: string, path: string) =>
    invoke<string>("session_native_export", { sessionId, path }),
  importNative: (path: string) => invoke<string>("session_native_import", { path }),
};

export type CodebaseStatus = {
  indexed: boolean;
  message: string;
  raw: string;
};

export type MemoryConfig = {
  status: boolean;
  enable_dream: boolean;
  dream_min_hours?: number;
  dream_min_sessions?: number;
};

export type MemoryFileItem = {
  name: string;
  path: string;
  size: number;
};

export const codebaseApi = {
  status: (project?: string | null) =>
    invoke<CodebaseStatus>("codebase_status", { project: project ?? null }),
  action: (action: "init" | "update" | "delete", project?: string | null) =>
    invoke<string>("codebase_action", { action, project: project ?? null }),
};

export const memoryApi = {
  status: () => invoke<MemoryConfig>("memory_status"),
  toggle: (enable: boolean) => invoke<boolean>("memory_toggle", { enable }),
  listFiles: (project?: string | null) =>
    invoke<MemoryFileItem[]>("memory_list_files", { project: project ?? null }),
  readFile: (filename: string, project?: string | null) =>
    invoke<string>("memory_read_file", { filename, project: project ?? null }),
  saveFile: (filename: string, content: string, project?: string | null) =>
    invoke<void>("memory_save_file", { filename, content, project: project ?? null }),
};

export type CheckinHistoryItem = {
  date: string;
  time: string;
  success: boolean;
  channel: string;
  message: string;
  points?: number | null;
};

export type CheckinConfig = {
  cookie: string;
  auto_checkin: boolean;
  channel: string;
  custom_url?: string | null;
  last_checkin_date?: string | null;
  last_checkin_message?: string | null;
  streak_days: number;
  total_points: number;
  history: CheckinHistoryItem[];
};

export type CheckinResult = {
  success: boolean;
  date: string;
  message: string;
  points?: number | null;
  streak_days: number;
  total_points: number;
};

export const checkinApi = {
  getConfig: () => invoke<CheckinConfig>("checkin_get_config"),
  saveConfig: (config: CheckinConfig) => invoke<void>("checkin_save_config", { config }),
  executeNow: (channel?: string) =>
    invoke<CheckinResult>("checkin_execute_now", { channel: channel ?? null }),
  autoCheck: () => invoke<CheckinResult | null>("checkin_auto_check"),
  openLoginWindow: (target?: string) =>
    invoke<void>("checkin_open_login_window", { target: target ?? null }),
  fetchWebviewCookies: () => invoke<string>("checkin_fetch_webview_cookies"),
};




