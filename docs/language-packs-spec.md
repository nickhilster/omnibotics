# Language Packs — English-Canonical App, Languages as Installable Packs

Status: DECIDED by Nik (2026-12-23) — "Adopt it — file the ticket and spec." Spec for OM-44. Not yet implemented.
Scope: Omnibotics (TeamBotics fork of Omnilogue) on branch `feat/human-layer` (HEAD `c8df8cea` at spec time).

---

## 1. Decision

English is the only language built into the app. Every other language ships as an
**installable language pack**: a set of files a user installs into the app, carrying a
visible "not human-reviewed" disclaimer. The app stops promising, in its own bundle,
translations that nobody on this project can read or verify.

### Why (the evidence that forced this)

- **Per-string tax.** OM-42 added two UI strings. Keeping the bundled locales at parity
  cost a four-locale translation pass plus a Sol-review adjudication round on the
  key-parity invariant. Every future string multiplies across five locale trees.
- **Silent corruption, green builds.** On the companion branch, scaffold work rewrote
  the four locales' `common.json` files (`src/i18n/locales/{ja,ko,zh-CN,zh-TW}/common.json`)
  with double-encoded UTF-8 mojibake — every pre-existing string in those files garbled —
  while builds stayed green and the English UI looked fine. The `i18nLiteralKeys`
  parity invariant counts *keys*, not correctness; nothing in the suite can catch
  content corruption.
- **Unverifiable content.** The owner cannot read ko/ja/zh-CN/zh-TW. Bundled locales
  are a standing maintenance tax and a standing silent-corruption risk in languages
  nobody here can review.

## 2. Current state (verified in code, 2026-12-23)

- `src/i18n/index.ts` **statically imports** all five locales × 13 namespace JSONs
  (`common, analytics, session, settings, tools, error, message, renderers, update,
  feedback, recentEdits, archive, webui`), merges each locale into a single
  `translation` namespace, and passes everything as `resources` to `i18n.init()`.
  All of it is bundled by Vite at build time. **No runtime resource loading exists.**
- A 14th file per locale, `antigravity.json`, sits on disk but is never imported —
  dead weight, and a small proof the bundled trees are unmanaged.
- `fallbackLng: 'en'` is already configured; per-key fallback machinery exists.
- Language selection is compile-time: `supportedLanguages` is a hardcoded map in
  `index.ts`; `documentLanguage.ts` (`toSupportedLanguage`) maps detected tags
  (zh-Hant, ja-JP, …) onto the five codes; the picker lives in the header gear menu
  (`LanguageMenuGroup.tsx`) and language state in `src/store/useLanguageStore.ts`,
  with the detector caching the choice in localStorage.
- Tooling: `generate:i18n-types` (types generated from en), `i18n:flatten`,
  `i18n:sync`, `i18n:validate`; parity invariant at
  `src/test/i18nLiteralKeys.invariant.test.ts`.
- File access: `@tauri-apps/plugin-dialog` is present (`dialog:allow-open` granted),
  but there is **no `@tauri-apps/plugin-fs`** and no fs capability in
  `src-tauri/capabilities/default.json`. The app currently has no general
  read-arbitrary-file path.

## 3. Canonical language

- `en` is the only built-in locale and the canonical reference for every string:
  key set, value types (string vs string[]), and meaning.
- The four bundled non-English locale trees (`src/i18n/locales/{ko,ja,zh-CN,zh-TW}`)
  are **removed from the app bundle**. `src/i18n/index.ts` imports en only.
- New UI strings are added to en only, going forward. The OM-42 pattern (en key first,
  translations as a follow-up chore) becomes the rule, not the exception.

## 4. Pack format

A pack is a directory, one per language, under the app's data dir:

```
<appDataDir>/language-packs/<code>/
  pack.json            — manifest
  common.json          — one JSON per namespace, mirroring the en layout
  analytics.json
  … (the same namespace file set as src/i18n/locales/en/)
```

Manifest (`pack.json`):

