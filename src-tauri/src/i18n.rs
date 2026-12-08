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
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    MenuAbout,
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    MenuCheckUpdates,
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    MenuSettings,
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    MenuServices,
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    MenuHide,
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    MenuHideOthers,
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    MenuShowAll,
    MenuQuit,

    MenuSubProbe,
    MenuNewProbe,
    MenuClipboardProbe,
    MenuCommandPalette,
    MenuToggleTrayPopover,
    MenuSyncCatalog,

    MenuSubEdit,
    MenuUndo,
    MenuRedo,
    MenuCut,
    MenuCopy,
    MenuPaste,
    MenuSelectAll,

    MenuSubView,
    MenuNavLab,
    MenuNavHistory,
    MenuNavSettings,
    MenuToggleRail,
    MenuToggleTheme,
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    MenuFullscreen,

    MenuSubWindow,
    MenuMinimize,
    MenuZoom,
    MenuCloseWindow,

    MenuSubHelp,
    MenuHelpGithub,
    MenuHelpIssues,

    TrayOpenPopover,
    TrayTestClipboard,
    TrayOpenMain,
    TrayOpenHistory,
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

        M::MenuAbout if zh => "关于 ModelProbe".into(),
        M::MenuAbout => "About ModelProbe".into(),

        M::MenuCheckUpdates if zh => "检查更新…".into(),
        M::MenuCheckUpdates => "Check for Updates…".into(),

        M::MenuSettings if zh => "设置…".into(),
        M::MenuSettings => "Settings…".into(),

        M::MenuServices if zh => "服务".into(),
        M::MenuServices => "Services".into(),

        M::MenuHide if zh => "隐藏 ModelProbe".into(),
        M::MenuHide => "Hide ModelProbe".into(),

        M::MenuHideOthers if zh => "隐藏其他".into(),
        M::MenuHideOthers => "Hide Others".into(),

        M::MenuShowAll if zh => "全部显示".into(),
        M::MenuShowAll => "Show All".into(),

        M::MenuQuit if zh => "退出 ModelProbe".into(),
        M::MenuQuit => "Quit ModelProbe".into(),

        M::MenuSubProbe if zh => "验真".into(),
        M::MenuSubProbe => "Probe".into(),

        M::MenuNewProbe if zh => "新建接口验真".into(),
        M::MenuNewProbe => "New Endpoint Test".into(),

        M::MenuClipboardProbe if zh => "读取剪贴板立即探测".into(),
        M::MenuClipboardProbe => "Detect from Clipboard".into(),

        M::MenuCommandPalette if zh => "命令面板…".into(),
        M::MenuCommandPalette => "Command Palette…".into(),

        M::MenuToggleTrayPopover if zh => "打开菜单栏快捷面板".into(),
        M::MenuToggleTrayPopover => "Toggle Menu Bar Popover".into(),

        M::MenuSyncCatalog if zh => "同步 models.dev 模型目录".into(),
        M::MenuSyncCatalog => "Sync models.dev Catalog".into(),

        M::MenuSubEdit if zh => "编辑".into(),
        M::MenuSubEdit => "Edit".into(),

        M::MenuUndo if zh => "撤销".into(),
        M::MenuUndo => "Undo".into(),

        M::MenuRedo if zh => "重做".into(),
        M::MenuRedo => "Redo".into(),

        M::MenuCut if zh => "剪切".into(),
        M::MenuCut => "Cut".into(),

        M::MenuCopy if zh => "复制".into(),
        M::MenuCopy => "Copy".into(),

        M::MenuPaste if zh => "粘贴".into(),
        M::MenuPaste => "Paste".into(),

        M::MenuSelectAll if zh => "全选".into(),
        M::MenuSelectAll => "Select All".into(),

        M::MenuSubView if zh => "视图".into(),
        M::MenuSubView => "View".into(),

        M::MenuNavLab if zh => "接口验真".into(),
        M::MenuNavLab => "Endpoint Lab".into(),

        M::MenuNavHistory if zh => "验真历史".into(),
        M::MenuNavHistory => "Verification History".into(),

        M::MenuNavSettings if zh => "设置".into(),
        M::MenuNavSettings => "Settings".into(),

        M::MenuToggleRail if zh => "切换预设与历史侧栏".into(),
        M::MenuToggleRail => "Toggle Presets & History Rail".into(),

        M::MenuToggleTheme if zh => "切换明暗外观".into(),
        M::MenuToggleTheme => "Toggle Light / Dark Mode".into(),

        M::MenuFullscreen if zh => "切换全屏".into(),
        M::MenuFullscreen => "Toggle Full Screen".into(),

        M::MenuSubWindow if zh => "窗口".into(),
        M::MenuSubWindow => "Window".into(),

        M::MenuMinimize if zh => "最小化".into(),
        M::MenuMinimize => "Minimize".into(),

        M::MenuZoom if zh => "缩放".into(),
        M::MenuZoom => "Zoom".into(),

        M::MenuCloseWindow if zh => "关闭窗口".into(),
        M::MenuCloseWindow => "Close Window".into(),

        M::MenuSubHelp if zh => "帮助".into(),
        M::MenuSubHelp => "Help".into(),

        M::MenuHelpGithub if zh => "ModelProbe GitHub 主页".into(),
        M::MenuHelpGithub => "ModelProbe on GitHub".into(),

        M::MenuHelpIssues if zh => "反馈问题与建议…".into(),
        M::MenuHelpIssues => "Report an Issue…".into(),

        M::TrayOpenPopover if zh => "打开菜单栏快捷面板".into(),
        M::TrayOpenPopover => "Open Quick Popover".into(),

        M::TrayTestClipboard if zh => "读取剪贴板并验真".into(),
        M::TrayTestClipboard => "Test Clipboard Endpoint".into(),

        M::TrayOpenMain if zh => "打开主工作台".into(),
        M::TrayOpenMain => "Open Main Workbench".into(),

        M::TrayOpenHistory if zh => "查看验真历史".into(),
        M::TrayOpenHistory => "Verification History".into(),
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
