use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TerminalInvocation {
    pub program: String,
    pub args: Vec<String>,
    pub current_dir: Option<String>,
}

/// The exact set of resume-command shapes emitted by the frontend
/// `getResumeCommand` (bare form, without the `cd <cwd> &&` prefix). We accept
/// only these so the command cannot be used to launch an arbitrary program: a
/// pure character filter would still allow `sh`, `bash -c id`, `sleep 999`, etc.,
/// and the `WebUI` HTTP route forwards this value straight to a terminal shell.
/// Each prefix is followed by a session id (`[A-Za-z0-9_-]+`).
const RESUME_COMMAND_PREFIXES: &[&str] = &[
    "claude --resume ",
    "codex resume ",
    "copilot --resume=",
    "forge conversation resume ",
    "kimi -r ",
    // kimi-code resumes with `-S`; the legacy kimi-cli store uses `-r`.
    "kimi -S ",
    "vibe --resume ",
];

fn is_session_id(value: &str) -> bool {
    !value.is_empty()
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

/// Providers with a verified new-session seeded-launch form (OM-37).
/// Every other handoff target keeps clipboard/package delivery: absence
/// from this list means the UI does not offer a launch at all.
const HANDOFF_LAUNCH_PROVIDERS: &[&str] = &["claude", "codex"];

const SEED_PREFIX: &str = "You are continuing work handed off from ";
const SEED_BRIEF_MARKER: &str = ". Read the brief at ";
const SEED_SUFFIX: &str = " Verify the git state before acting.";

/// Validate the fixed-shape seed assembled by the frontend
/// (`buildSeedPrompt`). The brief itself never travels through argv: the
/// seed only names the brief file and carries the verify-first instruction.
fn validate_seed_prompt(seed_prompt: &str) -> Result<(), String> {
    if seed_prompt.len() > 1200 {
        return Err("Handoff seed prompt is too long".to_string());
    }
    if seed_prompt.chars().any(char::is_control) {
        return Err("Handoff seed prompt contains control characters".to_string());
    }
    let Some(rest) = seed_prompt.strip_prefix(SEED_PREFIX) else {
        return Err("Not a recognized handoff seed prompt".to_string());
    };
    let Some((source_provider, _)) = rest.split_once(SEED_BRIEF_MARKER) else {
        return Err("Not a recognized handoff seed prompt".to_string());
    };
    if source_provider.is_empty()
        || source_provider.len() > 40
        || !source_provider
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
    {
        return Err("Handoff seed prompt has an invalid source provider".to_string());
    }
    if !seed_prompt.ends_with(SEED_SUFFIX) {
        return Err("Not a recognized handoff seed prompt".to_string());
    }
    Ok(())
}

/// Build the allowlisted seeded-launch command for a target provider.
/// The seed is quoted as ONE argument for the platform shell: single-quoted
/// (with `'\''` escapes) for POSIX shells, double-quoted for `cmd.exe`,
/// where `%` (environment expansion) and `"` are refused outright rather
/// than escaped unreliably.
pub fn build_launch_command(provider: &str, seed_prompt: &str) -> Result<String, String> {
    build_launch_command_for_platform(provider, seed_prompt, cfg!(target_os = "windows"))
}

fn build_launch_command_for_platform(
    provider: &str,
    seed_prompt: &str,
    windows: bool,
) -> Result<String, String> {
    if !HANDOFF_LAUNCH_PROVIDERS.contains(&provider) {
        return Err(format!(
            "Seeded launch is not available for provider '{provider}'"
        ));
    }
    validate_seed_prompt(seed_prompt)?;
    if windows {
        if seed_prompt.contains('"') || seed_prompt.contains('%') {
            return Err(
                "Handoff seed prompt contains characters that cannot be quoted safely for cmd.exe"
                    .to_string(),
            );
        }
        Ok(format!("{provider} \"{seed_prompt}\""))
    } else {
        Ok(format!(
            "{provider} '{}'",
            seed_prompt.replace('\'', "'\\''")
        ))
    }
}

/// Accept only a recognized `<cli> <resume-args> <session-id>` invocation.
fn validate_resume_command(command: &str) -> Result<(), String> {
    if command.len() > 512 {
        return Err("Resume command is too long".to_string());
    }
    for prefix in RESUME_COMMAND_PREFIXES {
        if let Some(session_id) = command.strip_prefix(prefix) {
            if is_session_id(session_id) {
                return Ok(());
            }
            return Err("Resume command has an invalid session id".to_string());
        }
    }
    Err("Not a recognized resume command".to_string())
}

/// Validate a caller-supplied working directory. `None` (no directory supplied)
/// is allowed; a supplied value must be an existing absolute directory. We
/// reject relative/missing paths rather than silently dropping them — dropping
/// would run the command in the app's own directory instead of the project.
fn validate_cwd(cwd: Option<String>) -> Result<Option<String>, String> {
    match cwd {
        None => Ok(None),
        Some(dir) => {
            let path = Path::new(&dir);
            if path.is_absolute() && path.is_dir() {
                Ok(Some(dir))
            } else {
                Err("Working directory must be an existing absolute path".to_string())
            }
        }
    }
}

fn shell_single_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

fn applescript_string(value: &str) -> String {
    value.replace('\\', "\\\\").replace('"', "\\\"")
}

pub fn windows_invocation(command: &str, cwd: Option<&str>) -> TerminalInvocation {
    TerminalInvocation {
        program: "cmd".to_string(),
        args: vec![
            "/C".to_string(),
            "start".to_string(),
            String::new(),
            "cmd".to_string(),
            "/K".to_string(),
            command.to_string(),
        ],
        current_dir: cwd.map(str::to_string),
    }
}

pub fn macos_invocation(command: &str, cwd: Option<&str>) -> TerminalInvocation {
    let inner = cwd
        .map(|dir| format!("cd {} && {command}", shell_single_quote(dir)))
        .unwrap_or_else(|| command.to_string());
    let script = format!(
        "tell application \"Terminal\" to do script \"{}\"",
        applescript_string(&inner)
    );

    TerminalInvocation {
        program: "osascript".to_string(),
        args: vec!["-e".to_string(), script],
        current_dir: None,
    }
}

/// Ordered Linux terminal candidates. `x-terminal-emulator` only exists on
/// Debian-family systems (via `update-alternatives`), so we fall back to the
/// common emulators — each with its own "run this command" flag — and let the
/// caller try them in order until one launches.
pub fn linux_invocations(command: &str, cwd: Option<&str>) -> Vec<TerminalInvocation> {
    let current_dir = cwd.map(str::to_string);
    let candidates: &[(&str, &[&str])] = &[
        ("x-terminal-emulator", &["-e", "sh", "-c"]),
        ("gnome-terminal", &["--", "sh", "-c"]),
        ("konsole", &["-e", "sh", "-c"]),
        ("xfce4-terminal", &["-x", "sh", "-c"]),
        ("alacritty", &["-e", "sh", "-c"]),
        ("kitty", &["sh", "-c"]),
        ("xterm", &["-e", "sh", "-c"]),
    ];

    candidates
        .iter()
        .map(|(program, flags)| {
            let mut args: Vec<String> = flags.iter().map(|s| (*s).to_string()).collect();
            args.push(command.to_string());
            TerminalInvocation {
                program: (*program).to_string(),
                args,
                current_dir: current_dir.clone(),
            }
        })
        .collect()
}

/// Platform terminal invocations to try in order: one for Windows/macOS, several
/// fallbacks for Linux.
pub fn terminal_invocations(command: &str, cwd: Option<&str>) -> Vec<TerminalInvocation> {
    if cfg!(target_os = "windows") {
        vec![windows_invocation(command, cwd)]
    } else if cfg!(target_os = "macos") {
        vec![macos_invocation(command, cwd)]
    } else {
        linux_invocations(command, cwd)
    }
}

/// Validate caller-supplied extra CLI arguments (split into tokens).
/// Rejects shell metacharacters, control characters, quotes, and overly long arguments.
pub fn validate_extra_args(args: &[String]) -> Result<Vec<String>, String> {
    if args.len() > 32 {
        return Err("Too many extra CLI arguments (maximum 32)".to_string());
    }
    let mut validated = Vec::with_capacity(args.len());
    for arg in args {
        let trimmed = arg.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.len() > 128 {
            return Err(format!(
                "CLI argument is too long (maximum 128 chars): '{trimmed}'"
            ));
        }
        // Reject shell metacharacters, control characters, and quotes
        if trimmed.chars().any(|c| {
            matches!(
                c,
                ';' | '&'
                    | '|'
                    | '$'
                    | '`'
                    | '<'
                    | '>'
                    | '\\'
                    | '!'
                    | '"'
                    | '\''
                    | '('
                    | ')'
                    | '\n'
                    | '\r'
                    | '\t'
                    | ' '
            )
        }) {
            return Err(format!(
                "CLI argument contains prohibited shell metacharacters: '{trimmed}'"
            ));
        }
        // Validate charset: alphanumeric, '-', '_', '.', '=', '/', ':', ',', '+'
        if !trimmed.chars().all(|c| {
            c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '=' | '/' | ':' | ',' | '+')
        }) {
            return Err(format!(
                "CLI argument contains invalid characters: '{trimmed}'"
            ));
        }
        validated.push(trimmed.to_string());
    }
    Ok(validated)
}