| Field | Meaning |
|---|---|
| `code` | Language code (`ko`, `ja`, `zh-CN`, `zh-TW`, …). Also the directory name. |
| `name` | Display name for pickers (native script welcome, e.g. `한국어`). |
| `packVersion` | The pack's own version (semver). |
| `schemaVersion` | The string-schema version of the en reference the pack was built against (see §5). |
| `provenance` | `upstream-export` \| `community` \| `machine`. |
| `human_reviewed` | `false` for every pack in v1. The field exists so a future reviewed pack can say so; the disclaimer logic (§7) keys off it. |

Namespace files use the same flat key→string / string[] shape as the en files and are
merged into the locale's single `translation` namespace at load, exactly as
`index.ts` merges en today.

## 5. Runtime loading

> **Feasibility note — read before estimating.** Today's resources are statically
> bundled (§2); pack loading is a **new subsystem**, not a config flip. It needs:
> (a) a file-access path for the packs directory — either `@tauri-apps/plugin-fs`
> with capabilities scoped to that directory only, or a small custom Tauri command;
> the fork's safety posture (path confinement) favours the confined option, never
> broad fs access; (b) a loader that validates (§6) and registers packs via
> `i18n.addResourceBundle(code, 'translation', merged, true, true)`; (c) the
> compile-time `supportedLanguages` / `toSupportedLanguage` pair becoming a
> **dynamic registry**: built-in en + whatever packs are installed and valid.
> The dialog plugin needed for the install picker is already present.

Requirements:

