#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::error::{Error, MsgExt, Result};
use crate::secrets;
use crate::settings::Settings;

/// 内核 `custom-model-loader` 读取的全局配置文件名，按顺序取第一个存在的。
/// 与壳注入给 serve 的 `OPENCODE_CONFIG_FILE` 保持一致。
const CONFIG_NAMES: [&str; 2] = ["codearts_cli.json", "codearts_cli.jsonc"];
/// 这两个 provider 归内核自己装配，接第三方时不能占用
const RESERVED: [&str; 2] = ["huaweicloud-maas", "benefit-model"];
/// 内核 boot 时会把明文 apiKey 就地加密成这个前缀再写回文件
const ENCRYPTED_PREFIX: &str = "enc:";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelView {
    id: String,
    name: String,
    context: u64,
    output: u64,
    reasoning: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderView {
    id: String,
    name: String,
    npm: String,
    base_url: String,
    /// 密钥只回显形态，真实字符不出 Rust
    key_mask: Option<String>,
    models: Vec<ModelView>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PulledModel {
    pub id: String,
    pub name: Option<String>,
    pub context: Option<u64>,
    pub output: Option<u64>,
    pub reasoning: Option<bool>,
    /// "api" | "ollama" | "inferred" | "default"
    pub source: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelDraft {
    id: String,
    #[serde(default)]
    name: Option<String>,
    context: u64,
    output: u64,
    #[serde(default)]
    reasoning: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderDraft {
    id: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    npm: Option<String>,
    base_url: String,
    /// 留空表示沿用盘上已有的密钥，改名称或加模型时不必重填
    #[serde(default)]
    api_key: Option<String>,
    models: Vec<ModelDraft>,
}

/// 内核全局配置里 provider 段落所在文件；不存在时按首选名字新建。
/// mcp.rs 也写同一份文件，所以这里的三个读写函数对 crate 内可见。
pub(crate) fn config_path(app: &tauri::AppHandle) -> Result<PathBuf> {
    let dir = Settings::load(app)?.kernel_home().join(".codeartsdoer");
    for name in CONFIG_NAMES {
        let p = dir.join(name);
        if p.is_file() {
            return Ok(p);
        }
    }
    Ok(dir.join(CONFIG_NAMES[0]))
}

pub(crate) fn read_root(path: &Path) -> Result<Value> {
    match std::fs::read_to_string(path) {
        Ok(text) if text.trim().is_empty() => Ok(Value::Object(Map::new())),
        Ok(text) => serde_json::from_str(&text).msg(format!("配置文件不是合法 JSON：{}", path.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Value::Object(Map::new())),
        Err(e) => Err(e).msg(format!("读取 {}", path.display())),
    }
}

/// 只改 provider 下对应的那一项，其余键原样保留；先落临时文件再原子替换
pub(crate) fn write_root(path: &Path, root: &Value) -> Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).msg(format!("无法创建 {}", dir.display()))?;
    }
    let body = serde_json::to_string_pretty(root).unwrap() + "\n";
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, body).msg(format!("写入 {}", path.display()))?;
    // 这里存着第三方服务的密钥，别留成同组可读（Windows 靠用户目录 ACL 兜底）
    #[cfg(unix)]
    std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600))
        .msg("无法收紧配置文件权限")?;
    std::fs::rename(&tmp, path).msg("保存配置失败")
}

fn providers_of<'a>(root: &'a Value) -> &'a Map<String, Value> {
    root.get("provider")
        .and_then(Value::as_object)
        .unwrap_or_else(|| EMPTY_PROVIDERS.get_or_init(Map::new))
}

static EMPTY_PROVIDERS: std::sync::OnceLock<Map<String, Value>> = std::sync::OnceLock::new();

