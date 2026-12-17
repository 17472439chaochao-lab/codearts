use crate::error::{Error, MsgExt, Result};
use crate::settings::Settings;
use crate::stats::prepare_cmd;

fn get_config_lsp_status(home: &std::path::Path) -> Option<bool> {
    let p = home.join(".codeartsdoer/codearts_cli.json");
    if let Ok(text) = std::fs::read_to_string(&p) {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
            if let Some(lsp) = v.get("lsp") {
                if lsp.is_boolean() {
                    return lsp.as_bool();
                } else if lsp.is_object() {
                    return Some(true);
                }
            }
        }
    }
    None
}

fn set_config_lsp_status(home: &std::path::Path, enable: bool) -> Result<()> {
    let configs = [
        home.join(".codeartsdoer/codearts_cli.json"),
        home.join(".codeartsdoer/codeagent.jsonc"),
        home.join(".codeartsdoer/codeagent.json"),
    ];
    for p in configs {
        if p.is_file() {
            if let Ok(text) = std::fs::read_to_string(&p) {
                if let Ok(mut v) = serde_json::from_str::<serde_json::Value>(&text) {
                    if let Some(obj) = v.as_object_mut() {
                        if enable {
                            obj.insert("lsp".to_string(), serde_json::json!({}));
                        } else {
                            obj.insert("lsp".to_string(), serde_json::Value::Bool(false));
                        }
                        if let Ok(pretty) = serde_json::to_string_pretty(&v) {
                            let _ = std::fs::write(&p, pretty);
                        }
                    }
                }
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn lsp_status(app: tauri::AppHandle) -> Result<bool> {
    let home = Settings::load(&app)?.kernel_home();
    if let Some(st) = get_config_lsp_status(&home) {
        return Ok(st);
    }

    let (mut cmd, bin, _, _) = prepare_cmd(&app)?;
    cmd.arg("lsp-toggle").arg("status");

    let out = cmd
        .output()
        .await
        .msg(format!("无法执行 {} lsp-toggle status", bin.display()))?;

    let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let enabled = text.contains("开启") || text.to_lowercase().contains("enable");
    Ok(enabled)
}

#[tauri::command]
pub async fn lsp_toggle(app: tauri::AppHandle, enable: bool) -> Result<bool> {
    let home = Settings::load(&app)?.kernel_home();
    let _ = set_config_lsp_status(&home, enable);

    let (mut cmd, _, _, _) = prepare_cmd(&app)?;
    cmd.arg("lsp-toggle")
        .arg(if enable { "enable" } else { "disable" });

    // 触发 CLI 内部可能需要的额外生命周期或环境同步
    let _ = cmd.output().await;

    lsp_status(app).await
}

#[tauri::command]
pub async fn session_native_export(
    app: tauri::AppHandle,
    session_id: String,
    path: String,
) -> Result<String> {
    let (mut cmd, bin, _, _) = prepare_cmd(&app)?;
    cmd.arg("export").arg(&session_id);

    let out = cmd
        .output()
        .await
        .msg(format!("无法执行 {} export", bin.display()))?;

    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(Error::Msg(format!("导出原生会话失败：{err}")));
    }

    let json_text = String::from_utf8_lossy(&out.stdout).to_string();
    std::fs::write(&path, &json_text).msg(format!("写入文件失败：{path}"))?;
    Ok(path)
}

#[tauri::command]
pub async fn session_native_import(app: tauri::AppHandle, path: String) -> Result<String> {
    let (mut cmd, bin, _, _) = prepare_cmd(&app)?;
    cmd.arg("import").arg(&path);

    let out = cmd
        .output()
        .await
        .msg(format!("无法执行 {} import", bin.display()))?;

    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(Error::Msg(format!("导入原生会话失败：{err}")));
    }

    let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
    Ok(text)
}