- **String-schema version.** The app exposes a current schema version identifying the
  en reference key set (mechanism — maintained integer vs. derived hash of the en
  key set — is an implementation choice; derived is preferred so it cannot drift).
  A pack whose `schemaVersion` does not match the app's is **disabled with a visible
  notice** (listed in §7's UI with the reason), **never partially applied**. This is
  deliberately fail-closed: a silently stale pack is the failure mode this design
  exists to kill.
- **Startup.** Scan the packs directory; validate every pack (§6); register valid,
  schema-matching packs; remember invalid/incompatible ones as disabled-with-reason
  for the UI.
- **Install without restart (required, with a verification checkpoint).**
  i18next registers bundles at runtime and react-i18next re-renders on
  `languageChanged`, so install → immediately selectable is expected to work.
  The implementation must verify the side effects around it (document `lang`
  attribute / font handling via `applyDocumentLanguage`) behave for a
  runtime-registered language. If that checkpoint fails, ship restart-required
  install rather than a half-working live swap — and record which happened on OM-44.
- **Fallback.** Missing keys in an active pack fall back to en per key (existing
  `fallbackLng` behaviour). A pack language is never allowed to render blank where
  en has a string.
- **Removal.** Removing the active language's pack unregisters it and falls back to
  en, with a notice. Removing any other pack just unregisters it.
- **Detection.** First-run language detection may only auto-select en or an
  installed, valid pack — never a language the app no longer contains.

## 6. Install-time validation

Installing a pack runs the same validator used at startup. A pack that fails is
**not copied in** (install) or **not registered** (startup), and the user sees the
reason. Checks:

1. **Structure.** `pack.json` parses and carries every manifest field; each namespace
  file parses as a flat string / string[] map.
2. **Key shape vs. the en reference.** Keys must exist in en (unknown keys are
  dropped and counted in the report — they are not an error); value types must match
  en's (string vs string[] — a mismatch fails the pack); missing keys are allowed
  and counted (they fall back to en at runtime).
3. **Encoding sanity.** File bytes must be valid UTF-8. Reject on mojibake evidence:
  U+FFFD replacement characters, or double-encoding signatures (UTF-8 misdecoded as
  Latin-1 — the `Ã…` / `â€` / `ã‚` sequence families) above a trace threshold.
  Script-presence sanity: a pack declaring a CJK language whose values contain
  essentially none of that language's script is rejected as corrupt. This check is
  the mechanical guard against the companion-branch failure mode: corruption must
  fail **loudly at install**, not silently at runtime.
4. **Report.** The install confirmation shows the outcome: keys checked, missing
  count, dropped-unknown count, encoding result — before the user confirms.

## 7. UI — Settings → Appearance, Language Packs

`AppearanceSection.tsx` gains a **Language Packs** section:

- **Installed packs list**: name, code, pack version, provenance, status
  (active / available / disabled + reason).
- **Install**: from a file/folder picker (native dialog, already available);
  runs §6 validation; shows the validation report and the disclaimer before
  confirming.
- **Remove** per pack.
- **Active-language picker**: English + installed valid packs. The same registry
  feeds the existing header gear-menu language group — both surfaces show the
  same list.
- **Disclaimer, verbatim**, shown at install and rendered beside any pack-sourced
  language in the picker (subtext under the selected pack language, and in the
  install confirmation):

  > "This language pack has not been human-reviewed. Translations may be inaccurate; English is the reference."

  The disclaimer is keyed off the manifest: it shows whenever the active language
  comes from a pack with `human_reviewed: false` — which in v1 is every pack.

## 8. Inaugural packs

- Upstream's current `ko`, `ja`, `zh-CN`, `zh-TW` locale trees are exported as the
  first packs: namespace files as-is, manifest generated with
  `provenance: "upstream-export"`, `human_reviewed: false`, `schemaVersion` = the
  schema version at export time.
- Export is a scripted, repeatable step (repurpose the `i18n:sync` / `i18n:validate`
  tooling): it runs the §6 encoding validation over the export as a gate — the
  export source is this branch's clean locale trees, **not** the companion branch's
  corrupted copies.
- Distribution is files for now (a folder per pack, shipped alongside releases /
  linked from the repo). No registry, no in-app download catalogue.
- Effect: existing ko/ja/zh users keep their language — as a pack they hold,
  honestly labelled — instead of a built-in the project pretends to maintain.

## 9. Migration

On the first launch of a pack-based build:

- If the persisted language is `en`: nothing happens.
- If the persisted language is non-en and the matching inaugural pack is available
  to install: a one-time notice offers **install the pack and keep your language**,
  or **switch to English**. The user chooses; nothing is installed silently.
- If the persisted language is non-en and no matching pack is at hand: fall back to
  en and show a one-time notice naming the language and where packs live
  (Settings → Appearance → Language Packs).

No silent language loss (quietly landing a Korean user in English with no word),
and no silent retention (quietly keeping a bundled language the app no longer
ships). One notice, once, then the choice is the user's stored setting like any
other.

## 10. Tests & invariants

- `i18nLiteralKeys` parity invariant is rewritten to govern **en only**: literal
  keys used in code must exist in the en reference. There are no bundled locales
  left to hold at parity.
- Pack validator tests: a valid pack passes; a double-encoded (mojibake) fixture
  fails on encoding; a schema-mismatched pack is disabled, not applied; unknown
  keys are dropped-and-counted; missing keys pass; a value-type mismatch fails.
- Loader tests: register/unregister a pack; missing key renders en; a disabled
  pack's strings never render.
- `generate:i18n-types` is unchanged (already en-derived). `i18n:validate`
  re-scopes to en + pack-export validation; `i18n:sync`'s cross-locale sync role
  is retired in favour of the §8 export.

## 11. Upstream sync

- Our tree deletes `src/i18n/locales/{ko,ja,zh-CN,zh-TW}`. Upstream keeps evolving
  those files, so `sync/upstream` merges will conflict there. **Resolution rule:
  keep the deletion.** This is deliberate, bounded friction — cheaper than the
  unbounded per-string tax it replaces — and it belongs on the sync checklist.
- Upstream locale improvements reach users as **refreshed pack exports** (§8),
  not as changes to the app bundle.
- Repo doc translations (`README.ko.md` etc.) are not app strings; untouched.

## 12. Out of scope

- Translating anything new, into any language.
- Human-reviewing pack content (that is precisely what the disclaimer disclaims).
- A pack marketplace, registry, auto-update, or in-app pack downloads.
- Server Mode / WebUI pack support: packs live in the desktop app's data dir and
  are a desktop feature in v1; the WebUI renders en. Revisit if the companion
  (OM-18) needs pack languages on the phone.
- Reviewing or rewriting the en strings themselves.

## 13. Open implementation decisions (for whoever builds OM-44)

1. File-access route: scoped `plugin-fs` vs. confined custom command (§5 note).
   Recommendation: confined custom command, validation shared with the loader.
2. Schema-version mechanism: derived hash of the en key set (recommended) vs.
   maintained integer.
3. The no-restart install checkpoint (§5): verify `applyDocumentLanguage` side
   effects for runtime-registered languages; record the outcome on OM-44.
