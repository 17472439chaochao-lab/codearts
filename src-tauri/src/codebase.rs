use std::path::PathBuf;
use serde::{Deserialize, Serialize};

use crate::error::{Error, MsgExt, Result};
use crate::stats::{prepare_cmd, strip_ansi};

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct CodebaseStatus {
    pub indexed: bool,
    pub message: String,
    pub raw: String,
}

#[tauri::command]
pub async fn codebase_status(
    app: tauri::AppHandle,
    project: Option<String>,
) -> Result<CodebaseStatus> {
    let proj_dir = project.as_ref().filter(|s| !s.is_empty()).map(PathBuf::from);
    let mut local_info = String::new();
    let mut has_local_index = false;

    // 1. 优先探测当前项目工作区本地的 .codeartsdoer/.codebase 实体快照
    if let Some(p) = &proj_dir {
        let codebase_dir = p.join(".codeartsdoer/.codebase");
        let state_file = codebase_dir.join("upload_state.json");
        let db_file = codebase_dir.join("file-index.db");
        if state_file.is_file() {
            if let Ok(content) = std::fs::read_to_string(&state_file) {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&content) {
                    if let Some(id) = v
                        .get("codebaseId")
                        .and_then(|x| x.as_str())
                        .filter(|s| !s.is_empty())
                    {
                        has_local_index = true;
                        let branch = v.get("branch").and_then(|x| x.as_str()).unwrap_or("main");
                        let task_id = v.get("taskId").and_then(|x| x.as_str()).unwrap_or("-");
                        local_info =
                            format!("代码库ID: {id}\n分支: {branch}\n任务ID: {task_id}");
                    }
                }
            }
        } else if db_file.is_file() {
            has_local_index = true;
            local_info = "本地已生成 file-index.db 代码语义索引快照".to_string();
        }
    }

    // 2. 调用内核 CLI 查询详细报告 (过滤终端 ANSI 颜色转义码)
    let (mut cmd, bin, _, _) = prepare_cmd(&app)?;
    if let Some(p) = project.as_ref().filter(|s| !s.is_empty()) {
        cmd.current_dir(p);
    }
    cmd.arg("codebase").arg("--detail");

    let out = cmd
        .output()
        .await
        .msg(format!("无法执行 {} codebase --detail", bin.display()))?;

    let stdout = strip_ansi(&String::from_utf8_lossy(&out.stdout))
        .trim()
        .to_string();
    let stderr = strip_ansi(&String::from_utf8_lossy(&out.stderr))
        .trim()
        .to_string();
    let cli_text = if !stdout.is_empty() { stdout } else { stderr };

    let cli_says_unindexed = cli_text.contains("未创建索引") || cli_text.contains("未索引");
    let indexed = if cli_says_unindexed {
        false
    } else if has_local_index {
        true
    } else if !cli_text.is_empty() && out.status.success() {
        true
    } else {
        false
    };

    let raw = if !cli_text.is_empty() && !local_info.is_empty() {
        format!("{cli_text}\n\n[本地快照索引]\n{local_info}")
    } else if !cli_text.is_empty() {
        cli_text
    } else if !local_info.is_empty() {
        format!("代码库索引已就绪 (本地快照已同步)\n\n[本地快照索引]\n{local_info}")
    } else {
        "当前工作区尚未建立代码库索引".to_string()
    };

    Ok(CodebaseStatus {
        indexed,
        message: if indexed {
            "代码库索引已就绪".to_string()
        } else {
            "当前工作区尚未建立代码库索引".to_string()
        },
        raw,
    })
}

#[tauri::command]
pub async fn codebase_action(
    app: tauri::AppHandle,
    action: String,
    project: Option<String>,
) -> Result<String> {
    let (mut cmd, bin, _, _) = prepare_cmd(&app)?;
    if let Some(p) = project.as_ref().filter(|s| !s.is_empty()) {
        cmd.current_dir(p);
    }

    let flag = match action.as_str() {
        "init" => "--init",
        "update" => "--update",
        "delete" => "--delete",
        other => return Err(Error::Msg(format!("不支持的 codebase 操作：{other}"))),
    };

    cmd.arg("codebase").arg(flag);

    let out = cmd
        .output()
        .await
        .msg(format!("无法执行 {} codebase {flag}", bin.display()))?;

    let stdout = strip_ansi(&String::from_utf8_lossy(&out.stdout))
        .trim()
        .to_string();
    let stderr = strip_ansi(&String::from_utf8_lossy(&out.stderr))
        .trim()
        .to_string();
    if !out.status.success() && !stderr.is_empty() {
        return Err(Error::Msg(format!("操作失败：{stderr}")));
    }

    // 若执行的是删除索引，同步清理本地工作区的 .codebase 缓存目录以确保状态立即归零
    if action == "delete" {
        if let Some(p) = project.as_ref().filter(|s| !s.is_empty()) {
            let cb_dir = PathBuf::from(p).join(".codeartsdoer/.codebase");
            let _ = std::fs::remove_dir_all(&cb_dir);
        }
    }

    let res = if !stdout.is_empty() && !stderr.is_empty() {
        format!("{stdout} {stderr}")
    } else if !stdout.is_empty() {
        stdout
    } else if !stderr.is_empty() {
        stderr
    } else {
        "操作已执行完成".to_string()
    };
    Ok(res)
}