/// Builds the final terminal resume command by inserting extra arguments into the base command.
pub fn build_terminal_command(base_command: &str, extra_args: &[String]) -> Result<String, String> {
    if extra_args.is_empty() {
        return Ok(base_command.to_string());
    }
    let args_str = extra_args.join(" ");
    if let Some(id) = base_command.strip_prefix("claude --resume ") {
        Ok(format!("claude {args_str} --resume {id}"))
    } else if let Some(id) = base_command.strip_prefix("codex resume ") {
        Ok(format!("codex {args_str} resume {id}"))
    } else if let Some(id) = base_command.strip_prefix("copilot --resume=") {
        Ok(format!("copilot {args_str} --resume={id}"))
    } else if let Some(id) = base_command.strip_prefix("forge conversation resume ") {
        Ok(format!("forge {args_str} conversation resume {id}"))
    } else if let Some(id) = base_command.strip_prefix("kimi -r ") {
        Ok(format!("kimi {args_str} -r {id}"))
    } else if let Some(id) = base_command.strip_prefix("kimi -S ") {
        Ok(format!("kimi {args_str} -S {id}"))
    } else if let Some(id) = base_command.strip_prefix("vibe --resume ") {
        Ok(format!("vibe {args_str} --resume {id}"))
    } else {
        Err("Not a recognized resume command".to_string())
    }
}

