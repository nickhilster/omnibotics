# Transcript scrolling troubleshooting

## “An unexpected error occurred” while scrolling a chat

Observed on Linux with WebKitGTK. Some short chats showed a bottom-right toast and stopped accepting wheel movement near the top. Nik confirmed the fix on the device.

### Cause and fix

The wheel transaction checks that rendered rows cover the destination before moving the viewport. The virtualizer's `scrollMargin` accounts for the list header, but the viewport can also contain padding or other content before the list. In the captured case, the margin was 55px and the first row started at 156px in scroll coordinates. The check treated the intervening space as missing row coverage, rolled back the scroll and showed the generic toast.

`useTranscriptWheelTransaction.ts` now checks the physical origin of the list when the first row is mounted. It verifies the row's index, key, positioning and measured location before using that origin for coverage. Genuine gaps and render failures still use the existing failure path.

### If it happens again

1. Note whether it happens near the top or bottom, the OS, display scaling and whether the chat is short or paginated.
2. Inspect `src/components/MessageViewer/hooks/useTranscriptWheelTransaction.ts` in `useTranscriptWheelBoundary`. The failure toast can also indicate a real render exception.
3. For a coverage failure, compare the destination, `coveredUntil`, `neededUntil`, `scrollMargin`, and each mounted row's bounding rectangle converted to scroll coordinates. Compare the first row with its relative parent's physical origin, including the top border. Keep any diagnostic logs limited to geometry and indices.
4. Reproduce the geometry in `src/test/useMessageVirtualization.wheel.test.tsx`. The test named “scrolls across content above the list when the viewport has additional top padding” covers this case. Preserve the tests that reject real interior gaps.

Run the focused checks from the repository root.

```bash
pnpm exec vitest run src/test/useMessageVirtualization.wheel.test.tsx src/test/useTranscriptWheelTransaction.lifecycle.test.tsx
pnpm typecheck
```
