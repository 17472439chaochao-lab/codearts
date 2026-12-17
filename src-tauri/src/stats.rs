use std::path::PathBuf;
use tokio::process::Command;
use serde::{Deserialize, Serialize};

use crate::error::{Error, MsgExt, Result};
use crate::secrets;
use crate::settings::Settings;
use crate::trust;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct OverviewStats {
    pub sessions: u64,
    pub messages: u64,
    pub days: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct CostTokensStats {
    pub total_cost: String,
    pub avg_cost_per_day: String,
    pub avg_tokens_per_session: String,
    pub median_tokens_per_session: String,
    pub input_tokens: String,
    pub output_tokens: String,
    pub cache_read: String,
    pub cache_write: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ToolUsageItem {
    pub tool: String,
    pub count: u64,
    pub percent: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ModelUsageItem {
    pub model: String,
    pub messages: u64,
    pub input_tokens: String,
    pub output_tokens: String,
    pub cache_read: String,
    pub cache_write: String,
    pub cost: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct StatsReport {
    pub overview: OverviewStats,
    pub cost_tokens: CostTokensStats,
    pub tool_usage: Vec<ToolUsageItem>,
    pub model_usage: Vec<ModelUsageItem>,
    pub raw: String,
    pub cached_at: Option<u64>,
    pub from_db: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CachedStatsItem {
    pub report: StatsReport,
    pub timestamp: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct StatsDatabase {
    pub entries: std::collections::HashMap<String, CachedStatsItem>,
}

fn get_stats_db_path(home: &std::path::Path) -> PathBuf {
    home.join(".codeartsdoer/stats_db.json")
}

fn load_stats_db(home: &std::path::Path) -> StatsDatabase {
    let p = get_stats_db_path(home);
    if let Ok(text) = std::fs::read_to_string(&p) {
        if let Ok(db) = serde_json::from_str::<StatsDatabase>(&text) {
            return db;
        }
    }
    StatsDatabase::default()
}

fn save_stats_db(home: &std::path::Path, db: &StatsDatabase) {
    let p = get_stats_db_path(home);
    if let Some(parent) = p.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string_pretty(db) {
        let _ = std::fs::write(&p, text);
    }
}

pub(crate) fn prepare_cmd(app: &tauri::AppHandle) -> Result<(Command, PathBuf, String, String)> {
    let settings = Settings::load(app)?;
    let bin = settings.kernel_bin()?;
    let home = settings.kernel_home();
    let data_dir = settings.kernel_data_dir();
    let project = settings.project_dir().unwrap_or_else(|_| home.clone());
    let _ = trust::trust_folder(&data_dir, &project);

    let ak = secrets::get(secrets::AK)?.unwrap_or_default();
    let sk = secrets::get(secrets::SK)?.unwrap_or_default();
    let (ak, sk) = if !ak.is_empty() && !sk.is_empty() {
        (ak, sk)
    } else {
        trust::read_cli_env(&home).unwrap_or_default()
    };

    let mut cmd = crate::kernel::spawn_cmd(&bin);
    cmd.current_dir(&project);
    crate::kernel::kernel_env(&mut cmd, &home, &data_dir, &ak, &sk);
    crate::kernel::scenario_env(&mut cmd, &home);

    Ok((cmd, bin, ak, sk))
}

fn parse_u64_field(s: &str) -> u64 {
    s.replace(',', "")
        .trim()
        .parse::<u64>()
        .unwrap_or(0)
}

pub fn parse_stats_output(raw: &str) -> StatsReport {
    let mut report = StatsReport {
        raw: raw.to_string(),
        ..Default::default()
    };

    let mut section = "";
    let mut current_model: Option<ModelUsageItem> = None;

    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.contains("OVERVIEW") {
            section = "OVERVIEW";
            continue;
        } else if trimmed.contains("COST & TOKENS") {
            section = "COST & TOKENS";
            continue;
        } else if trimmed.contains("MODEL USAGE") {
            section = "MODEL USAGE";
            continue;
        } else if trimmed.contains("TOOL USAGE") {
            if let Some(m) = current_model.take() {
                report.model_usage.push(m);
            }
            section = "TOOL USAGE";
            continue;
        }

        // 过滤表格边框
        if trimmed.starts_with('┌') || trimmed.starts_with('└') || trimmed.starts_with('├') || trimmed.is_empty() {
            if section == "MODEL USAGE" && (trimmed.starts_with('├') || trimmed.starts_with('└')) {
                if let Some(m) = current_model.take() {
                    report.model_usage.push(m);
                }
            }
            continue;
        }

        // 清理行内边框竖线
        let cleaned = trimmed.trim_matches('│').trim();
        if cleaned.is_empty() {
            continue;
        }

        match section {
            "OVERVIEW" => {
                if let Some(rest) = cleaned.strip_prefix("Sessions") {
                    report.overview.sessions = parse_u64_field(rest);
                } else if let Some(rest) = cleaned.strip_prefix("Messages") {
                    report.overview.messages = parse_u64_field(rest);
                } else if let Some(rest) = cleaned.strip_prefix("Days") {
                    report.overview.days = parse_u64_field(rest);
                }
            }
            "COST & TOKENS" => {
                if let Some(rest) = cleaned.strip_prefix("Total Cost") {
                    report.cost_tokens.total_cost = rest.trim().to_string();
                } else if let Some(rest) = cleaned.strip_prefix("Avg Cost/Day") {
                    report.cost_tokens.avg_cost_per_day = rest.trim().to_string();
                } else if let Some(rest) = cleaned.strip_prefix("Avg Tokens/Session") {
                    report.cost_tokens.avg_tokens_per_session = rest.trim().to_string();
                } else if let Some(rest) = cleaned.strip_prefix("Median Tokens/Session") {
                    report.cost_tokens.median_tokens_per_session = rest.trim().to_string();
                } else if let Some(rest) = cleaned.strip_prefix("Input") {
                    report.cost_tokens.input_tokens = rest.trim().to_string();
                } else if let Some(rest) = cleaned.strip_prefix("Output") {
                    report.cost_tokens.output_tokens = rest.trim().to_string();
                } else if let Some(rest) = cleaned.strip_prefix("Cache Read") {
                    report.cost_tokens.cache_read = rest.trim().to_string();
                } else if let Some(rest) = cleaned.strip_prefix("Cache Write") {
                    report.cost_tokens.cache_write = rest.trim().to_string();
                }
            }
            "MODEL USAGE" => {
                // 如果包含 provider/model，通常是一行模型名
                if cleaned.contains('/') && !cleaned.contains("Tokens") {
                    if let Some(m) = current_model.take() {
                        report.model_usage.push(m);
                    }
                    current_model = Some(ModelUsageItem {
                        model: cleaned.to_string(),
                        ..Default::default()
                    });
                } else if let Some(ref mut m) = current_model {
                    if let Some(rest) = cleaned.strip_prefix("Messages") {
                        m.messages = parse_u64_field(rest);
                    } else if let Some(rest) = cleaned.strip_prefix("Input Tokens") {
                        m.input_tokens = rest.trim().to_string();
                    } else if let Some(rest) = cleaned.strip_prefix("Output Tokens") {
                        m.output_tokens = rest.trim().to_string();
                    } else if let Some(rest) = cleaned.strip_prefix("Cache Read") {
                        m.cache_read = rest.trim().to_string();
                    } else if let Some(rest) = cleaned.strip_prefix("Cache Write") {
                        m.cache_write = rest.trim().to_string();
                    } else if let Some(rest) = cleaned.strip_prefix("Cost") {
                        m.cost = rest.trim().to_string();
                    }
                }
            }
            "TOOL USAGE" => {
                // 格式形如: "bash               ████████████████████ 6546 (51.7%)"
                let parts: Vec<&str> = cleaned.split_whitespace().collect();
                if parts.len() >= 3 {
                    let tool = parts[0].to_string();
                    let count_str = parts[parts.len() - 2];
                    let pct_str = parts[parts.len() - 1].trim_matches('(').trim_matches(')').trim_matches('%');
                    let count = parse_u64_field(count_str);
                    let percent = pct_str.parse::<f64>().unwrap_or(0.0);
                    report.tool_usage.push(ToolUsageItem {
                        tool,
                        count,
                        percent,
                    });
                }
            }
            _ => {}
        }
    }

    if let Some(m) = current_model {
        report.model_usage.push(m);
    }

    report
}

#[tauri::command]
pub async fn stats_report(
    app: tauri::AppHandle,
    days: Option<u32>,
    project: Option<String>,
    force: Option<bool>,
) -> Result<StatsReport> {
    let settings = Settings::load(&app)?;
    let home = settings.kernel_home();
    let force_refresh = force.unwrap_or(false);

    let key = format!(
        "{}_{}",
        days.unwrap_or(0),
        project.as_deref().unwrap_or("all")
    );

    let mut db = load_stats_db(&home);

    // 如果未要求强制刷新，且本地数据库中存在缓存，直接从数据库秒级返回
    if !force_refresh {
        if let Some(item) = db.entries.get(&key) {
            let mut rep = item.report.clone();
            rep.cached_at = Some(item.timestamp);
            rep.from_db = true;
            return Ok(rep);
        }
    }

    let (mut cmd, bin, _, _) = prepare_cmd(&app)?;
    cmd.arg("stats").arg("--models");

    if let Some(d) = days {
        if d > 0 {
            cmd.arg("--days").arg(d.to_string());
        }
    }
    if let Some(p) = project.as_ref().filter(|s| !s.is_empty()) {
        cmd.arg("--project").arg(p);
    }

    let out = cmd
        .output()
        .await
        .msg(format!("无法执行 {} stats", bin.display()))?;

    let text = String::from_utf8_lossy(&out.stdout).to_string();
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(Error::Msg(format!("获取统计失败：{err}")));
    }

    let mut report = parse_stats_output(&text);
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;

    report.cached_at = Some(now);
    report.from_db = false;

    // 持久化存储到本地数据库中
    db.entries.insert(
        key,
        CachedStatsItem {
            report: report.clone(),
            timestamp: now,
        },
    );
    save_stats_db(&home, &db);

    Ok(report)
}

pub fn strip_ansi(s: &str) -> String {
    let mut result = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            if let Some(&next) = chars.peek() {
                if next == '[' {
                    chars.next();
                    // CSI 序列: 吞掉参数字节 (0x30-0x3F) 与中间字节，直到终结字符 (0x40-0x7E)
                    while let Some(&ch) = chars.peek() {
                        chars.next();
                        if ('\x40'..='\x7e').contains(&ch) {
                            break;
                        }
                    }
                } else if next == ']' {
                    chars.next();
                    // OSC 序列: 吞掉直到 BEL (0x07) 或 ST
                    while let Some(ch) = chars.next() {
                        if ch == '\x07' || ch == '\x1b' {
                            break;
                        }
                    }
                } else if next == '(' || next == ')' {
                    chars.next();
                    chars.next();
                }
            }
        } else if c != '\r' {
            result.push(c);
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_stats() {
        let sample = r#"
┌────────────────────────────────────────────────────────┐
│                       OVERVIEW                         │
├────────────────────────────────────────────────────────┤
│Sessions                                            105 │
│Messages                                          9,580 │
│Days                                                 37 │
└────────────────────────────────────────────────────────┘

┌────────────────────────────────────────────────────────┐
│                    COST & TOKENS                       │
├────────────────────────────────────────────────────────┤
│Total Cost                                        $0.00 │
│Avg Cost/Day                                      $0.00 │
│Avg Tokens/Session                                 8.8M │
│Median Tokens/Session                              2.2M │
│Input                                             79.2M │
│Output                                             3.0M │
│Cache Read                                       840.4M │
│Cache Write                                           0 │
└────────────────────────────────────────────────────────┘

┌────────────────────────────────────────────────────────┐
│                      MODEL USAGE                       │
├────────────────────────────────────────────────────────┤
│ huaweicloud-maas/deepseek-v4.1-flash-1017              │
│  Messages                                        2,743 │
│  Input Tokens                                    26.0M │
│  Output Tokens                                    2.0M │
│  Cache Read                                     407.4M │
│  Cache Write                                         0 │
│  Cost                                          $0.0000 │
└────────────────────────────────────────────────────────┘

┌────────────────────────────────────────────────────────┐
│                      TOOL USAGE                        │
├────────────────────────────────────────────────────────┤
│ bash               ████████████████████ 6546 (51.7%)   │
│ read               ███████              2534 (20.0%)   │
└────────────────────────────────────────────────────────┘
"#;
        let rep = parse_stats_output(sample);
        assert_eq!(rep.overview.sessions, 105);
        assert_eq!(rep.overview.messages, 9580);
        assert_eq!(rep.overview.days, 37);
        assert_eq!(rep.cost_tokens.input_tokens, "79.2M");
        assert_eq!(rep.cost_tokens.cache_read, "840.4M");
        assert_eq!(rep.model_usage.len(), 1);
        assert_eq!(rep.model_usage[0].model, "huaweicloud-maas/deepseek-v4.1-flash-1017");
        assert_eq!(rep.model_usage[0].messages, 2743);
        assert_eq!(rep.tool_usage.len(), 2);
        assert_eq!(rep.tool_usage[0].tool, "bash");
        assert_eq!(rep.tool_usage[0].count, 6546);
        assert_eq!(rep.tool_usage[0].percent, 51.7);
    }

    #[test]
    fn test_strip_ansi() {
        let input = "\x1b[94m代码库索引开始创建\x1b[0m \x1b[92m代码库索引创建完成\x1b[0m";
        assert_eq!(strip_ansi(input), "代码库索引开始创建 代码库索引创建完成");
    }

    #[test]
    fn test_stats_database() {
        let mut db = StatsDatabase::default();
        let rep = StatsReport::default();
        db.entries.insert("0_all".to_string(), CachedStatsItem {
            report: rep,
            timestamp: 12345678,
        });

        let serialized = serde_json::to_string(&db).unwrap();
        let deserialized: StatsDatabase = serde_json::from_str(&serialized).unwrap();
        assert!(deserialized.entries.contains_key("0_all"));
        assert_eq!(deserialized.entries.get("0_all").unwrap().timestamp, 12345678);
    }
}