#[tauri::command]
pub async fn open_resume_in_terminal(
    command: String,
    cwd: Option<String>,
    extra_args: Option<Vec<String>>,
) -> Result<(), String> {
    validate_resume_command(&command)?;
    let cwd = validate_cwd(cwd)?;
    let validated_extra = match extra_args {
        Some(ref args) => validate_extra_args(args)?,
        None => Vec::new(),
    };
    let effective_command = build_terminal_command(&command, &validated_extra)?;
    spawn_terminal_command(&effective_command, cwd.as_deref())
}

/// Seeded handoff launch (OM-37): start the target provider's own CLI in
/// the session's cwd with the fixed-shape seed prompt as its opening
/// prompt. The launch allowlist is separate from the resume allowlist and
/// just as strict — the command is built here from a validated provider id
/// and a validated seed, never taken from the caller as a string. The seed
/// names the brief file; nothing is written into the target's session
/// store — the target CLI creates its own session.
#[tauri::command]
pub async fn open_handoff_launch_in_terminal(
    provider: String,
    seed_prompt: String,
    cwd: Option<String>,
) -> Result<(), String> {
    let command = build_launch_command(&provider, &seed_prompt)?;
    let cwd = validate_cwd(cwd)?;
    spawn_terminal_command(&command, cwd.as_deref())
}

/// Providers whose CLI has a verified locked-down one-shot digest form
/// (OM-38). Same pair as the seeded launch: Claude and Codex.
const HANDOFF_DIGEST_PROVIDERS: &[&str] = &["claude", "codex"];

/// The digest prompt is fixed-shape (frontend `buildDigestPrompt`): a
/// bounded, already-redacted brief under a fixed instruction prefix.
const DIGEST_PROMPT_PREFIX: &str = "Summarize the following handoff brief";
const DIGEST_PROMPT_MAX_CHARS: usize = 60_000;
const DIGEST_OUTPUT_MAX_CHARS: usize = 20_000;
const DIGEST_TIMEOUT: Duration = Duration::from_secs(120);

fn validate_digest_model(model: &str) -> Result<(), String> {
    if model.is_empty() || model.len() > 128 {
        return Err("Digest model name is missing or too long".to_string());
    }
    if !model
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '/' | ':' | '+' | '@'))
    {
        return Err("Digest model name contains unsupported characters".to_string());
    }
    Ok(())
}

