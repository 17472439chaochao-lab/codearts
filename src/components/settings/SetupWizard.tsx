import { useEffect, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  AKSK_MANAGE,
  APP_TITLE,
  CODEARTS_HOME,
  IS_WINDOWS,
  KERNEL_INSTALL_CMD,
  KERNEL_PATH_CMD,
  KERNEL_REL_PATH,
  useAppVersion,
  type Runner,
} from "../../constants";
import type { EnvCheck } from "../../kernelApi";

/** 启动检测页：内核 → 凭据 → 项目目录，三项全绿才给"进入工作区" */
export function SetupWizard({
  check,
  busy,
  run,
  onDone,
  onError,
  onEnter,
}: {
  check: EnvCheck | null;
  busy: boolean;
  run: Runner;
  onDone: () => Promise<void> | void;
  onError: (e: string) => void;
  onEnter: () => void;
}) {
  const [ak, setAk] = useState("");
  const [sk, setSk] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const ver = useAppVersion();
  const allOk = !!(
    check?.kernelInstalled &&
    check?.hasCredentials &&
    check?.projectDir
  );

  async function saveCreds() {
    if (!ak.trim() || !sk.trim()) {
      onError("AK / SK 都不能为空");
      return;
    }
    // credentials_save 返回 ()，invoke 解析为 null，不能当 boolean
    const ok = await run(async () => {
      await invoke("credentials_save", { ak: ak.trim(), sk: sk.trim() });
      return true;
    });
    if (ok) {
      setNote("已保存");
      await onDone();
    }
  }

  async function pickProject() {
    const dir = await open({ directory: true, defaultPath: check?.projectDir ?? undefined });
    if (typeof dir !== "string") return;
    if (await run(() => invoke("settings_save", { next: { projectDir: dir } }))) await onDone();
  }

  return (
    <div className="setup">
      <div className="setup-inner" data-tauri-drag-region="deep">
        {/* 标题栏沉浸后的拖拽把手，红绿灯压在这条带子上 */}
        <div className="drag" data-tauri-drag-region="deep">
          <span className="wtitle">{APP_TITLE}</span>
          {ver ? <span className="wver">{ver}</span> : null}
        </div>
        <h1>欢迎使用 {APP_TITLE}</h1>
        <p className="hint">
          驱动本机已安装的码道 CLI（<code>codearts serve</code>）。
        </p>
        <div className="setup-links">
          <button onClick={() => void openUrl(CODEARTS_HOME).catch((e) => console.error("打开官网失败", e))}>
            CodeArts 官网
          </button>
          <button onClick={() => void openUrl(AKSK_MANAGE).catch((e) => console.error("打开 AK/SK 管理失败", e))}>
            AK/SK 管理
          </button>
        </div>

        <Step done={!!check?.kernelInstalled} n={1} title="检测码道 CLI">
          {check?.kernelInstalled ? (
            <p className="path small">{check.kernelBin}</p>
          ) : (
            <>
              <p className="hint">
                没有在 <code>{`${check?.kernelHome ?? "~"}${IS_WINDOWS ? "\\" : "/"}${KERNEL_REL_PATH}`}</code> 找到内核。
                请在{IS_WINDOWS ? " PowerShell" : "终端"}执行官方安装命令：
              </p>
              <CopyLine text={KERNEL_INSTALL_CMD} onError={onError} />
              <p className="hint">
                {IS_WINDOWS
                  ? <>装完在当前 PowerShell 执行 <code>{KERNEL_PATH_CMD}</code>（或把它加进系统 PATH），再点重新检测。</>
                  : <>装完把 <code>{KERNEL_PATH_CMD}</code> 加进 shell 配置，再点重新检测。</>}
              </p>
            </>
          )}
        </Step>

        <Step done={!!check?.hasCredentials} n={2} title="华为云凭据">
          {check?.hasCredentials ? (
            <p className="hint">已配置，启动内核时注入子进程环境。</p>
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
              <button onClick={saveCreds} disabled={busy}>
                保存
              </button>
              {note && <p className="hint">{note}</p>}
            </>
          )}
        </Step>

        <Step done={!!check?.projectDir} n={3} title="当前工作区">
          {check?.projectDir ? (
            <p className="path small">{check.projectDir}</p>
          ) : (
            <button onClick={pickProject} disabled={busy}>
              选择目录
            </button>
          )}
        </Step>

        <div className="setup-foot">
          <span className="hint">内核 HOME：{check?.kernelHome ?? "检测中…"}</span>
          <div className="row">
            <button onClick={() => void onDone()} disabled={busy}>
              重新检测
            </button>
            {allOk && (
              <button className="primary" onClick={onEnter} disabled={busy}>
                进入工作区
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function Step({
  done,
  n,
  title,
  children,
}: {
  done: boolean;
  n: number;
  title: string;
  children: ReactNode;
}) {
  return (
    <div className={`step ${done ? "ok" : ""}`}>
      <span className="badge">
        {done ? (
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path
              d="M3.6 8.3l3 3 5.8-6.4"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        ) : (
          n
        )}
      </span>
      <div className="grow">
        <h3>{`${n} · ${title}`}</h3>
        {children}
      </div>
    </div>
  );
}

/** 一行命令 + 复制按钮，让用户不用手抄长 URL */
function CopyLine({ text, onError }: { text: string; onError: (e: string) => void }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timer.current != null) window.clearTimeout(timer.current);
    };
  }, []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      if (timer.current != null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 2000);
    } catch (e) {
      onError(`复制失败，请手动选中命令：${e}`);
    }
  }

  return (
    <div className="cmdline" data-tauri-drag-region="false">
      <code>{text}</code>
      <button
        className={`ico-btn ${copied ? "ok" : ""}`}
        onClick={copy}
        title={copied ? "已复制" : "复制"}
        aria-label="复制这条命令"
      >
        {copied ? (
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path
              d="M4 12.5l5 5L20 6.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        ) : (
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect
              x="9"
              y="9"
              width="13"
              height="13"
              rx="2"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            />
            <path
              d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        )}
      </button>
    </div>
  );
}
