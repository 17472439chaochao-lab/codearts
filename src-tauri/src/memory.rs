use std::path::{Component, Path, PathBuf};
use serde::{Deserialize, Serialize};

use crate::error::{Error, MsgExt, Result};
use crate::settings::Settings;
use crate::stats::prepare_cmd;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct MemoryConfig {
    pub status: bool,
    pub enable_dream: bool,
    pub dream_min_hours: Option<u64>,
    pub dream_min_sessions: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct MemoryFileItem {
    pub name: String,
    pub path: String,
    pub size: u64,
}

fn get_project_memory_dir(home: &Path, project_dir: &str) -> PathBuf {
    let sanitized = project_dir.replace(['/', '\\', ':'], "-");
    home.join(".codeartsdoer").join("memory").join(sanitized)
}

fn safe_memory_target(dir: &Path, filename: &str) -> Result<PathBuf> {
    let mut comps = Path::new(filename).components();
    match (comps.next(), comps.next()) {
        (Some(Component::Normal(_)), None) => Ok(dir.join(filename)),
        _ => Err(Error::Msg("非法文件路径".into())),
    }
}

#[tauri::command]
pub async fn memory_status(app: tauri::AppHandle) -> Result<MemoryConfig> {
    let settings = Settings::load(&app)?;
    let home = settings.kernel_home();
    let path = home.join(".codeartsdoer/memory/status.json");

    if path.is_file() {
        if let Ok(text) = std::fs::read_to_string(&path) {
            if let Ok(cfg) = serde_json::from_str::<MemoryConfig>(&text) {
                return Ok(cfg);
            }
        }
    }

    Ok(MemoryConfig {
        status: true,
        enable_dream: true,
        ..Default::default()
    })
}

#[tauri::command]
pub async fn memory_toggle(app: tauri::AppHandle, enable: bool) -> Result<bool> {
    let (mut cmd, _bin, _, _) = prepare_cmd(&app)?;
    cmd.arg("memory")
        .arg(if enable { "--enable" } else { "--disable" });

    let _ = cmd.output().await;

    let settings = Settings::load(&app)?;
    let home = settings.kernel_home();
    let path = home.join(".codeartsdoer/memory/status.json");

    if path.is_file() {
        if let Ok(text) = std::fs::read_to_string(&path) {
            if let Ok(mut v) = serde_json::from_str::<serde_json::Value>(&text) {
                if let Some(obj) = v.as_object_mut() {
                    obj.insert("status".to_string(), serde_json::Value::Bool(enable));
                    let _ = std::fs::write(&path, serde_json::to_string_pretty(&v).unwrap_or_default());
                }
            }
        }
    }

    Ok(enable)
}

#[tauri::command]
pub async fn memory_list_files(
    app: tauri::AppHandle,
    project: Option<String>,
) -> Result<Vec<MemoryFileItem>> {
    let settings = Settings::load(&app)?;
    let home = settings.kernel_home();
    let cur_project = project
        .or_else(|| settings.project_dir().ok().map(|p| p.display().to_string()))
        .unwrap_or_default();

    if cur_project.is_empty() {
        return Ok(vec![]);
    }

    let dir = get_project_memory_dir(&home, &cur_project);
    if !dir.is_dir() {
        return Ok(vec![]);
    }

    let mut files = vec![];
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_file() && p.extension().is_some_and(|ext| ext == "md") {
                let name = entry.file_name().to_string_lossy().to_string();
                let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
                files.push(MemoryFileItem {
                    name,
                    path: p.display().to_string(),
                    size,
                });
            }
        }
    }

    files.sort_by(|a, b| {
        if a.name == "MEMORY.md" {
            std::cmp::Ordering::Less
        } else if b.name == "MEMORY.md" {
            std::cmp::Ordering::Greater
        } else {
            a.name.cmp(&b.name)
        }
    });

    Ok(files)
}

#[tauri::command]
pub async fn memory_read_file(
    app: tauri::AppHandle,
    project: Option<String>,
    filename: String,
) -> Result<String> {
    let settings = Settings::load(&app)?;
    let home = settings.kernel_home();
    let cur_project = project
        .or_else(|| settings.project_dir().ok().map(|p| p.display().to_string()))
        .unwrap_or_default();

    let dir = get_project_memory_dir(&home, &cur_project);
    let target = safe_memory_target(&dir, &filename)?;

    let text = std::fs::read_to_string(&target)
        .msg(format!("无法读取记忆文件：{}", target.display()))?;
    Ok(text)
}

#[tauri::command]
pub async fn memory_save_file(
    app: tauri::AppHandle,
    project: Option<String>,
    filename: String,
    content: String,
) -> Result<()> {
    let settings = Settings::load(&app)?;
    let home = settings.kernel_home();
    let cur_project = project
        .or_else(|| settings.project_dir().ok().map(|p| p.display().to_string()))
        .unwrap_or_default();

    let dir = get_project_memory_dir(&home, &cur_project);
    std::fs::create_dir_all(&dir)?;
    let target = safe_memory_target(&dir, &filename)?;

    std::fs::write(&target, content)
        .msg(format!("无法保存记忆文件：{}", target.display()))?;
    Ok(())
}