fn str_field(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

fn key_mask(raw: &str) -> Option<String> {
    if raw.is_empty() {
        return None;
    }
    if raw.starts_with(ENCRYPTED_PREFIX) {
        return Some("已加密".into());
    }
    let chars: Vec<char> = raw.chars().collect();
    Some(if chars.len() <= 4 {
        "****".into()
    } else {
        format!("****{}", chars.iter().skip(chars.len() - 4).collect::<String>())
    })
}

fn to_view(id: &str, entry: &Value) -> ProviderView {
    let models = entry
        .get("models")
        .and_then(Value::as_object)
        .map(|m| {
            m.iter()
                .map(|(mid, mv)| ModelView {
                    id: mid.clone(),
                    name: {
                        let n = str_field(mv, "id");
                        if n.is_empty() { mid.clone() } else { n }
                    },
                    context: mv.get("limit").and_then(|l| l.get("context")).and_then(Value::as_u64).unwrap_or(0),
                    output: mv.get("limit").and_then(|l| l.get("output")).and_then(Value::as_u64).unwrap_or(0),
                    reasoning: mv.get("reasoning").and_then(Value::as_bool).unwrap_or(false),
                })
                .collect()
        })
        .unwrap_or_default();
    let name = {
        let n = str_field(entry, "name");
        if n.is_empty() { id.to_string() } else { n }
    };
    ProviderView {
        id: id.to_string(),
        name,
        npm: {
            let n = str_field(entry, "npm");
            if n.is_empty() { DEFAULT_NPM.to_string() } else { n }
        },
        base_url: entry
            .get("options")
            .and_then(|o| o.get("baseURL"))
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        key_mask: entry
            .get("options")
            .and_then(|o| o.get("apiKey"))
            .and_then(Value::as_str)
            .and_then(|s| key_mask(s)),
        models,
    }
}

pub const DEFAULT_NPM: &str = "@ai-sdk/openai-compatible";

pub(crate) fn valid_id(id: &str) -> Result<()> {
    if id.is_empty() || id.len() > 64 {
        return Err(Error::Msg("提供商标识不能为空且不超过 64 个字符".into()));
    }
    if RESERVED.contains(&id) {
        return Err(Error::Msg(format!("「{id}」是内核自带的提供商，换一个标识")));
    }
    if !id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
    {
        return Err(Error::Msg("提供商标识只能用字母、数字、点、下划线和连字符".into()));
    }
    Ok(())
}

fn valid_base_url(url: &str) -> Result<()> {
    let u = reqwest::Url::parse(url).msg("服务地址无法解析");
    match u {
        Ok(u) if u.scheme() == "http" || u.scheme() == "https" => Ok(()),
        Ok(u) => Err(Error::Msg(format!("服务地址只支持 http/https，收到 {}", u.scheme()))),
        Err(e) => Err(e),
    }
}

pub fn list(app: &tauri::AppHandle) -> Result<Vec<ProviderView>> {
    let root = read_root(&config_path(app)?)?;
    let mut out: Vec<ProviderView> = providers_of(&root)
        .iter()
        .filter(|(id, _)| !RESERVED.contains(&id.as_str()))
        .map(|(id, entry)| to_view(id, entry))
        .collect();
    out.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(out)
}

pub fn save(app: &tauri::AppHandle, mut draft: ProviderDraft) -> Result<Vec<ProviderView>> {
    valid_id(&draft.id)?;
    valid_base_url(draft.base_url.trim())?;
    if draft.models.is_empty() {
        return Err(Error::Msg("至少填一个模型".into()));
    }
    // 密钥留空 = 沿用旧值。旧值可能已经是内核加密的 enc:v4:（重启后解不开的那种），
    // 壳有明文副本就换成明文再落盘，让内核按本次会话重新加密。
    if draft.api_key.as_deref().map(str::trim).filter(|k| !k.is_empty()).is_none() {
        if let Some(plain) = vault_key(&draft.id).filter(|k| !k.trim().is_empty()) {
            draft.api_key = Some(plain);
        }
    }
    // 内核会把配置里的明文密钥加密回写成只有当前会话能解的 enc:v4:，所以壳自己留一份明文，
    // 口令加密备份才带得走。先落副本再写配置：配置写失败最多多一条副本，反过来会丢密钥。
    if let Some(key) = draft.api_key.as_deref().map(str::trim).filter(|k| !k.is_empty()) {
        vault_store(&draft.id, key)?;
    }
    let path = config_path(app)?;
    let mut root = read_root(&path)?;
    merge_draft(&mut root, &draft)?;
    write_root(&path, &root)?;
    list(app)
}

fn vault_account(id: &str) -> String {
    format!("provider.{id}")
}

/// 加密备份用的模型密钥明文副本，与 AK/SK 同一个 0600 凭据目录
pub(crate) fn vault_key(id: &str) -> Option<String> {
    secrets::get(&vault_account(id)).ok().flatten()
}

pub(crate) fn vault_store(id: &str, key: &str) -> Result<()> {
    secrets::set(&vault_account(id), key.trim())
}

fn vault_forget(id: &str) {
    if let Err(e) = secrets::remove(&vault_account(id)) {
        eprintln!("[providers] 清理密钥副本失败：{e}");
    }
}

/// 内核启动时会把盘上明文 apiKey 用钥匙串里的 DEK 加密成 enc:v4: 回写，而它自己的进程
/// 在桌面壳里读不到钥匙串（日志：user name or passphrase you entered is not correct），
/// 密文重启后注定解不开。本函数把明文还回配置：启动前调用，让内核拿到可用密钥；
/// 跑起来后再调一次，把内核刚写下的密文还原成明文，盘上不再保留这种加密。
/// 只用壳保存时留的明文副本，不碰钥匙串——读一次就是一次系统授权弹窗。
pub(crate) fn restore_plaintext_keys(app: &tauri::AppHandle) {
    if let Err(e) = heal_keys(app) {
        eprintln!("[providers] 恢复自定义模型密钥失败：{e}");
    }
}

fn heal_keys(app: &tauri::AppHandle) -> Result<()> {
    let path = config_path(app)?;
    let mut root = read_root(&path)?;
    let changed = resolve_encrypted_keys(&mut root, vault_key);
    if changed > 0 {
        write_root(&path, &root)?;
    }
    Ok(())
}

/// 把 `provider.*.options.apiKey` 里的 enc: 换回壳留的明文副本，返回改动的条数。
fn resolve_encrypted_keys(
    root: &mut Value,
    vault: impl Fn(&str) -> Option<String>,
) -> usize {
    let Some(providers) = root.get_mut("provider").and_then(Value::as_object_mut) else {
        return 0;
    };
    let mut changed = 0;
    for (id, entry) in providers.iter_mut() {
        if RESERVED.contains(&id.as_str()) {
            continue;
        }
        let encrypted = entry
            .pointer("/options/apiKey")
            .and_then(Value::as_str)
            .is_some_and(|k| k.starts_with(ENCRYPTED_PREFIX));
        if !encrypted {
            continue;
        }
        let Some(plain) = vault(id).filter(|k| !k.trim().is_empty()) else {
            eprintln!("[providers] 「{id}」的密钥只剩密文，没有明文副本，需要在设置里重新填写");
            continue;
        };
        if let Some(options) = entry.get_mut("options").and_then(Value::as_object_mut) {
            options.insert("apiKey".into(), Value::String(plain));
            changed += 1;
        }
    }
    changed
}

/// 把草稿并进全局配置的 provider 段。与盘上已有条目逐键合并：
/// 界面不认识的键（`options.headers`、模型上的 `cost` 等）原样保留。
fn merge_draft(root: &mut Value, draft: &ProviderDraft) -> Result<()> {
    // 密钥留空 = 沿用盘上原值（内核会把明文加密回写，所以原值可能是 enc:）
    let existing = providers_of(root).get(&draft.id).cloned();
    let kept_key = existing
        .as_ref()
        .and_then(|e| e.get("options"))
        .and_then(|o| o.get("apiKey"))
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let api_key = match draft.api_key.as_deref().map(str::trim) {
        Some(new) if !new.is_empty() => new.to_string(),
        _ => kept_key,
    };

    // 盘上条目里可能有界面上没有的键（options.headers / timeout、模型上的 cost / attachment），
    // 逐键覆盖而不是整块重建，否则保存一次就悄悄丢掉一片配置
    let prev_entry = existing.as_ref().and_then(Value::as_object).cloned();
    let prev_options = prev_entry
        .as_ref()
        .and_then(|e| e.get("options"))
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let prev_models = prev_entry
        .as_ref()
        .and_then(|e| e.get("models"))
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();

    let mut models = Map::new();
    for m in &draft.models {
        let id = m.id.trim().to_string();
        if id.is_empty() {
            return Err(Error::Msg("模型 ID 不能为空".into()));
        }
        if m.context == 0 || m.output == 0 {
            return Err(Error::Msg(format!(
                "模型「{id}」的上下文和最大输出都要填大于 0 的 token 数"
            )));
        }
        let mut entry = prev_models
            .get(&id)
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        let name = m.name.as_deref().map(str::trim).filter(|n| !n.is_empty());
        entry.insert(
            "id".into(),
            Value::String(name.unwrap_or(id.as_str()).to_string()),
        );
        if m.reasoning.unwrap_or(false) {
            entry.insert("reasoning".into(), Value::Bool(true));
        } else {
            entry.remove("reasoning");
        }
        entry.insert(
            "limit".into(),
            serde_json::json!({ "context": m.context, "output": m.output }),
        );
        models.insert(id, Value::Object(entry));
    }

    let mut options = prev_options;
    options.insert("baseURL".into(), Value::String(draft.base_url.trim().to_string()));
    if !api_key.is_empty() {
        options.insert("apiKey".into(), Value::String(api_key));
    }
    let mut entry = prev_entry.unwrap_or_default();
    match draft.name.as_deref().map(str::trim).filter(|n| !n.is_empty()) {
        Some(name) => {
            entry.insert("name".into(), Value::String(name.to_string()));
        }
        None => {
            entry.remove("name");
        }
    }
    entry.insert(
        "npm".into(),
        Value::String(
            draft
                .npm
                .as_deref()
                .map(str::trim)
                .filter(|n| !n.is_empty())
                .unwrap_or(DEFAULT_NPM)
                .to_string(),
        ),
    );
    entry.insert("options".into(), Value::Object(options));
    entry.insert("models".into(), Value::Object(models));

    let root_obj = root
        .as_object_mut()
        .ok_or_else(|| Error::Msg("配置文件顶层不是对象".into()))?;
    let providers = root_obj
        .entry("provider".to_string())
        .or_insert_with(|| Value::Object(Map::new()));
    providers
        .as_object_mut()
        .ok_or_else(|| Error::Msg("配置里的 provider 不是对象".into()))?
        .insert(draft.id.clone(), Value::Object(entry));
    Ok(())
}

pub fn remove(app: &tauri::AppHandle, id: &str) -> Result<Vec<ProviderView>> {
    let path = config_path(app)?;
    let mut root = read_root(&path)?;
    let removed = root
        .get_mut("provider")
        .and_then(Value::as_object_mut)
        .and_then(|p| p.remove(id));
    if removed.is_none() {
        return Err(Error::Msg(format!("配置里没有名为「{id}」的第三方提供商")));
    }
    write_root(&path, &root)?;
    vault_forget(id);
    list(app)
}

fn u64_at(v: &Value, path: &[&str]) -> Option<u64> {
    let mut cur = v;
    for key in path {
        cur = cur.get(*key)?;
    }
    cur.as_u64()
        .or_else(|| cur.as_str().and_then(|s| s.trim().parse::<u64>().ok()))
        .filter(|n| *n > 0)
}

/// 从 /models 的一项里尽量抠出上下文窗口。字段名没有统一标准：
/// OpenRouter 是 context_length，vLLM/SGLang 是 max_model_len，Anthropic 兼容层是
/// max_input_tokens，Ollama 风格在 meta.n_ctx_train，还有一批用 context_window。
/// 注意：绝对不能把 `max_tokens` 当成上下文窗口，它在绝大多数网关里表示最大输出长度。
fn model_context(m: &Value) -> Option<u64> {
    const FLAT: [&str; 16] = [
        "context_length",
        "contextLength",
        "max_context_length",
        "maxContextLength",
        "max_model_len",
        "maxModelLen",
        "max_input_tokens",
        "maxInputTokens",
        "input_token_limit",
        "inputTokenLimit",
        "context_window",
        "contextWindow",
        "context_size",
        "contextSize",
        "max_prompt_tokens",
        "n_ctx",
    ];
    const NESTED: [&[&str]; 11] = [
        &["limit", "context"],
        &["limits", "context"],
        &["limits", "max_context_window_tokens"],
        &["capabilities", "limits", "max_context_window_tokens"],
        &["capabilities", "context_length"],
        &["top_provider", "context_length"],
        &["architecture", "context_length"],
        &["model_info", "context_length"],
        &["model_info", "n_ctx_train"],
        &["meta", "n_ctx_train"],
        &["details", "context_length"],
    ];
    FLAT.iter()
        .find_map(|k| u64_at(m, &[*k]))
        .or_else(|| NESTED.iter().find_map(|p| u64_at(m, p)))
}

/// 从 /models 的一项里提取最大输出 token 数（`max_tokens` 在这里才是正确语义）
fn model_output(m: &Value) -> Option<u64> {
    const FLAT: [&str; 9] = [
        "max_output_tokens",
        "maxOutputTokens",
        "max_completion_tokens",
        "maxCompletionTokens",
        "output_token_limit",
        "outputTokenLimit",
        "max_tokens",
        "maxTokens",
        "output_tokens",
    ];
    const NESTED: [&[&str]; 5] = [
        &["limit", "output"],
        &["limits", "output"],
        &["limits", "max_output_tokens"],
        &["capabilities", "limits", "max_output_tokens"],
        &["top_provider", "max_completion_tokens"],
    ];
    FLAT.iter()
        .find_map(|k| u64_at(m, &[*k]))
        .or_else(|| NESTED.iter().find_map(|p| u64_at(m, p)))
}

fn model_reasoning(m: &Value) -> Option<bool> {
    if let Some(b) = m.get("reasoning").and_then(Value::as_bool) {
        return Some(b);
    }
    if let Some(b) = m
        .get("capabilities")
        .and_then(|c| c.get("reasoning"))
        .and_then(Value::as_bool)
    {
        return Some(b);
    }
    if let Some(arr) = m.get("supported_parameters").and_then(Value::as_array) {
        if arr
            .iter()
            .filter_map(Value::as_str)
            .any(|s| s == "reasoning" || s == "include_reasoning")
        {
            return Some(true);
        }
    }
    None
}

/// 常见主流模型规格推断：当网关 `/models` 不返回窗口大小时，按模型 ID 匹配真实规格，
/// 避免把 200K/256K/1M 的模型一刀切当成 128K 提前压缩。返回 (context, output, reasoning)。
fn infer_model_spec(raw_id: &str) -> Option<(u64, u64, bool)> {
    let id = raw_id
        .rsplit('/')
        .next()
        .unwrap_or(raw_id)
        .trim()
        .to_ascii_lowercase();

    // 显式带容量后缀的优先识别（如 moonshot-v1-128k / claude-sonnet-4-1m / qwen-256k）
    if id.contains("-1m") || id.contains("_1m") || id.contains("1000k") {
        return Some((1_000_000, 64_000, id.contains("claude") || id.contains("gemini") || id.contains("think")));
    }

    // Google Gemini
    if id.starts_with("gemini-2.5") || id.starts_with("gemini-3") {
        return Some((1_048_576, 65_536, true));
    }
    if id.starts_with("gemini-2.0") || id.starts_with("gemini-1.5") {
        return Some((1_048_576, 8_192, false));
    }

    // Anthropic Claude
    if id.starts_with("claude-sonnet-4")
        || id.starts_with("claude-opus-4")
        || id.starts_with("claude-haiku-4")
        || id.starts_with("claude-3-7")
        || id.starts_with("claude-3.7")
    {
        return Some((200_000, 64_000, true));
    }
    if id.starts_with("claude-3-5") || id.starts_with("claude-3.5") || id.starts_with("claude-3-") {
        return Some((200_000, 8_192, false));
    }

    // OpenAI
    if id.starts_with("gpt-5") {
        return Some((400_000, 128_000, true));
    }
    if id.starts_with("gpt-4.1") {
        return Some((1_047_576, 32_768, false));
    }
    if id.starts_with("o1") || id.starts_with("o3") || id.starts_with("o4") {
        return Some((200_000, 100_000, true));
    }
    if id.starts_with("gpt-4o") || id.starts_with("gpt-4-turbo") {
        return Some((128_000, 16_384, false));
    }

    // DeepSeek
    if id.contains("deepseek-r1") || id.contains("deepseek-reasoner") {
        return Some((128_000, 64_000, true));
    }
    if id.contains("deepseek-v3") || id.contains("deepseek-chat") || id.contains("deepseek-coder") {
        return Some((128_000, 16_384, false));
    }

    // Qwen / 通义千问
    if id.contains("qwen-long") {
        return Some((1_000_000, 16_384, false));
    }
    if id.contains("qwen3-coder") || id.contains("qwen3-max") {
        return Some((262_144, 65_536, id.contains("thinking")));
    }
    if id.contains("qwen3") || id.contains("qwq") {
        return Some((131_072, 32_768, true));
    }
    if id.contains("qwen-plus") || id.contains("qwen-max") || id.contains("qwen-turbo") || id.contains("qwen2.5") {
        return Some((131_072, 16_384, false));
    }

    // Moonshot / Kimi
    if id.contains("kimi-k2") || id.contains("kimi-latest") {
        return Some((256_000, 32_768, id.contains("thinking")));
    }
    if id.contains("moonshot-v1-128k") {
        return Some((128_000, 16_384, false));
    }
    if id.contains("moonshot-v1-32k") {
        return Some((32_768, 8_192, false));
    }
    if id.contains("moonshot-v1-8k") {
        return Some((8_192, 4_096, false));
    }

    // 智谱 GLM
    if id.starts_with("glm-4.5") || id.starts_with("glm-4.6") || id.starts_with("glm-4.7") || id.starts_with("glm-5") {
        return Some((200_000, 32_768, true));
    }
    if id.starts_with("glm-4") {
        return Some((128_000, 16_384, false));
    }

    // 通用容量后缀兜底
    for (pat, ctx) in [
        ("512k", 524_288u64),
        ("256k", 262_144),
        ("200k", 200_000),
        ("128k", 128_000),
        ("64k", 65_536),
        ("32k", 32_768),
    ] {
        if id.contains(pat) {
            return Some((ctx, 16_384, false));
        }
    }
    None
}

/// Ollama 兼容服务会在 `POST {root}/api/show` 的 `model_info.<arch>.context_length`
/// 里暴露真实训练窗口；只对 `/models` 没给上下文且未匹配本地规格的模型做轻量探测。
async fn probe_ollama_context(client: &reqwest::Client, base_url: &str, model_id: &str) -> Option<u64> {
    let root = base_url.trim_end_matches('/');
    let root = root.strip_suffix("/v1").unwrap_or(root);
    let url = format!("{root}/api/show");
    let resp = client
        .post(&url)
        .timeout(std::time::Duration::from_secs(2))
        .json(&serde_json::json!({ "name": model_id }))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let v: Value = resp.json().await.ok()?;
    if let Some(info) = v.get("model_info").and_then(Value::as_object) {
        for (k, val) in info {
            if k.ends_with(".context_length") || k == "context_length" {
                if let Some(n) = val.as_u64().filter(|n| *n > 0) {
                    return Some(n);
                }
            }
        }
    }
    None
}

fn resolve_saved_key(app: &tauri::AppHandle, provider_id: &str) -> Option<String> {
    if let Some(k) = vault_key(provider_id).filter(|k| !k.trim().is_empty()) {
        return Some(k);
    }
    let path = config_path(app).ok()?;
    let root = read_root(&path).ok()?;
    providers_of(&root)
        .get(provider_id)
        .and_then(|e| e.pointer("/options/apiKey"))
        .and_then(Value::as_str)
        .filter(|k| !k.trim().is_empty() && !k.starts_with(ENCRYPTED_PREFIX))
        .map(str::to_string)
}

/// 走 OpenAI 兼容的 `GET {baseURL}/models` 探一把，顺便当连通性检查；
/// 编辑已有提供商时若 `api_key` 留空，会从本地凭据副本自动取回真实密钥。
pub async fn fetch_models(
    app: &tauri::AppHandle,
    base_url: &str,
    api_key: &str,
    provider_id: Option<&str>,
) -> Result<Vec<PulledModel>> {
    valid_base_url(base_url)?;
    let trimmed_key = api_key.trim();
    let effective_key = if !trimmed_key.is_empty() {
        trimmed_key.to_string()
    } else if let Some(pid) = provider_id.map(str::trim).filter(|s| !s.is_empty()) {
        resolve_saved_key(app, pid).unwrap_or_default()
    } else {
        String::new()
    };

    let url = format!("{}/models", base_url.trim_end_matches('/'));
    let client = crate::http::client();
    let mut req = client.get(&url).timeout(std::time::Duration::from_secs(15));
    if !effective_key.is_empty() {
        req = req.bearer_auth(&effective_key);
    }
    let resp = req.send().await.msg("连接服务地址失败")?;
    let status = resp.status();
    let body: Value = if status.is_success() {
        resp.json().await.msg("返回的内容不是合法 JSON")?
    } else {
        let text = resp.text().await.unwrap_or_default();
        let brief: String = text.chars().take(200).collect();
        return Err(Error::Msg(format!("HTTP {status} · {brief}")));
    };
    let mut out: Vec<PulledModel> = body
        .get("data")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|m| {
                    let id = m.get("id").and_then(Value::as_str)?.to_string();
                    let name = m
                        .get("name")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty() && *s != id)
                        .map(str::to_string);
                    let api_ctx = model_context(m);
                    let api_out = model_output(m);
                    let api_reason = model_reasoning(m);
                    let inferred = infer_model_spec(&id);
                    let (context, source) = match api_ctx {
                        Some(c) => (Some(c), "api".to_string()),
                        None => match inferred {
                            Some((c, _, _)) => (Some(c), "inferred".to_string()),
                            None => (None, "default".to_string()),
                        },
                    };
                    let output = api_out.or_else(|| inferred.map(|(_, o, _)| o));
                    let reasoning = api_reason.or_else(|| inferred.map(|(_, _, r)| r));
                    Some(PulledModel {
                        id,
                        name,
                        context,
                        output,
                        reasoning,
                        source,
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    // 对本地 Ollama 等无 /models 上下文字段的端点，仅在模型数不多时补探 /api/show
    let missing_count = out.iter().filter(|m| m.source == "default").count();
    if missing_count > 0 && out.len() <= 24 {
        let mut probed_any = false;
        for m in &mut out {
            if m.source != "default" {
                continue;
            }
            if let Some(ctx) = probe_ollama_context(&client, base_url, &m.id).await {
                m.context = Some(ctx);
                m.source = "ollama".to_string();
                probed_any = true;
            } else if !probed_any {
                // 第一个就不是 Ollama 端点，立刻跳过避免无谓请求
                break;
            }
        }
    }

    out.sort_by(|a, b| a.id.cmp(&b.id));
    out.dedup_by(|a, b| a.id == b.id);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_context_from_common_model_fields() {
        assert_eq!(model_context(&serde_json::json!({"context_length": 1048576})), Some(1048576));
        assert_eq!(model_context(&serde_json::json!({"max_model_len": 262144})), Some(262144));
        assert_eq!(
            model_context(&serde_json::json!({"top_provider": {"context_length": 200000}})),
            Some(200000)
        );
        assert_eq!(
            model_context(&serde_json::json!({"meta": {"n_ctx_train": 131072}})),
            Some(131072)
        );
        assert_eq!(model_context(&serde_json::json!({"id": "m"})), None);
        assert_eq!(model_context(&serde_json::json!({"context_length": 0})), None);
        // max_tokens 是最大输出长度，绝不能误判为上下文窗口
        assert_eq!(model_context(&serde_json::json!({"id": "claude-sonnet-4", "max_tokens": 8192})), None);
        assert_eq!(model_output(&serde_json::json!({"max_tokens": 8192})), Some(8192));
        assert_eq!(
            model_context(&serde_json::json!({"contextWindow": 200000})),
            Some(200000)
        );
        assert_eq!(
            model_context(&serde_json::json!({"limit": {"context": 262144}})),
            Some(262144)
        );
    }

    #[test]
    fn infers_known_model_specs() {
        assert_eq!(infer_model_spec("google/gemini-2.5-pro"), Some((1_048_576, 65_536, true)));
        assert_eq!(infer_model_spec("claude-sonnet-4-20250514"), Some((200_000, 64_000, true)));
        assert_eq!(infer_model_spec("claude-sonnet-4-1m"), Some((1_000_000, 64_000, true)));
        assert_eq!(infer_model_spec("qwen3-coder-plus"), Some((262_144, 65_536, false)));
        assert_eq!(infer_model_spec("kimi-k2-0711-preview"), Some((256_000, 32_768, false)));
        assert_eq!(infer_model_spec("custom-unknown-model"), None);
    }

    #[test]
    fn rejects_reserved_and_bad_ids() {
        assert!(valid_id("huaweicloud-maas").is_err());
        assert!(valid_id("").is_err());
        assert!(valid_id("open ai").is_err());
        assert!(valid_id("openai-cn").is_ok());
    }

    #[test]
    fn only_http_base_urls_allowed() {
        assert!(valid_base_url("https://api.openai.com/v1").is_ok());
        assert!(valid_base_url("file:///etc/passwd").is_err());
        assert!(valid_base_url("not a url").is_err());
    }

    #[test]
    fn masks_keys_without_leaking_them() {
        assert_eq!(key_mask(""), None);
        assert_eq!(key_mask("enc:v3:abcdef").as_deref(), Some("已加密"));
        assert_eq!(key_mask("sk-proj-abcdefghij").as_deref(), Some("****ghij"));
    }

    /// 密文一律用壳的明文副本还原；没有副本就留着等用户重填
    #[test]
    fn heal_restores_encrypted_keys_from_vault_only() {
        let mut root = serde_json::json!({
            "provider": {
                "vaulted": { "options": { "baseURL": "https://x/v1", "apiKey": "enc:v4:abc" } },
                "kept": { "options": { "baseURL": "https://y/v1", "apiKey": "sk-plain" } },
                "orphan": { "options": { "baseURL": "https://z/v1", "apiKey": "enc:v4:dead" } }
            }
        });
        let changed = resolve_encrypted_keys(&mut root, |id| {
            (id == "vaulted").then(|| "vault-key".to_string())
        });

        assert_eq!(changed, 1);
        assert_eq!(root["provider"]["vaulted"]["options"]["apiKey"], "vault-key");
        // 明文条目不动；没有副本的密文原样留着，日志提示重填
        assert_eq!(root["provider"]["kept"]["options"]["apiKey"], "sk-plain");
        assert_eq!(root["provider"]["orphan"]["options"]["apiKey"], "enc:v4:dead");
    }

    #[test]
    fn save_keeps_fields_the_ui_does_not_know() {
        let mut root = serde_json::json!({
            "provider": {
                "myproxy": {
                    "name": "旧名字",
                    "npm": "@ai-sdk/openai-compatible",
                    "unknownTop": { "keep": true },
                    "options": {
                        "baseURL": "https://old.example/v1",
                        "apiKey": "enc:v3:kept",
                        "headers": { "x-trace": "1" },
                        "timeout": 120000
                    },
                    "models": {
                        "m1": {
                            "id": "m1",
                            "cost": { "input": 1, "output": 2 },
                            "attachment": true,
                            "limit": { "context": 1, "output": 1 }
                        }
                    }
                }
            }
        });
        let draft: ProviderDraft = serde_json::from_value(serde_json::json!({
            "id": "myproxy",
            "baseUrl": "https://new.example/v1",
            "models": [{ "id": "m1", "context": 128000, "output": 8192 }]
        }))
        .unwrap();
        merge_draft(&mut root, &draft).unwrap();

        let e = &root["provider"]["myproxy"];
        // 界面上没有的键必须还在
        assert_eq!(e["unknownTop"]["keep"], true);
        assert_eq!(e["options"]["headers"]["x-trace"], "1");
        assert_eq!(e["options"]["timeout"], 120000);
        assert_eq!(e["models"]["m1"]["cost"]["input"], 1);
        assert_eq!(e["models"]["m1"]["attachment"], true);
        // 界面上有的键按草稿覆盖
        assert_eq!(e["options"]["baseURL"], "https://new.example/v1");
        assert_eq!(e["models"]["m1"]["limit"]["context"], 128000);
        // 密钥留空 = 沿用原值
        assert_eq!(e["options"]["apiKey"], "enc:v3:kept");
        // 名称留空 = 清掉旧的，而不是继续挂着上次的名字
        assert!(e.get("name").is_none());
    }
}
