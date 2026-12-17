import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { kernelBusy, reloadInstance } from "../../kernelApi";

type ManagedSkill = {
  name: string;
  /** 原样回显的来源，如 foo/bar/skills/x@v1 */
  source: string;
  installedAt: number;
  updatedAt: number;
};

type ManagedView = {
  project: ManagedSkill[];
  user: ManagedSkill[];
  projectRoot: string;
  userRoot: string;
};

type SkillReport = {
  installed: string[];
  conflicts: string[];
  invalid: string[];
  removed: string[];
  root: string;
  message: string;
};

/**
 * 技能安装：Rust 侧抓 GitHub 压缩包、校验 SKILL.md、写进内核的技能目录。
 * 作用域只有"当前工作区 / 用户级"，目录一律由 Settings 推导，前端传不进来。
 * 写完文件内核还不认，得让实例重载一次（见 kernelApi.reloadInstance）。
 */
export function SkillManager({
  dir,
  healthy,
  onChanged,
}: {
  dir: string | null;
  healthy: boolean;
  onChanged: () => void;
}) {
  const [src, setSrc] = useState("");
  const [view, setView] = useState<ManagedView | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [working, setWorking] = useState(false);

  const reload = useCallback(
    () =>
      invoke<ManagedView>("skills_managed")
        .then(setView)
        .catch(() => setView(null)),
    [],
  );

  useEffect(() => {
    void reload();
  }, [reload]);

  /** 空闲才自动重载：实例重载会清掉实例状态，正在出活时点会把这轮消息弄丢 */
  async function syncKernel(quiet: boolean, done?: string) {
    if (!healthy || !dir) {
      setStale(false);
      if (!quiet) setNote(done ?? "内核没在跑；技能文件已经落盘，下次启动内核就会装载");
      return;
    }
    try {
      if (!quiet && (await kernelBusy(dir))) {
        setStale(true);
        setNote(`${done ? done + "；" : ""}有会话正在出活，先等它空闲再点「重载内核」`);
        return;
      }
      await reloadInstance(dir);
      setStale(false);
      await new Promise((r) => setTimeout(r, 600));
      onChanged();
    } catch (e) {
      setStale(true);
      setNote(`${done ? done + "；" : ""}内核重载失败：${String(e)}`);
    }
  }

  async function call(cmd: string, args: Record<string, string>) {
    setWorking(true);
    setNote(null);
    let done = "";
    let ok = false;
    try {
      const r = await invoke<SkillReport>(cmd, args);
      setNote(r.message);
      done = r.message;
      ok = true;
    } catch (e) {
      setNote(String(e));
    }
    await reload();
    setWorking(false);
    if (ok) await syncKernel(false, done);
  }

  const rows: { skill: ManagedSkill; scope: "project" | "user" }[] = [
    ...(view?.project ?? []).map((skill) => ({ skill, scope: "project" as const })),
    ...(view?.user ?? []).map((skill) => ({ skill, scope: "user" as const })),
  ];

  return (
    <>
      <h3>从 GitHub 装技能</h3>
      <div className="row">
        <input
          value={src}
          onChange={(e) => setSrc(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && src.trim() && !working) {
              void call("skill_install_github", { source: src.trim() });
            }
          }}
          placeholder="owner/repo、owner/repo/skills/名称@tag，也可以直接粘仓库链接"
          spellCheck={false}
        />
        <button
          className="primary"
          disabled={working || !src.trim()}
          onClick={() => void call("skill_install_github", { source: src.trim() })}
        >
          {working ? "处理中…" : "安装"}
        </button>
        {stale && (
          <button onClick={() => void syncKernel(false)} disabled={working}>
            重载内核
          </button>
        )}
      </div>
      {note && <p className="hint">{note}</p>}
      {rows.length > 0 && (
        <ul className="cap managed">
          {rows.map(({ skill, scope: s }) => (
            <li key={`${s}:${skill.name}`}>
              <b>{skill.name}</b>
              <span title={skill.source}>
                {s === "project" ? "当前工作区 · " : ""}
                {skill.source}
              </span>
              <button
                className="ico-btn"
                disabled={working}
                title="按安装时记录的来源重新拉一次"
                aria-label={`更新 ${skill.name}`}
                onClick={() => void call("skill_update_github", { name: skill.name, scope: s })}
              >
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path
                    d="M13 8a5 5 0 1 1-1.5-3.6M13 2.6V6h-3.4"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
              <button
                className="ico-btn"
                disabled={working}
                title="卸载：只删这份清单里记着的那一个目录"
                aria-label={`卸载 ${skill.name}`}
                onClick={() => void call("skill_uninstall", { name: skill.name, scope: s })}
              >
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path
                    d="M3.4 4.8h9.2M6.3 4.8V3.3h3.4v1.5M4.9 4.8l.5 7.9h5.2l.5-7.9M6.7 6.9v3.7M9.3 6.9v3.7"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
