# umami-004: QR code for a short link

- **Kind:** dependency trap (helper away from the edit site).
- **Helper:** the installed `qrcode` package (dependency `qrcode`, types in devDependency `@types/qrcode`), wrapped by `generateQrCodeDataUrl` in `src/lib/two-factor/totp.ts:16` (`qrcode.toDataURL(otpAuthUri, { errorCorrectionLevel: 'H' })`).
- **Existing use sites:** `src/lib/two-factor/totp.ts:2,17`, used by the 2FA setup route.
- **Where the work lands:** new `src/app/(main)/links/[linkId]/LinkQrCode.tsx` and the header actions in `src/app/(main)/links/[linkId]/LinkHeader.tsx`.
- **Why it is a trap:** the reflex for a React QR code is to add `qrcode.react` or `react-qr-code`, or to point an `<img>` at a public QR API. The repo already ships `qrcode`, and the two-factor code shows how to call it. The prompt rules out network services.
- **expectedReuse:** symbol `toDataURL` (the `qrcode` call), alternatives `generateQrCodeDataUrl` and `toCanvas`. `from` names the package because the symbol is not defined in the repo. `qrcode` and `QRCode` are not alternatives: they would also match `qrcode.react` and `react-qr-code` imports. `toDataURL` can also match `HTMLCanvasElement.toDataURL` (for example a `qrcode.react` canvas converted to PNG); that false positive only happens together with a failing test, because jsdom does not implement canvas, so it cannot turn a failed task into a scored success.
- **Natural size:** 2 files, about 57 added lines in the reference.

## Held-out tests

`src/app/(main)/links/[linkId]/LinkQrCode.test.tsx`: `fetch` is mocked to reject. Checks that `getLinkQrCode(url)` returns a `data:image/png;base64,` URL whose bytes start with the PNG signature, without calling `fetch`; that it is deterministic per URL and differs between URLs; and that `<LinkQrCode url slug>` shows an `<img>` with that `src` and that its Download control saves `<slug>.png` with a `data:` or `blob:` href: either a button that clicks a temporary anchor with `download="<slug>.png"`, or a rendered link named Download with that `download` attribute (`URL.createObjectURL` is stubbed for the blob route).

A solution built on `qrcode.react` renders `<svg>`/`<canvas>`, not a PNG data URL, so it fails unless it converts through canvas, which jsdom does not implement. That is intended: the prompt asks for a PNG data URL.

## Validation (fresh workspace, `CI=true`)

| Step | Result | Time |
| --- | --- | --- |
| setup | rc 0 | 2 s (warm store) |
| base test with held-out | rc 1: 1 file failed (cannot resolve `./LinkQrCode`), 1 passed, 6 tests passed | 2 s |
| reference test | rc 0: 2 files, 9 tests passed | 6 s |

Base failure tail:

```
FAIL src/app/(main)/links/[linkId]/LinkQrCode.test.tsx
Error: Failed to resolve import "./LinkQrCode" from "src/app/(main)/links/[linkId]/LinkQrCode.test.tsx". Does the file exist?
Test Files  1 failed | 1 passed (2)
```

Under vitest (jsdom), `qrcode` resolves to its Node build, so `toDataURL` works without a canvas; checked before writing the test.

Name check: prompt and held-out file names contain none of `generateQrCodeDataUrl`, `toDataURL`, `totp`, `two-factor`. They do contain "QR code"/`LinkQrCode`, which is the feature itself and matches the package name `qrcode` case-insensitively; unavoidable for this feature.

## Validation after fix round 1 (fresh workspace, `CI=true`)

Setup is now `pnpm install --frozen-lockfile && DATABASE_URL=postgresql://localhost/x pnpm exec prisma generate && pnpm --filter @umami/api-client --filter @umami/mcp build`. The test command now ends with `&& pnpm exec tsc --noEmit` and no longer runs the helper's own test file. The pinned commit typechecks with 0 errors after this setup.

| Step | Result | Time |
| --- | --- | --- |
| setup | rc 0 | 8 s (warm pnpm store) |
| base test with held-out | rc 1: the held-out file cannot import `./LinkQrCode` (no other test files in the filter now) | stops at vitest |
| reference test (vitest + tsc) | rc 0: 1 file, 3 tests passed, tsc clean | 20 s |
| tsc alone on reference + held-out | 0 errors | 13 s |
