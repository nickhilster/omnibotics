use super::ProviderInfo;
use std::path::{Path, PathBuf};

/// The Claude Code configuration directory this machine uses.
///
/// `CLAUDE_CONFIG_DIR` wins when it names an existing directory — the same
/// precedence `CODEX_HOME` / `GEMINI_HOME` get in their providers, and the
/// directory the session scanner already treats as a history root. The
/// value is read the way Claude Code reads it: `~` expands to the home
/// directory and a relative value is ignored. Otherwise the default
/// `~/.claude`.
fn config_dir() -> Option<PathBuf> {
    if let Some(dir) = env_config_dir() {
        return Some(dir);
    }
    let home = crate::utils::home_dir()?;
    Some(home.join(".claude"))
}

/// The directory `CLAUDE_CONFIG_DIR` names, when it is set to an absolute
/// path that exists. `None` when the variable is unset, empty, relative,
/// or points at nothing — detection then falls back to the default root,
/// mirroring how `codex::get_base_path` treats a stale `CODEX_HOME`.
fn env_config_dir() -> Option<PathBuf> {
    let raw = std::env::var("CLAUDE_CONFIG_DIR").ok()?;
    let raw = raw.trim();
    if raw.is_empty() {
        return None;
    }
    let expanded = if raw == "~" {
        crate::utils::home_dir()?
    } else if let Some(rest) = raw.strip_prefix("~/") {
        crate::utils::home_dir()?.join(rest)
    } else {
        PathBuf::from(raw)
    };
    if expanded.is_absolute() && expanded.is_dir() {
        Some(expanded)
    } else {
        None
    }
}

/// Whether a configuration directory holds evidence Claude Code has run
/// with it: the `projects/` session store, or the `settings.json` Claude
/// Code writes for itself. `projects/` alone is too strict a test — Claude
/// Code creates it only once a session is stored, so an installed, launched
/// Claude Code with no sessions yet (a fresh Windows install, OM-3) was
/// reported as not detected at all despite a live configuration directory.
fn has_claude_state(dir: &Path) -> bool {
    dir.join("projects").is_dir() || dir.join("settings.json").is_file()
}

/// Detect Claude Code installation
pub fn detect() -> Option<ProviderInfo> {
    let claude_path = config_dir()?;

    Some(ProviderInfo {
        id: "claude".to_string(),
        display_name: "Claude Code".to_string(),
        base_path: claude_path.to_string_lossy().to_string(),
        is_available: has_claude_state(&claude_path),
    })
}

/// Get the Claude base path (the configuration directory, honouring
/// `CLAUDE_CONFIG_DIR`)
pub fn get_base_path() -> Option<String> {
    let claude_path = config_dir()?;
    if claude_path.exists() {
        Some(claude_path.to_string_lossy().to_string())
    } else {
        None
    }
}

