use std::sync::OnceLock;
use std::time::Duration;

static SHARED_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

/// 进程级复用的外部 HTTP 客户端，避免每次拉模型/签到/下技能包重复初始化 TLS 与连接池；
/// 具体接口可通过 `.timeout(...)` 覆盖单次超时。
pub fn client() -> &'static reqwest::Client {
    SHARED_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent("codearts-desktop")
            .connect_timeout(Duration::from_secs(15))
            .build()
            .expect("构建共享 reqwest::Client 失败")
    })
}
