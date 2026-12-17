import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { KernelStatus, Runner } from "../../constants";
import { mcp, skills, type EnvCheck, type SkillInfo, type V1Skill } from "../../kernelApi";
import { About, Appearance, BackupSettings, NotifySettings } from "./GeneralSettings";
import { McpSettings } from "./McpSettings";
import { ModelSettings } from "./ModelSettings";
import { SkillManager } from "./SkillManager";

type Caps = {
  local: SkillInfo[];
  sys: V1Skill[];
  servers: Record<string, { status?: string; error?: string } | string>;
};

type CredStatus = { saved: boolean; inCliEnv: boolean; akMask: string | null };

type Tab =
  | "kernel"
  | "model"
  | "mcp"
  | "cred"
  | "caps"
  | "theme"
  | "notify"
  | "backup"
  | "about";

const TABS: { id: Tab; label: string }[] = [
  { id: "kernel", label: "内核" },
  { id: "model", label: "模型" },
  { id: "mcp", label: "MCP" },
  { id: "cred", label: "凭据" },
  { id: "caps", label: "技能与扩展" },
  { id: "theme", label: "外观" },
  { id: "notify", label: "通知" },
  { id: "backup", label: "备份" },
  { id: "about", label: "关于" },
];

export function SettingsModal({
  check,
  status,
  busy,
  keepAwake,
  run,
  onStart,
  onStop,
  onChanged,
  onModelChange,
  onClose,
}: {
  check: EnvCheck | null;
  status: KernelStatus | null;
  busy: boolean;
  keepAwake: boolean;
  run: Runner;
  onStart: () => Promise<void>;
  onStop: () => Promise<void>;
  onChanged: () => Promise<void> | void;
  onModelChange: () => void;
  onClose: () => void;
}) {
  const [ak, setAk] = useState("");
  const [sk, setSk] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [caps, setCaps] = useState<Caps | null>(null);
  const [capsTick, setCapsTick] = useState(0);
  const [cred, setCred] = useState<CredStatus | null>(null);
  const [editing, setEditing] = useState(false);
  const [upgrading, setUpgrading] = useState(false);
  const [updLog, setUpdLog] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("kernel");

  async function upgradeKernel() {
    setUpgrading(true);
    setUpdLog(null);
    try {
      setUpdLog(await invoke<string>("kernel_upgrade"));
    } catch (e) {
      setUpdLog(String(e));
    }
    setUpgrading(false);
    await onChanged();
  }

  useEffect(() => {
    invoke<CredStatus>("credentials_status")
      .then(setCred)
      .catch(() => setCred(null));
  }, [check]);

  const dir = check?.projectDir ?? null;
  useEffect(() => {
    if (!status?.healthy) {
      setCaps(null);
      return;
    }
    Promise.all([skills.list(dir), skills.system(dir), mcp.list(dir)])
      .then(([local, sys, servers]) => setCaps({ local, sys: sys.skills, servers }))
      .catch(() => setCaps(null));
  }, [status?.healthy, dir, capsTick]);

  async function saveCreds() {
    if (!ak.trim() || !sk.trim()) {
      setNote("AK / SK 都不能为空");
      return;
    }
    const ok = await run(async () => {
      await invoke("credentials_save", { ak: ak.trim(), sk: sk.trim() });
      return true;
    });
    if (ok) {
      setNote("已保存");
      setAk("");
      setSk("");
      setEditing(false);
      await onChanged();
    }
  }

  return (
    <div className="modal" onClick={onClose}>
      <div
        className="drag modal-drag"
        data-tauri-drag-region="deep"
        onClick={(e) => e.stopPropagation()}
      />
      <div className="panel settings" onClick={(e) => e.stopPropagation()}>
        <nav className="tabs" data-tauri-drag-region="deep">
          {TABS.map((t) => (
            <button key={t.id} className={tab === t.id ? "on" : ""} onClick={() => setTab(t.id)}>
              {t.label}
            </button>
          ))}
        </nav>

        <div className="pane">
          <header data-tauri-drag-region="deep">
            <h2>{TABS.find((t) => t.id === tab)?.label}</h2>
            <button className="ico-btn" onClick={onClose} title="关闭" aria-label="关闭设置">
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path
                  d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          </header>

          {tab === "kernel" && (
            <>
              <p className="hint">
                {status?.healthy
                  ? `在线 · 端口 ${status.port} · 版本 ${status.version}`
                  : status?.running
                    ? "启动中"
                    : "未运行"}
              </p>
              <div className="row">
                <button onClick={onStart} disabled={busy || !!status?.healthy}>
                  启动
                </button>
                <button onClick={onStop} disabled={busy || !status?.running}>
                  停止
                </button>
                <button onClick={upgradeKernel} disabled={busy || upgrading || !check?.kernelInstalled}>
                  {upgrading ? "更新中…" : "更新内核"}
                </button>
              </div>
              {updLog && <pre className="detail">{updLog}</pre>}
              {status?.detail && <pre className="detail">{status.detail}</pre>}
              <label className="awake">
                <input
                  type="checkbox"
                  checked={keepAwake}
                  onChange={async (e) => {
                    const on = e.target.checked;
                    if (await run(() => invoke("settings_save", { next: { keepAwake: on } }))) {
                      await onChanged();
                    }
                  }}
                />
                任务运行时阻止电脑休眠
              </label>
              <label className="awake">
                <input
                  type="checkbox"
                  checked={!!check?.closeToTray}
                  onChange={async (e) => {
                    const on = e.target.checked;
                    if (await run(() => invoke("settings_save", { next: { closeToTray: on } }))) {
                      await onChanged();
                    }
                  }}
                />
                关闭时最小化到托盘
              </label>
            </>
          )}

          {tab === "mcp" && (
            <McpSettings
              healthy={!!status?.healthy}
              onRestart={async () => {
                await onStop();
                await onStart();
              }}
            />
          )}

          {tab === "model" && (
            <ModelSettings
              dir={dir}
              healthy={!!status?.healthy}
              port={status?.port ?? null}
              onModelChange={onModelChange}
              onRestart={async () => {
                await onStop();
                await onStart();
              }}
            />
          )}

          {tab === "cred" && (
            <>
              {cred?.akMask && !editing ? (
                <>
                  <p className="hint">
                    已配置 · AK <span className="mask">{cred.akMask}</span> · SK{" "}
                    <span className="mask">••••••••••••</span>
                  </p>
                  <div className="row">
                    <button onClick={() => setEditing(true)}>更换</button>
                  </div>
                </>
              ) : (
                <>
                  <input
                    value={ak}
                    onChange={(e) => setAk(e.target.value)}
                    placeholder="CODEARTS_CLI_AK"
                    spellCheck={false}
                  />
                  <input
                    value={sk}
                    onChange={(e) => setSk(e.target.value)}
                    placeholder="CODEARTS_CLI_SK"
                    type="password"
                  />
                  <div className="row">
                    <button className="primary" onClick={saveCreds} disabled={busy}>
                      保存
                    </button>
                    {cred?.akMask && (
                      <button
                        onClick={() => {
                          setEditing(false);
                          setAk("");
                          setSk("");
                          setNote(null);
                        }}
                      >
                        取消
                      </button>
                    )}
                  </div>
                </>
              )}
              {note && <p className="hint">{note}</p>}
            </>
          )}

          {tab === "caps" && (
            <>
              {!status?.healthy ? (
                <p className="hint">内核未运行，读不到清单</p>
              ) : !caps ? (
                <p className="hint">清单获取失败</p>
              ) : (
                <>
                  <p className="hint">
                    本地技能 {caps.local.length} 个 · 内置技能 {caps.sys.length} 个 · MCP 服务器{" "}
                    {Object.keys(caps.servers).length} 个 · 当前工作区{" "}
                    {dir ? dir.split(/[\\/]+/).pop() : "未选择"}
                  </p>
                  <ul className="cap">
                    {caps.local.map((s) => (
                      <li key={s.name}>
                        <b>{s.name}</b>
                        <span>{s.description}</span>
                      </li>
                    ))}
                    {caps.sys.map((s) => (
                      <li key={s.name}>
                        <b>{s.name}</b>
                        <span>
                          {s.open === false ? "未启用 · " : ""}
                          {s.description}
                        </span>
                      </li>
                    ))}
                    {Object.entries(caps.servers).map(([n, v]) => (
                      <li key={n}>
                        <b>{n}</b>
                        <span>{typeof v === "string" ? v : (v.error ?? v.status ?? "已注册")}</span>
                      </li>
                    ))}
                    {!caps.local.length && !caps.sys.length && !Object.keys(caps.servers).length && (
                      <li>内核未报告任何技能或 MCP 服务器</li>
                    )}
                  </ul>
                </>
              )}
              <SkillManager
                dir={dir}
                healthy={!!status?.healthy}
                onChanged={() => setCapsTick((t) => t + 1)}
              />
            </>
          )}

          {tab === "theme" && <Appearance />}

          {tab === "notify" && <NotifySettings />}

          {tab === "backup" && (
            <BackupSettings
              running={!!status?.healthy}
              onChanged={onChanged}
              onModelChange={onModelChange}
              onRestart={async () => {
                await onStop();
                await onStart();
              }}
            />
          )}

          {tab === "about" && <About check={check} status={status} />}
        </div>
      </div>
    </div>
  );
}