fn validate_digest_prompt(prompt: &str) -> Result<(), String> {
    if prompt.chars().count() > DIGEST_PROMPT_MAX_CHARS {
        return Err("Digest prompt is too long".to_string());
    }
    if prompt.contains('\0') {
        return Err("Digest prompt contains a NUL byte".to_string());
    }
    if !prompt.starts_with(DIGEST_PROMPT_PREFIX) {
        return Err("Not a recognized digest prompt".to_string());
    }
    Ok(())
}

/// Build the fixed argv for a one-shot digest run. No shell is involved:
/// the prompt travels as ONE argv entry, tools are disabled (Claude) or
/// sandboxed read-only with approvals off (Codex), and the model is the
/// one the user already configured — no new credentials, no new endpoint.
fn build_digest_invocation(
    provider: &str,
    model: &str,
    prompt: &str,
    codex_output_path: Option<&Path>,
) -> Result<(String, Vec<String>), String> {
    if !HANDOFF_DIGEST_PROVIDERS.contains(&provider) {
        return Err(format!(
            "Model digest is not available for provider '{provider}'"
        ));
    }
    validate_digest_model(model)?;
    validate_digest_prompt(prompt)?;
    match provider {
        "claude" => Ok((
            "claude".to_string(),
            vec![
                "-p".to_string(),
                prompt.to_string(),
                "--model".to_string(),
                model.to_string(),
                "--output-format".to_string(),
                "text".to_string(),
                // No tools at all: the digest is a pure summarization of
                // the brief text it is handed.
                "--tools".to_string(),
                String::new(),
            ],
        )),
        "codex" => {
            let output =
                codex_output_path.ok_or_else(|| "Missing digest output path".to_string())?;
            Ok((
                "codex".to_string(),
                vec![
                    "exec".to_string(),
                    "--model".to_string(),
                    model.to_string(),
                    "--sandbox".to_string(),
                    "read-only".to_string(),
                    "--ask-for-approval".to_string(),
                    "never".to_string(),
                    "--skip-git-repo-check".to_string(),
                    "--output-last-message".to_string(),
                    output.to_string_lossy().to_string(),
                    prompt.to_string(),
                ],
            ))
        }
        _ => unreachable!("provider checked above"),
    }
}

/// Run a child to completion with a hard timeout, capturing stdout. The
/// child's stderr is drained (so it cannot block on a full pipe) but never
/// surfaced: it can echo prompt content, so failures report status only.
fn run_with_timeout(
    program: &str,
    args: &[String],
    cwd: Option<&str>,
    timeout: Duration,
) -> Result<String, String> {
    let mut child = Command::new(program)
        .args(args)
        .current_dir(cwd.unwrap_or("."))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Digest command could not start: {e}"))?;

    let mut stdout_pipe = child.stdout.take();
    let stdout_thread = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stdout_pipe.take() {
            let _ = pipe.read_to_end(&mut buf);
        }
        buf
    });
    let mut stderr_pipe = child.stderr.take();
    let stderr_thread = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stderr_pipe.take() {
            let _ = pipe.read_to_end(&mut buf);
        }
    });

    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if started.elapsed() > timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("Digest command timed out".to_string());
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            Err(e) => return Err(format!("Digest command failed to run: {e}")),
        }
    };
    let stdout = stdout_thread.join().unwrap_or_default();
    let _ = stderr_thread.join();
    if !status.success() {
        return Err("Digest command failed".to_string());
    }
    Ok(String::from_utf8_lossy(&stdout).to_string())
}

fn run_digest(
    provider: &str,
    model: &str,
    prompt: &str,
    cwd: Option<&str>,
) -> Result<String, String> {
    let codex_output_path = if provider == "codex" {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        Some(std::env::temp_dir().join(format!(
            "omnibotics-digest-{}-{stamp}.txt",
            std::process::id()
        )))
    } else {
        None
    };
    let (program, args) =
        build_digest_invocation(provider, model, prompt, codex_output_path.as_deref())?;

    let raw = if provider == "codex" {
        // Codex prints progress to stdout; the final message file is the
        // digest. The file is removed whatever happens.
        let run = run_with_timeout(&program, &args, cwd, DIGEST_TIMEOUT);
        let path = codex_output_path.as_deref().expect("codex output path set");
        let content = match run {
            Ok(_) => std::fs::read_to_string(path)
                .map_err(|_| "Digest command produced no output".to_string()),
            Err(e) => Err(e),
        };
        let _ = std::fs::remove_file(path);
        content?
    } else {
        run_with_timeout(&program, &args, cwd, DIGEST_TIMEOUT)?
    };

    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Digest command produced no output".to_string());
    }
    Ok(trimmed.chars().take(DIGEST_OUTPUT_MAX_CHARS).collect())
}

