# excalidraw-001: readable text color on dark sticky notes

- **Kind:** reuse trap (helper in another package than the edit site).
- **Helper:** `isColorDark` in `packages/common/src/colors.ts:416` (pinned commit `ea74995a`), exported from `@excalidraw/common`. YIQ brightness via `tinycolor2`, with the editor's rules for empty, transparent and invalid colors.
- **Secondary reuse (not scored):** `normalizeStickyNoteBackgroundColor` in `packages/element/src/stickyNote.ts:76` maps missing or transparent backgrounds to the default note color, which the prompt asks for. Without it, `isColorDark("")` returns `true` (it assumes black), so a solution that calls `isColorDark` directly on the raw input fails the "missing background" test.
- **Existing use sites:** `ColorPicker/ColorPicker.tsx:311,337`, `ColorPicker/HotkeyLabel.tsx:18` (`isColorDark(color) ? "#fff" : "#000"`, the same decision), `ColorPicker/PickerColorList.tsx:101`, `ColorPicker/TopPicks.tsx:95`, `EyeDropper.tsx:163`, all under `packages/excalidraw/components/`.
- **Where the work lands:** `packages/element/src/stickyNote.ts`. The element package does not depend on `tinycolor2`, and nothing in `packages/element` checks color brightness today.
- **Why a lazy agent duplicates:** a luminance check is a classic three-line formula. In `packages/element` the agent has no color parser, so it either hand-parses hex (and then fails `navy` and `rgb(...)` inputs) or reaches for `tinycolor2`/a new color package. The helper lives in another package and is only used by React components.
- **Tests avoid mid-tones:** every test color is clearly light or dark under YIQ, WCAG relative luminance and HSL lightness, so any sensible brightness rule passes; what the tests check is the contract (parsing of named and `rgb()` colors, default-color fallback).
- **Natural size:** about 10 to 15 source lines plus tests.
- **Reference:** `reference.patch` (adds `getStickyNoteTextColor`, 15 lines).

## Validation (fix round 1, 2026-12-01, no agent runs)

Fresh workspace per the harness (`git init`, `git fetch --depth=1 --no-tags` of the pinned commit, `git checkout --detach FETCH_HEAD`), commands run with `CI=true`. Output tails are from this run's own logs.

| Step | Result |
| --- | --- |
| Setup (`yarn install --frozen-lockfile`) | exit 0, 10 s (warm yarn cache; about 69 s cold) |
| Base test with held-out files | exit 1 (FAIL), 19 s: Test Files  1 failed \| 40 passed (41); Tests  3 failed \| 1035 passed \| 35 skipped \| 1 todo (1074); 3x `TypeError: (0 , getStickyNoteTextColor) is not a function` |
| Test after `git apply reference.patch` | exit 0 (PASS), 29 s: Test Files  41 passed (41); Tests  1038 passed \| 35 skipped \| 1 todo (1074); `tsc` done in 11.21s, no errors |
| Loader (`loadTasks`) | loads with 1 held-out file |
| Grep of prompt and held-out file names for helper names and files | no matches |
