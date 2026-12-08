//! Backend message rendering.
//!
//! A failed command returns a sentence shown straight to the user. If those
//! sentences were always English, a Chinese UI would go bilingual at exactly
//! the moment comprehension matters most — when something broke.
//!
//! Translation lives here, at the IPC boundary, rather than in
//! `modelprobe-core`, which is a library shared with the headless CLI.
//!
//! Both languages sit on adjacent lines on purpose: a table you can read side
//! by side is one you can proof-read.

use modelprobe_core::Language;

/// Everything `src-tauri` can say to a user.
///
/// An enum rather than free-form strings so that adding a message forces you
/// to write both languages — a `match` arm that only handles one will not
/// compile.
pub enum M<'a> {
    UnknownSetting(&'a str),
    PatchNotObject,
    InvalidSettings(&'a str),
    DataDirFailed(&'a str),
    SettingsSerialiseFailed(&'a str),
    SettingsWriteFailed(&'a str),
    ClipboardFailed(&'a str),
    MenuSettings,
}

pub fn t(lang: Language, m: M<'_>) -> String {
    let zh = matches!(lang, Language::ZhCn);
    match m {
        M::UnknownSetting(k) if zh => format!("没有这个设置项：{k}"),
        M::UnknownSetting(k) => format!("unknown setting: {k}"),

        M::PatchNotObject if zh => "设置补丁必须是一个对象".into(),
        M::PatchNotObject => "the settings patch must be an object".into(),

        M::InvalidSettings(e) if zh => format!("设置无效：{e}"),
        M::InvalidSettings(e) => format!("invalid settings: {e}"),

        M::DataDirFailed(e) if zh => format!("无法创建数据目录：{e}"),
        M::DataDirFailed(e) => format!("could not create the data directory: {e}"),

        M::SettingsSerialiseFailed(e) if zh => format!("无法序列化设置：{e}"),
        M::SettingsSerialiseFailed(e) => format!("could not serialise the settings: {e}"),

        M::SettingsWriteFailed(e) if zh => format!("无法写入设置文件：{e}"),
        M::SettingsWriteFailed(e) => format!("could not write the settings file: {e}"),

        M::ClipboardFailed(e) if zh => format!("无法写入剪贴板：{e}"),
        M::ClipboardFailed(e) => format!("could not write to the clipboard: {e}"),

        M::MenuSettings if zh => "设置…".into(),
        M::MenuSettings => "Settings…".into(),
    }
}

/// Renders a `modelprobe_core::Error` in the user's language.
///
/// Variants carrying an opaque inner error (`Upstream`, `Db`, `Other`) keep
/// that inner text verbatim — it comes from reqwest or sqlite and translating
/// it is neither possible nor useful. The framing sentence is what the user
/// reads first, and that is worth translating.
pub fn core_error(lang: Language, e: &modelprobe_core::Error) -> String {
    use modelprobe_core::Error as E;
    let zh = matches!(lang, Language::ZhCn);
    match e {
        E::Upstream(inner) if zh => format!("连接上游失败：{inner}"),
        E::Db(inner) if zh => format!("数据库错误：{inner}"),
        E::Config(msg) if zh => format!("配置有误：{msg}"),
        E::Other(inner) if zh => inner.to_string(),
        // English is `Error`'s own `Display`, already written as sentences.
        other => other.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_languages_render_and_differ() {
        let zh = t(Language::ZhCn, M::UnknownSetting("x"));
        let en = t(Language::En, M::UnknownSetting("x"));
        assert!(zh.contains('x') && en.contains('x'));
        assert_ne!(zh, en, "a message that renders identically is untranslated");
    }

    /// The opaque inner text must survive translation: it is the only part
    /// that says what actually went wrong.
    #[test]
    fn inner_error_text_is_preserved() {
        let e = modelprobe_core::Error::Config("preset label cannot be empty".into());
        assert!(core_error(Language::ZhCn, &e).contains("preset label cannot be empty"));
        assert!(core_error(Language::En, &e).contains("preset label cannot be empty"));
    }
}
