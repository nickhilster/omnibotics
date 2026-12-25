# Optional desktop companion

## Recommendation

Defer a companion window until the session-management view has been used in
practice. Keep Live activity useful on its own. If a compact companion is
later valuable, start with an optional Tauri window that consumes the same
read-only activity command and opens the existing session view. Keep it
disabled by default and provide an obvious close and reopen control.

An independently installed Boardy or Clawd on Desk could instead be explored
through its documented integration points. The Boardy checkout documents
provider hooks and polling, which can affect provider configuration. An
integration would need a verified, versioned interface for receiving the
specific read-only state we can supply. We have not established such a
contract for arbitrary Omnibotics sessions. Do not install hooks or forward
transcripts as part of this design.

## Platform considerations

| Platform | Feasibility and checks |
| --- | --- |
| Ubuntu GNOME / Wayland | The compositor controls placement and stacking. Tauri users have reported positioning and ordering failures on Wayland. Use a normal movable window as the fallback. Test focus and pointer handling on the actual desktop. |
| Windows | Tauri exposes always-on-top and cursor-event controls. Verify placement across DPI changes, focus restoration and input on multiple monitors. |
| macOS | Tauri exposes window controls. Verify Spaces behavior, focus, accessibility and pointer handling on an actual Mac. |

A click-through window can be difficult to recover or use with assistive
technology. Prefer an interactive, keyboard-accessible window. Any future
click-through mode needs a reliable tray or main-window recovery control.
These are feasibility findings, not device test results.

References include the [Tauri window API](https://v2.tauri.app/reference/javascript/api/namespacewindow/)
and the [Wayland positioning report](https://github.com/tauri-apps/tauri/issues/14913).

## Provenance

The Omnilogue fork retains its MIT license. The local Boardy checkout has a
Teambotics proprietary notice and includes a separate MIT notice for an
OpenClaw icon. Poko's notice and inherited licensing require review for each
asset and file before reuse. No Boardy/Poko code or artwork is included in
this design. Any later prototype should use original artwork or separately
cleared assets and the existing activity adapter.