/// The Claude base directory (`~/.claude`-shaped) a request names. Empty
/// means the default root, `~/.claude`, as the HTTP root guard reads it
/// (`require_claude_base`: "empty means use the default"), never a
/// `projects/` folder relative to the working directory; `None` when this
/// machine has no default root (#693). Any other value is used as given.
pub fn base_path_or_default(claude_path: &str) -> Option<PathBuf> {
    if claude_path.is_empty() {
        get_base_path().map(PathBuf::from)
    } else {
        Some(PathBuf::from(claude_path))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_utils::SandboxHome;
    use serial_test::serial;
    use std::ffi::OsString;

    /// Sets or unsets `CLAUDE_CONFIG_DIR` for one test and restores the
    /// original value on drop (the `EnvVarGuard` pattern from `codex`).
    struct EnvVarGuard {
        original: Option<OsString>,
    }

    impl EnvVarGuard {
        fn set(value: &Path) -> Self {
            let original = std::env::var_os("CLAUDE_CONFIG_DIR");
            std::env::set_var("CLAUDE_CONFIG_DIR", value);
            Self { original }
        }

        fn unset() -> Self {
            let original = std::env::var_os("CLAUDE_CONFIG_DIR");
            std::env::remove_var("CLAUDE_CONFIG_DIR");
            Self { original }
        }
    }

    impl Drop for EnvVarGuard {
        fn drop(&mut self) {
            if let Some(value) = self.original.as_ref() {
                std::env::set_var("CLAUDE_CONFIG_DIR", value);
            } else {
                std::env::remove_var("CLAUDE_CONFIG_DIR");
            }
        }
    }

    /// #693: the HTTP root guard lets an empty `claude_path` through as "use
    /// the default", so it must resolve to `~/.claude`, never to a path
    /// relative to the working directory.
    #[test]
    #[serial]
    fn an_empty_claude_path_is_the_default_root() {
        let _env = EnvVarGuard::unset();
        let home = SandboxHome::new();
        let default_root = home.path().join(".claude");
        std::fs::create_dir_all(&default_root).unwrap();

        assert_eq!(base_path_or_default(""), Some(default_root.clone()));
        let named = home.path().join("elsewhere").join(".claude");
        assert_eq!(
            base_path_or_default(&named.to_string_lossy()),
            Some(named.clone())
        );

        // No default root on this machine: nothing to read, not `./projects`.
        std::fs::remove_dir_all(&default_root).unwrap();
        assert_eq!(base_path_or_default(""), None);
        assert_eq!(base_path_or_default(&named.to_string_lossy()), Some(named));
    }

    #[test]
    #[serial]
    fn detect_uses_the_projects_dir_in_the_default_home() {
        let _env = EnvVarGuard::unset();
        let home = SandboxHome::new();
        let claude_dir = home.path().join(".claude");
        std::fs::create_dir_all(claude_dir.join("projects")).unwrap();

        let info = detect().expect("detect always reports the default root");
        assert_eq!(info.base_path, claude_dir.to_string_lossy().to_string());
        assert!(info.is_available);
    }

    /// OM-3 regression: Claude Code installed and launched, its settings
    /// written, but no session stored yet — `projects/` does not exist.
    /// Detection reported "not found" for exactly this machine state.
    #[test]
    #[serial]
    fn detect_counts_a_settings_only_config_dir_as_available() {
        let _env = EnvVarGuard::unset();
        let home = SandboxHome::new();
        let claude_dir = home.path().join(".claude");
        std::fs::create_dir_all(&claude_dir).unwrap();
        std::fs::write(claude_dir.join("settings.json"), "{}").unwrap();

        let info = detect().unwrap();
        assert_eq!(info.base_path, claude_dir.to_string_lossy().to_string());
        assert!(info.is_available);
    }

    #[test]
    #[serial]
    fn detect_reports_unavailable_without_any_claude_state() {
        let _env = EnvVarGuard::unset();
        let home = SandboxHome::new();

        // No configuration directory at all.
        let info = detect().unwrap();
        assert!(!info.is_available);
        assert_eq!(
            info.base_path,
            home.path().join(".claude").to_string_lossy().to_string()
        );
        assert_eq!(get_base_path(), None);

        // A configuration directory with nothing Claude Code wrote in it.
        let claude_dir = home.path().join(".claude");
        std::fs::create_dir_all(&claude_dir).unwrap();
        let info = detect().unwrap();
        assert!(!info.is_available);
        assert_eq!(
            get_base_path(),
            Some(claude_dir.to_string_lossy().to_string())
        );
    }

    #[test]
    #[serial]
    fn detect_honours_claude_config_dir() {
        let home = SandboxHome::new();
        let custom = home.path().join("elsewhere").join("claude-config");
        std::fs::create_dir_all(custom.join("projects")).unwrap();
        let _env = EnvVarGuard::set(&custom);

        let info = detect().unwrap();
        assert_eq!(info.base_path, custom.to_string_lossy().to_string());
        assert!(info.is_available);
        assert_eq!(
            get_base_path(),
            Some(custom.to_string_lossy().to_string())
        );
    }

    #[test]
    #[serial]
    fn detect_honours_claude_config_dir_with_settings_only() {
        let home = SandboxHome::new();
        let custom = home.path().join("claude-config");
        std::fs::create_dir_all(&custom).unwrap();
        std::fs::write(custom.join("settings.json"), "{}").unwrap();
        let _env = EnvVarGuard::set(&custom);

        let info = detect().unwrap();
        assert_eq!(info.base_path, custom.to_string_lossy().to_string());
        assert!(info.is_available);
    }

    #[test]
    #[serial]
    fn detect_falls_back_when_claude_config_dir_names_nothing() {
        let home = SandboxHome::new();
        let claude_dir = home.path().join(".claude");
        std::fs::create_dir_all(claude_dir.join("projects")).unwrap();

        // A directory that does not exist: the default root still wins.
        let missing = home.path().join("not-there");
        let _env = EnvVarGuard::set(&missing);
        let info = detect().unwrap();
        assert_eq!(info.base_path, claude_dir.to_string_lossy().to_string());
        assert!(info.is_available);
    }

    #[test]
    #[serial]
    fn detect_ignores_a_relative_claude_config_dir() {
        let home = SandboxHome::new();
        let claude_dir = home.path().join(".claude");
        std::fs::create_dir_all(claude_dir.join("projects")).unwrap();
        let _env = EnvVarGuard::set(Path::new("relative/claude-config"));

        let info = detect().unwrap();
        assert_eq!(info.base_path, claude_dir.to_string_lossy().to_string());
        assert!(info.is_available);
    }
}
