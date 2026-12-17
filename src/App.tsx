import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import Chat from "./Chat";
import { SettingsModal } from "./components/settings/SettingsModal";
import { SetupWizard } from "./components/settings/SetupWizard";
import {
  APP_TITLE,
  IS_WINDOWS,
  useAppVersion,
  type KernelStatus,
  type Runner,
} from "./constants";
import { checkinApi, type EnvCheck } from "./kernelApi";
import "./App.css";

export { APP_TITLE, IS_WINDOWS, useAppVersion, type KernelStatus };

export default function App() {
  const [check, setCheck] = useState<EnvCheck | null>(null);
  const [status, setStatus] = useState<KernelStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  // 改完第三方模型后让 Chat 重拉一次 /provider：免重启的同步不改端口，靠这个计数触发
  const [provTick, setProvTick] = useState(0);
  // 进工作区要拉起内核，这几秒界面不能操作；进度卡告诉用户在干什么（切工作区已经不重启了）
  const [switching, setSwitching] = useState<{
    dir: string;
    title: string;
    stage: string;
  } | null>(null);
  // 检测页每次启动都要看一眼，全绿了才由用户点"进入"；不持久化，重启回到这里
  const [entered, setEntered] = useState(false);

  const refresh = useCallback(
    () =>
      invoke<EnvCheck>("env_check")
        .then(setCheck)
        .catch((e) => setError(String(e))),
    [],
  );

  useEffect(() => {
    refresh();
    invoke<KernelStatus>("kernel_status").then(setStatus).catch(() => {});
    void checkinApi.autoCheck().catch(() => {});
    const s = listen<KernelStatus>("kernel-status", (e) => setStatus(e.payload));
    return () => {
      s.then((f) => f());
    };
  }, [refresh]);

  const run: Runner = async (fn) => {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError(String(e));
      return null;
    } finally {
      setBusy(false);
    }
  };

  const start = () =>
    run(() => invoke<KernelStatus>("kernel_start")).then((s) => {
      if (s) setStatus(s);
    });
  const stop = () =>
    run(() => invoke<KernelStatus>("kernel_stop")).then((s) => {
      if (s) setStatus(s);
    });

  /** 内核在一个进程里按目录分实例，实例随第一次请求懒起。
   *  切区只改界面当前目录，后台会话照旧在原来的实例里跑，不再重启内核。 */
  const applyDir = (dir: string, list: string[]) => {
    void run(async () => {
      await invoke("settings_save", { next: { projectDir: dir, projects: list } });
      await refresh();
    });
  };

  const switchDir = (dir: string) =>
    applyDir(
      dir,
      [dir, ...(check?.projects ?? []).filter((x) => x !== dir)],
    );

  const addDir = async () => {
    const dir = await open({ directory: true, defaultPath: check?.projectDir ?? undefined });
    if (typeof dir === "string") switchDir(dir);
  };

  const dropDir = (dir: string) => {
    const rest = (check?.projects ?? []).filter((x) => x !== dir);
    if (dir !== check?.projectDir) {
      void run(async () => {
        await invoke("settings_save", { next: { projects: rest } });
        await refresh();
      });
      return;
    }
    if (rest.length) {
      applyDir(rest[0], rest);
      return;
    }
    void run(async () => {
      await invoke("settings_save", { next: { projects: [], projectDir: "" } });
      await refresh();
    });
  };

  const ready = !!(
    check?.kernelInstalled &&
    check?.hasCredentials &&
    check?.projectDir
  );

  useEffect(() => {
    if (!ready) setEntered(false);
  }, [ready]);

  const enterWorkspace = () => {
    setEntered(true);
    if (status?.healthy) return;
    setSwitching({
      dir: check?.projectDir ?? "",
      title: "正在启动内核…",
      stage: "首次启动需要几秒，就绪后自动接入",
    });
    void run(() => invoke<KernelStatus>("kernel_start"))
      .then((s) => {
        if (s) setStatus(s);
      })
      .finally(() => setSwitching(null));
  };

  return (
    <div className="shell">
      {ready && entered ? (
        <Chat
          projectDir={check!.projectDir!}
          projects={check!.projects}
          status={status}
          busy={busy}
          keepAwake={check!.keepAwake}
          onStart={start}
          onStop={stop}
          onAddDir={addDir}
          onSwitchDir={switchDir}
          onDropDir={dropDir}
          provTick={provTick}
          onOpenSettings={() => setShowSettings(true)}
        />
      ) : (
        <SetupWizard
          check={check}
          busy={busy}
          run={run}
          onDone={refresh}
          onError={setError}
          onEnter={enterWorkspace}
        />
      )}

      {showSettings && (
        <SettingsModal
          check={check}
          status={status}
          busy={busy}
          keepAwake={!!check?.keepAwake}
          run={run}
          onStart={start}
          onStop={stop}
          onChanged={refresh}
          onModelChange={() => setProvTick((t) => t + 1)}
          onClose={() => setShowSettings(false)}
        />
      )}

      {switching && (
        <div className="switchmask">
          <div className="switchcard" role="status" aria-live="polite">
            <b>{switching.title}</b>
            <span className="swdir" title={switching.dir}>
              {switching.dir}
            </span>
            <div className="switchtrack" aria-hidden="true">
              <i />
            </div>
            <p className="hint">{switching.stage}</p>
          </div>
        </div>
      )}

      {error && <pre className="error floater">{error}</pre>}
    </div>
  );
}
