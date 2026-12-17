import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import {
  AGENT_KEY,
  APP_TITLE,
  FILES_KEY,
  IS_WINDOWS,
  MODEL_KEY,
  useAppVersion,
  type KernelStatus,
} from "../../constants";
import type { EnvCheck } from "../../kernelApi";
import { getThemeMode, setThemeMode, useThemeMode, type ThemeMode } from "../../theme";
import { getNotifyPrefs, setNotifyPrefs, useNotifyPrefs, type NotifyPrefs } from "../../notify";

/** 外观：三选一的主题开关，改动立刻生效并存到本地 */
export function Appearance() {
  const mode = useThemeMode();
  const opts: { id: ThemeMode; label: string; desc: string }[] = [
    { id: "system", label: "跟随系统", desc: `${IS_WINDOWS ? "Windows" : "macOS"} 切换外观时自动跟随` },
    { id: "light", label: "浅色", desc: "始终浅色" },
    { id: "dark", label: "深色", desc: "始终深色" },
  ];
  return (
    <div className="themerow">
      {opts.map((o) => (
        <button
          key={o.id}
          className={`themecard ${mode === o.id ? "on" : ""}`}
          onClick={() => setThemeMode(o.id)}
          aria-pressed={mode === o.id}
        >
          <b>{o.label}</b>
          <span>{o.desc}</span>
        </button>
      ))}
    </div>
  );
}

/** 通知：会话跑完要不要弹、什么条件下弹。改完立刻生效，存在本地 */
export function NotifySettings() {
  const p = useNotifyPrefs();
  const [note, setNote] = useState<string | null>(null);
  const rows: { key: keyof NotifyPrefs; label: string }[] = [
    { key: "enabled", label: "会话完成时弹出通知" },
    { key: "onlyWhenAway", label: "仅当窗口不在前台时提醒" },
    { key: "subagents", label: "子任务会话完成也提醒" },
    { key: "sound", label: "声音提醒" },
  ];

  function toggle(key: keyof NotifyPrefs, on: boolean) {
    const next: Partial<NotifyPrefs> = {};
    next[key] = on;
    setNotifyPrefs(next);
  }

  async function test() {
    try {
      const ok = (await isPermissionGranted()) || (await requestPermission()) === "granted";
      if (!ok) {
        setNote("系统没给通知权限，需要到「系统设置 → 通知」里放行");
        return;
      }
      sendNotification({
        title: `${APP_TITLE} · 测试通知`,
        body: "能看到这条，说明通知是通的",
        ...(p.sound ? { sound: "Ping" } : {}),
      });
      setNote(`已发送；没看到就检查「系统设置 → 通知 → ${APP_TITLE}」`);
    } catch (e) {
      setNote(`发不出去：${String(e)}`);
    }
  }

  return (
    <>
      {rows.map((r) => (
        <label className="awake" key={r.key}>
          <input
            type="checkbox"
            checked={p[r.key]}
            disabled={r.key !== "enabled" && !p.enabled}
            onChange={(e) => toggle(r.key, e.target.checked)}
          />
          {r.label}
        </label>
      ))}
      <div className="row notifoot">
        <button onClick={() => void test()} disabled={!p.enabled}>
          发送测试通知
        </button>
      </div>
      {note && <p className="hint">{note}</p>}
    </>
  );
}

type ImportReport = {
  settings: boolean;
  workspacesAdded: number;
  workspacesSkipped: number;
  providers: number;
  providersSkipped: number;
  keysMissing: number;
  mcp: number;
  mcpSkipped: number;
  skills: number;
  skillsSkipped: number;
  credentials: boolean;
  prefs: unknown;
};

function collectPrefs() {
  const read = (key: string) => {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  };
  return {
    theme: getThemeMode(),
    notify: getNotifyPrefs(),
    agent: read(AGENT_KEY),
    model: read(MODEL_KEY),
    filesPanel: read(FILES_KEY),
  };
}

function applyPrefs(raw: unknown) {
  if (!raw || typeof raw !== "object") return;
  const p = raw as Record<string, unknown>;
  if (p.theme === "system" || p.theme === "light" || p.theme === "dark") {
    setThemeMode(p.theme);
  }
  if (p.notify && typeof p.notify === "object") {
    const n = p.notify as Record<string, unknown>;
    const patch: Partial<NotifyPrefs> = {};
    for (const key of ["enabled", "onlyWhenAway", "subagents", "sound"] as const) {
      if (typeof n[key] === "boolean") patch[key] = n[key] as boolean;
    }
    setNotifyPrefs(patch);
  }
  const stored: [string, unknown][] = [
    [AGENT_KEY, p.agent],
    [MODEL_KEY, p.model],
    [FILES_KEY, p.filesPanel],
  ];
  for (const [key, value] of stored) {
    if (typeof value !== "string" || !value) continue;
    try {
      localStorage.setItem(key, value);
    } catch {
      // 存不下只影响下次启动
    }
  }
}

