/**
 * Product brand names shown to users.
 *
 * APP_NAME is the fork's own product name (Nik, 2026-12-23: the fork is
 * "Omnibotics"). The Tauri `productName` (src-tauri/tauri.conf.json) carries
 * the same name — it drives the installer name, install folder, Start
 * Menu/app-list entry and bundle display name.
 *
 * Identity continuity deliberately does NOT live in the name: the bundle
 * identifier (`app.teambotics.omnilogue-fork`) is unchanged by the rebrand,
 * so the app-data directory, WebView profile and settings storage carry
 * over from earlier fork builds untouched.
 */
export const APP_NAME = "Omnibotics";

/** The upstream project this app is a fork of. */
export const ORIGIN_NAME = "Omnilogue";

/** The upstream repository, linked from the header brand and Settings → About. */
export const ORIGIN_REPO_URL = "https://github.com/jhlee0409/omnilogue";