/// Model digest (OM-38): one-shot, locked-down summarization through the
/// target provider's own CLI with the user's configured model. Opt-in from
/// the handoff dialog only; the prompt is fixed-shape and built from the
/// redacted brief, and the result is always reviewed in the preview before
/// anything is delivered.
#[tauri::command]
pub async fn generate_handoff_digest(
    provider: String,
    model: String,
    prompt: String,
    cwd: Option<String>,
) -> Result<String, String> {
    let cwd = validate_cwd(cwd)?;
    tauri::async_runtime::spawn_blocking(move || {
        run_digest(&provider, &model, &prompt, cwd.as_deref())
    })
    .await
    .map_err(|e| format!("Digest task failed: {e}"))?
}

fn spawn_terminal_command(command: &str, cwd: Option<&str>) -> Result<(), String> {
    let invocations = terminal_invocations(command, cwd);
    let mut last_error: Option<String> = None;

    for invocation in invocations {
        let mut child = Command::new(&invocation.program);
        child.args(&invocation.args);
        if let Some(dir) = &invocation.current_dir {
            child.current_dir(dir);
        }
        match child.spawn() {
            Ok(_) => return Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                // Terminal emulator not installed; try the next candidate.
                last_error = Some(format!("{}: {e}", invocation.program));
            }
            Err(e) => return Err(format!("Failed to open terminal: {e}")),
        }
    }

    Err(format!(
        "No supported terminal emulator found ({})",
        last_error.unwrap_or_else(|| "no candidates".to_string())
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validator_accepts_supported_resume_shapes() {
        for command in [
            "claude --resume abc_123",
            "codex resume abc-123",
            "copilot --resume=abc_123",
            "forge conversation resume abc123",
            "kimi -r abc123",
            "kimi -S session_abc-123",
            "vibe --resume abc123",
        ] {
            assert!(validate_resume_command(command).is_ok(), "{command}");
        }
    }

    #[test]
    fn validator_rejects_arbitrary_executables() {
        for command in [
            "sh",
            "bash -c id",
            "sleep 999",
            "copilot",           // no session id
            "copilot --resume=", // empty id
            "claude --resume ",  // empty id
            "echo hello",
            "cmd",
        ] {
            assert!(validate_resume_command(command).is_err(), "{command:?}");
        }
    }

    #[test]
    fn validator_rejects_shell_metacharacters() {
        for command in [
            "copilot --resume=x; rm -rf ~",
            "claude --resume `whoami`",
            "kimi -r x && y",
            "kimi -S x && y",
            "vibe --resume x | y",
            "codex resume $(x)",
            "copilot --resume=x\"y",
            "kimi -r x\ny",
        ] {
            assert!(validate_resume_command(command).is_err(), "{command:?}");
        }
    }

    #[test]
    fn validator_rejects_overlong_commands() {
        let long = format!("copilot --resume={}", "a".repeat(600));
        assert!(validate_resume_command(&long).is_err());
    }

    const SEED: &str = "You are continuing work handed off from claude. Read the brief at /tmp/handoffs/pkg/BRIEF.md first, then the transcript.md next to it if needed. The working directory is /repo. Verify the git state before acting.";

    #[test]
    fn launch_command_accepts_only_claude_and_codex() {
        for provider in ["claude", "codex"] {
            let command = build_launch_command_for_platform(provider, SEED, false).unwrap();
            assert!(
                command.starts_with(&format!("{provider} 'You are continuing")),
                "{command}"
            );
        }
        for provider in ["copilot", "forgecode", "kimi", "vibe", "sh", ""] {
            assert!(
                build_launch_command_for_platform(provider, SEED, false).is_err(),
                "{provider}"
            );
        }
    }

    #[test]
    fn launch_command_rejects_malformed_seeds() {
        for seed in [
            "hello",
            "You are continuing work handed off from claude. Do something else.",
            "You are continuing work handed off from Claude; rm -rf /. Read the brief at /x/BRIEF.md first. Verify the git state before acting.",
            "You are continuing work handed off from claude. Read the brief at /x/BRIEF.md first.\nVerify the git state before acting.",
        ] {
            assert!(build_launch_command_for_platform("claude", seed, false).is_err(), "{seed:?}");
        }
        let long = format!("{SEED} {}", "x".repeat(1200));
        assert!(build_launch_command_for_platform("claude", &long, false).is_err());
    }

    #[test]
    fn launch_command_quotes_the_seed_as_one_argument() {
        let seed = "You are continuing work handed off from claude. Read the brief at /tmp/o'brien/BRIEF.md first, then the transcript.md next to it if needed. Verify the git state before acting.";
        let command = build_launch_command_for_platform("codex", seed, false).unwrap();
        assert_eq!(
            command,
            "codex 'You are continuing work handed off from claude. Read the brief at /tmp/o'\\''brien/BRIEF.md first, then the transcript.md next to it if needed. Verify the git state before acting.'"
        );

        let windows = build_launch_command_for_platform("claude", SEED, true).unwrap();
        assert_eq!(windows, format!("claude \"{SEED}\""));
        // cmd.exe cannot quote these reliably inside a double-quoted string.
        let percent = SEED.replace("/tmp/handoffs", "/tmp/%HOME%");
        assert!(build_launch_command_for_platform("claude", &percent, true).is_err());
        let quote = SEED.replace("/tmp/handoffs", "/tmp/a\"b");
        assert!(build_launch_command_for_platform("claude", &quote, true).is_err());
    }

    #[test]
    fn digest_invocation_is_fixed_shape_and_locked_down() {
        let prompt = "Summarize the following handoff brief for a receiving agent.\n\n----- BEGIN HANDOFF BRIEF -----\nx";
        let (program, args) =
            build_digest_invocation("claude", "claude-sonnet-4-5", prompt, None).unwrap();
        assert_eq!(program, "claude");
        assert_eq!(args[0], "-p");
        assert_eq!(args[1], prompt);
        assert!(args
            .windows(2)
            .any(|w| w == ["--model", "claude-sonnet-4-5"]));
        assert!(args.windows(2).any(|w| w == ["--tools", ""]));

        let out = Path::new("/tmp/digest-out.txt");
        let (program, args) =
            build_digest_invocation("codex", "gpt-5.2-codex", prompt, Some(out)).unwrap();
        assert_eq!(program, "codex");
        assert!(args.windows(2).any(|w| w == ["--sandbox", "read-only"]));
        assert!(args
            .windows(2)
            .any(|w| w == ["--ask-for-approval", "never"]));
        assert!(args.contains(&"/tmp/digest-out.txt".to_string()));
        assert_eq!(args.last().map(String::as_str), Some(prompt));
    }

    #[test]
    fn digest_invocation_rejects_other_providers_models_and_prompts() {
        let prompt = "Summarize the following handoff brief";
        for provider in ["copilot", "kimi", "sh", ""] {
            assert!(
                build_digest_invocation(provider, "m", prompt, None).is_err(),
                "{provider}"
            );
        }
        for model in ["", "a b", "x; rm -rf /", "$(whoami)", &"x".repeat(200)] {
            assert!(
                build_digest_invocation("claude", model, prompt, None).is_err(),
                "{model}"
            );
        }
        for bad_prompt in ["hello", "", "Summarize something else entirely"] {
            assert!(
                build_digest_invocation("claude", "m", bad_prompt, None).is_err(),
                "{bad_prompt:?}"
            );
        }
        let long = format!("{prompt} {}", "x".repeat(60_001));
        assert!(build_digest_invocation("claude", "m", &long, None).is_err());
        // Codex without an output path is a programming error, not a run.
        assert!(build_digest_invocation("codex", "m", prompt, None).is_err());
    }

    #[test]
    fn cwd_validation_rejects_relative_and_missing() {
        assert_eq!(validate_cwd(None), Ok(None));
        assert!(validate_cwd(Some("relative/path".to_string())).is_err());
        assert!(validate_cwd(Some("/no/such/dir/hopefully/98765".to_string())).is_err());

        let tmp = std::env::temp_dir().to_string_lossy().to_string();
        assert_eq!(validate_cwd(Some(tmp.clone())), Ok(Some(tmp)));
    }

    #[test]
    fn windows_builder_returns_expected_invocation() {
        let command = "copilot --resume=abc123";
        assert_eq!(
            windows_invocation(command, Some("C:\\work")),
            TerminalInvocation {
                program: "cmd".to_string(),
                args: vec![
                    "/C".to_string(),
                    "start".to_string(),
                    String::new(),
                    "cmd".to_string(),
                    "/K".to_string(),
                    command.to_string(),
                ],
                current_dir: Some("C:\\work".to_string()),
            }
        );
        assert_eq!(windows_invocation(command, None).current_dir, None);
    }

    #[test]
    fn macos_builder_escapes_cwd_for_shell_and_applescript() {
        let invocation = macos_invocation("claude --resume abc123", Some("/Users/test/a'b\\c"));
        assert_eq!(
            invocation.args[1],
            "tell application \"Terminal\" to do script \"cd '/Users/test/a'\\\\''b\\\\c' && claude --resume abc123\""
        );
    }

    #[test]
    fn macos_builder_without_cwd() {
        assert_eq!(
            macos_invocation("claude --resume abc123", None).args[1],
            "tell application \"Terminal\" to do script \"claude --resume abc123\""
        );
    }

    #[test]
    fn linux_invocations_list_common_terminals_in_order() {
        let invs = linux_invocations("vibe --resume abc123", Some("/home/test/work"));
        let programs: Vec<&str> = invs.iter().map(|i| i.program.as_str()).collect();
        assert_eq!(
            programs,
            vec![
                "x-terminal-emulator",
                "gnome-terminal",
                "konsole",
                "xfce4-terminal",
                "alacritty",
                "kitty",
                "xterm",
            ]
        );
        for inv in &invs {
            assert_eq!(inv.args.last().unwrap(), "vibe --resume abc123");
            assert_eq!(inv.current_dir.as_deref(), Some("/home/test/work"));
        }
        let gnome = invs.iter().find(|i| i.program == "gnome-terminal").unwrap();
        assert_eq!(gnome.args, vec!["--", "sh", "-c", "vibe --resume abc123"]);
    }

    #[test]
    fn terminal_invocations_is_nonempty() {
        assert_ne!(terminal_invocations("kimi -r abc", None), Vec::new());
    }

    #[test]
    fn validate_extra_args_accepts_valid_flags() {
        let args = vec![
            "--dangerously-skip-permissions".to_string(),
            "--model".to_string(),
            "claude-3-5-sonnet".to_string(),
            "--timeout=30".to_string(),
        ];
        let res = validate_extra_args(&args);
        assert!(res.is_ok());
        assert_eq!(res.unwrap(), args);
    }

    #[test]
    fn validate_extra_args_rejects_metacharacters() {
        for bad in [
            "arg; rm -rf /",
            "arg && echo evil",
            "arg | evil",
            "`id`",
            "$(whoami)",
            "arg>file",
            "arg<file",
            "arg'foo",
            "arg\"bar",
            "arg\nfoo",
            "arg with spaces",
        ] {
            let res = validate_extra_args(&[bad.to_string()]);
            assert!(res.is_err(), "Expected rejection for: {bad}");
        }
    }

    #[test]
    fn build_terminal_command_places_extra_args_correctly() {
        let args = vec!["--dangerously-skip-permissions".to_string()];
        assert_eq!(
            build_terminal_command("claude --resume abc-123", &args).unwrap(),
            "claude --dangerously-skip-permissions --resume abc-123"
        );
        assert_eq!(
            build_terminal_command("codex resume abc-123", &args).unwrap(),
            "codex --dangerously-skip-permissions resume abc-123"
        );
        assert_eq!(
            build_terminal_command("copilot --resume=abc-123", &args).unwrap(),
            "copilot --dangerously-skip-permissions --resume=abc-123"
        );
        assert_eq!(
            build_terminal_command("forge conversation resume abc-123", &args).unwrap(),
            "forge --dangerously-skip-permissions conversation resume abc-123"
        );
        assert_eq!(
            build_terminal_command("kimi -S session_abc", &args).unwrap(),
            "kimi --dangerously-skip-permissions -S session_abc"
        );
        assert_eq!(
            build_terminal_command("vibe --resume abc", &args).unwrap(),
            "vibe --dangerously-skip-permissions --resume abc"
        );
    }
}