export function BackupSettings({
  running,
  onChanged,
  onModelChange,
  onRestart,
}: {
  running: boolean;
  onChanged: () => Promise<void> | void;
  onModelChange: () => void;
  onRestart: () => Promise<void>;
}) {
  const [note, setNote] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [restart, setRestart] = useState(false);

  async function doExport() {
    setErr(null);
    setNote(null);
    const path = await saveDialog({
      defaultPath: `CodeArts Desktop 设置 ${new Date().toISOString().slice(0, 10)}.json`,
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (!path) return;
    setWorking(true);
    try {
      const out = await invoke<string>("settings_export", {
        path,
        prefs: collectPrefs(),
      });
      setNote(`已导出到 ${out}`);
    } catch (e) {
      setErr(String(e));
    }
    setWorking(false);
  }

  async function doImport() {
    setErr(null);
    setNote(null);
    const path = await open({
      multiple: false,
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (typeof path !== "string") return;
    await runImport(path);
  }

  async function runImport(path: string) {
    setWorking(true);
    setErr(null);
    try {
      const r = await invoke<ImportReport>("settings_import", { path });
      applyPrefs(r.prefs);
      await onChanged();
      const bits: string[] = [];
      if (r.credentials) bits.push("AK/SK");
      if (r.workspacesAdded) bits.push(`${r.workspacesAdded} 个工作区`);
      if (r.providers) bits.push(`${r.providers} 家提供商`);
      if (r.mcp) bits.push(`${r.mcp} 个 MCP 服务器`);
      if (r.skills) bits.push(`${r.skills} 个技能`);
      let line = bits.length ? `已导入 ${bits.join("、")}` : "已导入";
      if (r.workspacesSkipped) line += `；${r.workspacesSkipped} 个工作区目录不存在，已跳过`;
      if (r.skillsSkipped) line += `；${r.skillsSkipped} 个技能已存在或无效，已跳过`;
      if (r.keysMissing) line += `；${r.keysMissing} 家提供商还没有密钥，去「模型」页补上`;
      setNote(line);
      if (r.providers || r.mcp || r.skills || r.credentials) {
        onModelChange();
        setRestart(running);
      }
    } catch (e) {
      setErr(String(e));
    }
    setWorking(false);
  }

  async function restartKernel() {
    setWorking(true);
    setErr(null);
    try {
      await onRestart();
      setRestart(false);
      setNote("内核已重启，导入的模型、MCP 和技能已生效");
    } catch (e) {
      setErr(String(e));
    }
    setWorking(false);
  }

  return (
    <>
      <div className="row">
        <button className="primary" onClick={() => void doExport()} disabled={working}>
          导出设置
        </button>
        <button onClick={() => void doImport()} disabled={working}>
          导入设置
        </button>
      </div>
      <p className="hint">
        备份是明文 JSON：AK/SK、模型密钥和 MCP 凭据都会原样写入（文件权限 0600），请妥善保管；已装技能会一起备份。
      </p>
      {restart && (
        <div className="row">
          <button onClick={() => void restartKernel()} disabled={working}>
            重启内核使配置生效
          </button>
        </div>
      )}
      {note && <p className="hint">{note}</p>}
      {err && <pre className="error inline">{err}</pre>}
    </>
  );
}

const REPO = "https://github.com/17472439chaochao-lab/codearts";
const OFFICIAL = "https://codearts.huaweicloud.com/";
const STACK: [string, string][] = [
  ["Tauri", "2.12.4"],
  ["React", "19.3.1"],
  ["Vite", "8.3.4"],
  ["TypeScript", "6.0.3"],
  ["tokio", "1.53.3"],
  ["reqwest", "0.12.28"],
  ["serde", "1.0.229"],
  ["serde_json", "1.0.154"],
  ["thiserror", "2.0.21"],
  ["base64", "0.22.1"],
  ["rand", "0.8.8"],
  ["futures-util", "0.3.34"],
];

function Url({ text, label }: { text: string; label: string }) {
  return (
    <button
      className="repo"
      title={label}
      onClick={() => void openUrl(text).catch((e) => console.error(label, e))}
    >
      {text}
    </button>
  );
}

export function About({ check, status }: { check: EnvCheck | null; status: KernelStatus | null }) {
  const ver = useAppVersion();

  return (
    <>
      <dl className="about">
        <dt>应用</dt>
        <dd>{APP_TITLE}{ver ? ` ${ver}` : ""} · 本机开发版</dd>
        <dt>内核</dt>
        <dd className="path">
          {check?.kernelBin ?? "未检测到"}
          {status?.version ? ` · ${status.version}` : ""}
        </dd>
        <dt>官网</dt>
        <dd>
          <Url text={OFFICIAL} label="在浏览器中打开码道官网" />
        </dd>
        <dt>仓库</dt>
        <dd>
          <Url text={REPO} label="在浏览器中打开仓库" />
        </dd>
      </dl>

      <p className="hint">CodeArts CLI 的桌面端。</p>

      <h3>技术栈</h3>
      <ul className="stack">
        {STACK.map(([name, version]) => (
          <li key={name}>
            <code>{name}</code> {version}
          </li>
        ))}
      </ul>
    </>
  );
}
