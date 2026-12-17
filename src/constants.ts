import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";

export type KernelStatus = {
  running: boolean;
  healthy: boolean;
  port: number | null;
  projectDir: string | null;
  version: string | null;
  detail: string | null;
};

export type Runner = <T>(fn: () => Promise<T>) => Promise<T | null>;

/** 系统标题栏已经沉浸掉了，标题由壳自己画在左上角 */
export const APP_TITLE = "CodeArts CLI Desktop";

/** 标题栏和关于页都要版本号，进程内取一次缓存住 */
let appVersion: Promise<string | null> | null = null;

export function useAppVersion(): string | null {
  const [ver, setVer] = useState<string | null>(null);
  useEffect(() => {
    (appVersion ??= getVersion().catch(() => null)).then(setVer);
  }, []);
  return ver;
}

/** WebView2 的 UA 里带 Windows NT，够分辨平台了，不必再引 plugin-os */
export const IS_WINDOWS = /Windows/.test(navigator.userAgent);

// Windows 没有红绿灯，标题栏自绘元素要让出的 78px 在 CSS 里按这个类名收回来
if (IS_WINDOWS && typeof document !== "undefined") {
  document.documentElement.classList.add("is-win");
}

/** 官方安装命令照抄文档，别自己编；复制按钮只给这一句 */
export const KERNEL_INSTALL_CMD = IS_WINDOWS
  ? "irm https://cnnorth4-cloudide-marketplace.obs.cn-north-4.myhuaweicloud.com/codearts/cli_tui/install_script/install.ps1 | iex"
  : 'sh -c "$(curl -L https://cnnorth4-cloudide-marketplace.obs.cn-north-4.myhuaweicloud.com/codearts/cli_tui/install_script/install.sh)"';

/** 装完还要把 installers 目录放进 PATH，这句留在说明里，不混进复制的命令 */
export const KERNEL_PATH_CMD = IS_WINDOWS
  ? 'set "PATH=%USERPROFILE%\\.codeartsdoer\\installers\\bin;%PATH%"'
  : "export PATH=~/.codeartsdoer/installers:$PATH";

export const KERNEL_REL_PATH = IS_WINDOWS
  ? ".codeartsdoer\\installers\\bin\\codearts.exe"
  : ".codeartsdoer/installers/bin/codearts";

export const CODEARTS_HOME =
  "https://devcloud.cn-north-4.huaweicloud.com/chat?source=dmzntgwlb&sourcead=dmzntgwlb1&invitecode=INV-WlFtHNxrqBi7GE3gwnnFCDvZ89vB13jrYmxiRygSWbS9pJ3Is-NlbupXaiakNsEMo-xUeJn1o1dBEphjpv-EsepU27wNjKe6Jffas1d7m5kMff1drB60Gdc6O0AvnhzHf-18uAiwgjxXzlX3ztvIgg_02RW7bu9kMO03";

export const AKSK_MANAGE = "https://codearts.huaweicloud.com/portal/settings/cli-auth";

/** 上次用的模型/agent/面板状态：内核重启后用户的选择要自己记住 */
export const MODEL_KEY = "codearts.model";
export const AGENT_KEY = "codearts.agent";
export const FILES_KEY = "codearts.filesPanel";
