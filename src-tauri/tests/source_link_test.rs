//! 关于页源码链接：只接受配置好的两个仓库地址，避免任意 URL 被交给系统命令。

use usopp_lib::commands::{is_allowed_source_url, SOURCE_REPO_URLS};

#[test]
fn source_repo_whitelist_accepts_configured_urls() {
    assert_eq!(SOURCE_REPO_URLS.len(), 2);
    for url in SOURCE_REPO_URLS {
        assert!(is_allowed_source_url(url), "{url} 应在白名单内");
    }
}

#[test]
fn source_repo_whitelist_rejects_arbitrary_urls() {
    let rejected = [
        "",
        "https://evil.example/jackytse/usopp",
        "https://cnb.cool/jackytse/usopp/extra",
        "https://github.com/jackytse/usopp.git",
        "file:///etc/passwd",
    ];
    for url in rejected {
        assert!(!is_allowed_source_url(url), "{url} 不应被允许");
    }
}
