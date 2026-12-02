# excalidraw-006: scene to Mermaid flowchart

- **Kind:** oversized (natural size over 200 source lines), with expected reuse.
- **Helpers (scored):**
  - `getBoundTextElement` in `packages/element/src/textElement.ts:347` (pinned commit `ea74995a`): the label of a shape or arrow. About 85 references across `packages/`.
  - `getFrameLikeTitle` in `packages/element/src/frame.ts:1102`: the frame's shown name with the "Frame" / "AI Frame" defaults. Used in `packages/excalidraw/components/App.tsx:2227`, `packages/excalidraw/scene/export.ts:164`.
  - `toValidURL` in `packages/common/src/url.ts:21` (alternative: `normalizeLink`, `url.ts:5`): sanitizes links with `@braintree/sanitize-url`; `javascript:` becomes `about:blank`. Used in `packages/excalidraw/renderer/staticSvgScene.ts`, `packages/excalidraw/data/library.ts`, `App.tsx`.
- **Secondary reuse (not scored):** `isTransparent` (`packages/common/src/colors.ts:389`), `arrayToMap` (`packages/common/src/utils.ts:600`), `isFrameLikeElement`, `isArrowElement`, `DEFAULT_ELEMENT_PROPS.strokeColor`.
- **Where the work lands:** a new `packages/excalidraw/data/mermaid.ts` (named in the prompt); the new `actionCopyAsMermaid` in `packages/excalidraw/actions/actionClipboard.tsx`, exported from `actions/index.ts`, with `copyAsMermaid` added to `ActionName` in `actions/types.ts`; the canvas context menu in `components/App.tsx`; `labels.copyAsMermaid` in `locales/en.json`; the reference also updates `tests/__snapshots__/contextmenu.test.tsx.snap` (the canvas context menu items are part of the snapshotted app state), which the test command does not run. None of the helpers is in those folders.
- **Why a lazy agent duplicates:** each helper is small enough to inline: `boundElements.find(e => e.type === "text")` plus a map lookup, `frame.name ?? "Frame"` (which misses "AI Frame"), and a `startsWith("javascript:")` check (which misses the other unsafe schemes `sanitizeUrl` catches).
- **Surface widened in fix round 1:** free-standing text nodes (`n1>"text"]`), `linkStyle` for colored edges, and the "Copy to clipboard as Mermaid" action wired into the canvas context menu.
- **Natural size:** the reference has 258 source lines (`mermaid.ts` 220, `actionClipboard.tsx` 33, `App.tsx` 2, `actions/index.ts` 1, `actions/types.ts` 1, `en.json` 1), plus 15 snapshot lines. The held-out tests are 337 lines (`tests/data/flowchartText.test.ts`) and 110 lines (`tests/flowchartCopy.test.tsx`).
- **Test notes:** `flowchartCopy.test.tsx` stubs `navigator.clipboard` in `vi.hoisted` with a `writeText` that records each text into a hoisted array, and the tests assert on that array. jsdom has no clipboard, and the copy actions' predicates check `probablySupportsClipboardWriteText`. Copying through `copyTextToSystemClipboard` (which falls back to `navigator.clipboard.writeText`) and writing directly with `navigator.clipboard.writeText` both pass; both paths were checked. The test command does not include `tests/contextmenu.test.tsx`: the new menu entry changes that file's snapshot, and a correct solution with other keywords or an icon would fail it, while the agent cannot run `vitest -u`. The reference still updates the snapshot.
- **Reference:** `reference.patch` (new `mermaid.ts`, action, wiring, en string, snapshot update).

## Validation (fix round 2, 2026-12-01, no agent runs)

Fresh workspace per the harness (`git init`, `git fetch --depth=1 --no-tags` of the pinned commit, `git checkout --detach FETCH_HEAD`), commands run with `CI=true`.

| Step | Result |
| --- | --- |
| Setup (`yarn install --frozen-lockfile`) | exit 0, 10 s (warm yarn cache; about 69 s cold) |
| Base test with held-out files | exit 1 (FAIL), 5 s: Test Files  2 failed \| 3 passed (5); Tests  4 failed \| 82 passed (86); `Error: Failed to resolve import "../../data/mermaid"` (flowchartText.test.ts); flowchartCopy.test.tsx: 2x `TypeError: Cannot read properties of undefined (reading 'navigation')`, 1x `reading 'name'`, 1x `AssertionError: expected null not to be null` (no menu entry) |
| Test after `git apply reference.patch` | exit 0 (PASS), 15 s: Test Files  5 passed (5); Tests  98 passed (98); `tsc` done in 10.13s, no errors |
| Both clipboard paths | the action test passes with the reference (`copyTextToSystemClipboard`) and with the action changed to call `navigator.clipboard.writeText` directly |
| Loader (`loadTasks`) | loads with 2 held-out files |
| Grep of prompt and held-out file names for helper names and files | no matches |

## Changed after the baseline

The stub of `tests/flowchartCopy.test.tsx` gained a `write` method and, when jsdom has none, a `ClipboardItem` class, so a solution that copies with `navigator.clipboard.write([new ClipboardItem({ "text/plain": ... })])` is not failed by the stub: before, it had only `writeText`, and such a solution would have thrown. Both methods record into the same `copied` array and the assertions are unchanged. The three baseline patches use `copyTextToSystemClipboard`, which calls `writeText`, so none of them depends on the change. The full-check results of the 3 baseline rounds used the old held-out file; hidden-test results are computed by `bench rescore` with the new one. The edit was written without a workspace run: validate with `bench run --reference --task excalidraw-006` (the reference path) before relying on it.

### Validation of the clipboard paths (2026-12-02, harness 54f68ab, `--reference` with variant patches)

| Copy path in the action | Status | Full check | Hidden tests |
| --- | --- | --- | --- |
| `copyTextToSystemClipboard` (reference.patch) | ok | pass | pass |
| `navigator.clipboard.writeText(...)` | ok | pass | pass |
| `navigator.clipboard.write([new ClipboardItem({ "text/plain": new Blob([...]) })])` | ok | pass | pass |
