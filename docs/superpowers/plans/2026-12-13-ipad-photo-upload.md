# iPad Scratchpad — Camera & Photo Upload Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enable the `ipad-scratchpad` community plugin (v0.6.3 → v0.7.0) to capture photos directly with the iPad's camera or pick photos from the Photo Library in both Scratchpad and Exam Paper modes, persist them across Safari tab reloads via IndexedDB, upload them as JPEG images alongside PNG ink pages, fix host marked-PDF compatibility in `src/server/practice-bank.ts`, and install the updated plugin locally.

**Architecture:** The iPad web app (`pad/photo.ts`, `pad/pad.ts`, `pad/pad.css`) adds 1-tap Camera (`capture="environment"`) and multi-select Photos (`multiple`) triggers feeding a standalone photo strip above the canvas pages. Photos are scaled to ≤2000 px, encoded as JPEG with an adaptive size cap, stored in IndexedDB (`lhpad.photos.v1`) with ID-only `localStorage` pointers, and exported ahead of ink pages on Attach/Hand-in. The plugin backend (`src/image.ts`, `src/backend.ts`, `src/paper.ts`) sniffs real PNG/JPEG bytes and dimensions, and `src/server/practice-bank.ts` detects `.jpg`/`.png` MIME types and preserves full page height for stroke-free photo pages in marked PDFs.

**Tech Stack:** TypeScript, Node.js (`node:test`, `tsx`), esbuild (`safari16` / `es2022` / `node22`), HTML5 Canvas & IndexedDB, LearnHarness plugin SDK.

**Spec:** [ipad-photo-upload-design.md](file:///Users/isaacwu/.gemini/antigravity/brain/34f502c5-a594-48dc-84bf-c0efd58d9519/ipad-photo-upload-design.md) (copied to `docs/superpowers/specs/2026-12-13-ipad-photo-upload-design.md` inside the worktree in Task 1).

## Global Constraints

- Work exclusively inside a new git worktree branched off `feat/motion-visualizer` at `.worktrees/ipad-photo-upload` (excluded locally via `.git/info/exclude`); never modify uncommitted files on `main`.
- Target iPadOS 16+ Safari / Home Screen PWA over plain `http://` (no `getUserMedia`).
- Enforce `MAX_IMAGE_SIDE = 2000` px, `MAX_IMAGE_BASE64 = 6_000_000`, `MAX_PAGES = 12` per attach, `MAX_PAPER_PAGES = 60` per exam hand-in, and `MAX_BODY_BYTES = 80 MiB`.
- Server must sniff actual PNG/JPEG magic bytes and dimensions; never trust client-supplied `mimeType`, `width`, or `height`.
- Keep `pngSize` exported from `src/png.ts` and `src/backend.ts` for backwards compatibility.
- Bump plugin version from `0.6.3` to `0.7.0` in `manifest.json` and `package.json`; `install:local` must only replace `dist/` and never touch `data/`.

## Review Focus

1. **Real iPad Camera JPEGs with EXIF/APP1 headers before SOF0/SOF2** — `detectImage` must traverse arbitrary APP/EXIF/DQT/DHT/COM markers (and `0xFF` padding bytes) to read true dimensions without false rejections. *(Pinned in Task 2)*
2. **Client `mimeType` spoofing or non-canonical/corrupt base64** — `parsePages` and `parseHandIn` must derive `mimeType` solely from sniffed bytes and reject malformed/truncated/non-canonical base64. *(Pinned in Tasks 2 & 3)*
3. **Oversized high-detail photos exceeding `MAX_IMAGE_BASE64` even at JPEG 0.86** — client `encodeUnderLimit` must step down quality (`0.86 → 0.74 → 0.62 → 0.50`) and then scale dimensions (`0.75×`) until under the cap. *(Pinned in Task 5)*
4. **iPadOS Safari tab reload / pre-hydration race** — `localStorage` must never overwrite saved `photoIds` with `[]` before IndexedDB hydration resolves, and `send()` / `handInPaper()` must await hydration before checking content or exporting. *(Pinned in Task 5 & Task 6)*
5. **Exam Paper photo-only questions cropped to 20% or marked "not attempted"** — `usedHeight()` must return `1` when a page has zero strokes, `ipadPageMime()` must detect `.jpg` for `viewScanFromChat` & `recordAttemptFromChat`, and adding a photo in Exam Paper mode must set `firstStrokeAt`/`lastStrokeAt` and start the question clock. *(Pinned in Task 4 & Task 6)*

---

## File Structure

| File | Action | Responsibility |
|---|---|---|
| `plugins/ipad-scratchpad/src/shared.ts` | Modify | Export `ImageMimeType = "image/png" \| "image/jpeg"` and widen `PadPage.mimeType`. |
| `plugins/ipad-scratchpad/src/image.ts` | Create | `detectImage(base64)` validating canonical base64, PNG `IHDR`, and JPEG `SOF*` dimensions. |
| `plugins/ipad-scratchpad/src/png.ts` | Modify | Keep `pngSize(base64)` (delegating to `detectImage` or keeping exact PNG check). |
| `plugins/ipad-scratchpad/src/backend.ts` | Modify | Use `detectImage` in `parsePages`, re-export `detectImage` & `pngSize`, update `HANDWRITING_INSTRUCTIONS`. |
| `plugins/ipad-scratchpad/src/paper.ts` | Modify | Add `mimeType` to `SubmittedPage`, use `detectImage` in `parseHandIn`, write `.jpg`/`.png` in `writeHandIn`. |
| `src/server/practice-bank.ts` | Modify | Export `ipadPageMime(file)`, use it in `viewScanFromChat` & `recordAttemptFromChat`, return `1` in `usedHeight()` for stroke-free pages. |
| `plugins/ipad-scratchpad/pad/photo.ts` | Create | `PhotoItem` type, `fitDimensions`, `encodeUnderLimit`, `processPhotoFile`, `rotatePhoto`, IndexedDB `lhpad.photos.v1` store with graceful fallback. |
| `plugins/ipad-scratchpad/pad/pad.ts` | Modify | Camera & Photos toolbar buttons, photo strip, full-screen lightbox, Undo/Redo & `signature()` & `localStorage`/IDB hydration integration, Scratchpad & Exam Paper export/timer/cap wiring. |
| `plugins/ipad-scratchpad/pad/pad.css` | Modify | Styles for `.pad-photos`, `.pad-photo-card`, card actions, and `.pad-lightbox`. |
| `plugins/ipad-scratchpad/manifest.json` & `package.json` & `README.md` | Modify | Bump version to `0.7.0` and document Camera & Photo Library upload. |
| `plugins/ipad-scratchpad/tests/core.test.ts` | Modify | Tests for `detectImage` (PNG, baseline/EXIF/progressive JPEG, malformed/spoofed/truncated) and `parsePages`. |
| `plugins/ipad-scratchpad/tests/paper.test.ts` | Modify | Tests for JPEG and mixed PNG+JPEG hand-ins, `.jpg`/`.png` disk writes, updated empty-hand-in error. |
| `plugins/ipad-scratchpad/tests/photo.test.ts` | Create | Tests for `fitDimensions`, `encodeUnderLimit`, and IndexedDB fallback/hydration helper logic. |
| `tests/practice-orchestrator.test.ts` | Modify | Tests for `ipadPageMime` and `usedHeight` on stroke-free photo pages vs stroked pages. |

---

### Task 1: Isolated Git Worktree, Dependencies & Baseline Verification

**Files:**
- Modify (local git metadata only): `.git/info/exclude`
- Create (in worktree): `.worktrees/ipad-photo-upload/docs/superpowers/specs/2026-12-13-ipad-photo-upload-design.md`
- Create (in worktree): `.worktrees/ipad-photo-upload/docs/superpowers/plans/2026-12-13-ipad-photo-upload.md`

**Interfaces:**
- Consumes: Branch `feat/motion-visualizer` (`578f48a9`).
- Produces: Clean worktree `.worktrees/ipad-photo-upload` on new branch `feat/ipad-photo-upload` with plugin dependencies installed and `.sdk` generated.

- [ ] **Step 1: Exclude `.worktrees/` locally and create worktree off `feat/motion-visualizer`**
  - Append `.worktrees/` to `.git/info/exclude` if not already present.
  - Run: `git worktree add -b feat/ipad-photo-upload .worktrees/ipad-photo-upload feat/motion-visualizer`
  - Verify `git status` in the main repo root shows no new untracked files.

- [ ] **Step 2: Install plugin dependencies, generate `.sdk`, and verify baseline tests pass**
  - In `.worktrees/ipad-photo-upload/plugins/ipad-scratchpad`:
    - Symlink or install `node_modules` (note: sandbox has no network — reuse existing `plugins/ipad-scratchpad/node_modules` and root `node_modules` via copy/symlink if `npm ci` cannot reach registry, or `npm ci --offline` if cached; check `npm run sdk && npm run typecheck && npm test`).
  - Expected: All existing tests in `plugins/ipad-scratchpad` pass (`0` failures) and `tsc --noEmit` exits `0`.

- [ ] **Step 3: Copy spec and plan into the worktree and commit**
  - Copy the approved spec to `docs/superpowers/specs/2026-12-13-ipad-photo-upload-design.md` and this plan to `docs/superpowers/plans/2026-12-13-ipad-photo-upload.md` inside `.worktrees/ipad-photo-upload`.
  - Commit: `docs(ipad-scratchpad): add camera and photo upload design spec and plan`.

---

### Task 2: Multi-Format Image Validation (`shared.ts`, `image.ts`, `png.ts`)

**Files:**
- Modify: `plugins/ipad-scratchpad/src/shared.ts`
- Create: `plugins/ipad-scratchpad/src/image.ts`
- Modify: `plugins/ipad-scratchpad/src/png.ts`
- Test: `plugins/ipad-scratchpad/tests/core.test.ts`

**Interfaces:**
- Consumes: `MAX_IMAGE_BASE64` from `./shared.ts`.
- Produces:
  - `export type ImageMimeType = "image/png" | "image/jpeg";` in `src/shared.ts`
  - `PadPage.mimeType: ImageMimeType` in `src/shared.ts`
  - `export interface DetectedImage { mimeType: ImageMimeType; width: number; height: number }` in `src/image.ts`
  - `export function detectImage(base64: string): DetectedImage | null` in `src/image.ts`
  - `export function pngSize(base64: string): { width: number; height: number } | null` in `src/png.ts` (unchanged signature)

- [ ] **Step 1: Write the failing tests in `plugins/ipad-scratchpad/tests/core.test.ts`**
  Add tests for `detectImage` covering:
  - Valid PNG header → `{ mimeType: "image/png", width: 1200, height: 900 }`.
  - Valid baseline JPEG (`SOF0` `0xFFC0`) preceded by an `APP1` EXIF segment + `0xFF` marker padding → `{ mimeType: "image/jpeg", width: 1600, height: 1200 }`.
  - Valid progressive JPEG (`SOF2` `0xFFC2`) → `{ mimeType: "image/jpeg", width: 800, height: 600 }`.
  - Rejects (`null`): empty string, non-canonical base64 (whitespace / wrong padding), truncated JPEG (cuts off mid-segment or before SOF), JPEG hitting `SOS` (`0xDA`) or `EOI` (`0xD9`) before SOF, JPEG with zero width/height, random bytes, and strings exceeding `MAX_IMAGE_BASE64`.
  - `pngSize` continues returning `{ width, height }` for PNG and `null` for JPEG.

- [ ] **Step 2: Run test to verify it fails**
  - Run: `npm test` in `plugins/ipad-scratchpad`
  - Expected: FAIL (`Cannot find module '../src/image.ts'`).

- [ ] **Step 3: Implement `ImageMimeType`, `detectImage`, and keep `pngSize`**
  - In `src/shared.ts`: export `ImageMimeType = "image/png" | "image/jpeg"` and update `PadPage.mimeType`.
  - In `src/image.ts`: implement `detectImage(base64: string): DetectedImage | null`:
    - Validate `typeof base64 === "string"`, `base64.length > 0 && base64.length <= MAX_IMAGE_BASE64`, canonical base64 regex `/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/`, and `buf.toString("base64") === base64`.
    - PNG branch: 8-byte signature + `IHDR` at byte 12, read `UInt32BE` width/height (must be `>= 1`).
    - JPEG branch: SOI `FF D8`, loop marker segments: skip `0xFF` fill bytes; reject `0xD9` (EOI) / `0xDA` (SOS); skip standalone `0x01` and `0xD0..0xD8`; for SOF markers (`0xC0..0xC3`, `0xC5..0xC7`, `0xC9..0xCB`, `0xCD..0xCF`) read 16-bit segment length (≥ 7), `height = UInt16BE(pos + 3)`, `width = UInt16BE(pos + 5)`, return if both ≥ 1; otherwise read 16-bit length (≥ 2, within bounds) and advance.
  - Keep `src/png.ts` exporting `pngSize` (returning `{ width, height }` for PNG only, `null` for JPEG/other).

- [ ] **Step 4: Run tests and typecheck**
  - Run: `npm run typecheck && npm test` in `plugins/ipad-scratchpad`
  - Expected: PASS.

- [ ] **Step 5: Commit**
  - `git add plugins/ipad-scratchpad/src/shared.ts plugins/ipad-scratchpad/src/image.ts plugins/ipad-scratchpad/src/png.ts plugins/ipad-scratchpad/tests/core.test.ts`
  - `git commit -m "feat(ipad-scratchpad): validate PNG and JPEG images in detectImage"`

---

### Task 3: Plugin Backend & Exam Paper Hand-In JPEG Support (`backend.ts`, `paper.ts`)

**Files:**
- Modify: `plugins/ipad-scratchpad/src/backend.ts`
- Modify: `plugins/ipad-scratchpad/src/paper.ts`
- Test: `plugins/ipad-scratchpad/tests/core.test.ts`
- Test: `plugins/ipad-scratchpad/tests/paper.test.ts`

**Interfaces:**
- Consumes: `detectImage`, `ImageMimeType` from `./image.ts` and `./shared.ts`.
- Produces:
  - `parsePages(body: unknown): PadPage[]` in `src/backend.ts` (accepts PNG & JPEG, derives `mimeType` from `detectImage`)
  - `export { detectImage } from "./image.ts"` and `export { pngSize } from "./png.ts"` in `src/backend.ts`
  - `SubmittedPage` with `mimeType: ImageMimeType` in `src/paper.ts`
  - `parseHandIn(body: unknown, paper: ActivePaper): PaperHandIn` and `writeHandIn(...)` writing `q<n>-p<k>.png` or `q<n>-p<k>.jpg`

- [ ] **Step 1: Write the failing tests in `tests/core.test.ts` and `tests/paper.test.ts`**
  - In `tests/core.test.ts`:
    - `parsePages({ pages: [{ data: jpeg(1600, 1200) }] })` returns `mimeType: "image/jpeg"`, `width: 1600`, `height: 1200`.
    - `parsePages({ pages: [{ data: jpeg(800, 600), mimeType: "image/png" }] })` ignores the spoofed `mimeType` and returns `"image/jpeg"`.
    - `parsePages({ pages: [{ data: jpeg(2001, 1000) }] })` throws matching `/larger than 2000/`.
    - `parsePages({ pages: [{ data: "not-an-image" }] })` throws matching `/valid PNG or JPEG/`.
  - In `tests/paper.test.ts`:
    - Update empty-pages assertion from `/Write an answer/` to `/Write or photograph an answer/`.
    - Hand-in with Q1 having a JPEG photo (`scale: 1, pageId: "photo1"`) and a PNG ink page (`scale: 1.6, pageId: "pg1"`): `writeHandIn` writes `q1-p1.jpg` and `q1-p2.png`, `timeline.json` records exact filenames `q1-p1.jpg` and `q1-p2.png`, and `written.pages === 2`.
    - Oversized JPEG (`2001 × 1000`) in `parseHandIn` throws.

- [ ] **Step 2: Run tests to verify they fail**
  - Run: `npm test` in `plugins/ipad-scratchpad`
  - Expected: FAIL on the new JPEG assertions.

- [ ] **Step 3: Update `src/backend.ts` and `src/paper.ts`**
  - In `src/backend.ts`:
    - Import & re-export `detectImage` from `./image.ts` (keep `pngSize` re-export).
    - Update `parsePages` to call `detectImage(data)`, check `width/height` in `1..MAX_IMAGE_SIDE`, set `mimeType: info.mimeType`.
    - Update `HANDWRITING_INSTRUCTIONS` to mention both handwritten iPad pages and photographed paper working/diagrams/printed material.
  - In `src/paper.ts`:
    - Add `mimeType: ImageMimeType` to `SubmittedPage`.
    - Update `parseHandIn` to use `detectImage(p.data)` and throw `"Write or photograph an answer first."` when no pages exist across all questions.
    - Update `writeHandIn` to choose `ext = p.mimeType === "image/jpeg" ? "jpg" : "png"` and write `q${q.n}-p${i + 1}.${ext}`.

- [ ] **Step 4: Run tests and typecheck**
  - Run: `npm run typecheck && npm test` in `plugins/ipad-scratchpad`
  - Expected: PASS.

- [ ] **Step 5: Commit**
  - `git add plugins/ipad-scratchpad/src/backend.ts plugins/ipad-scratchpad/src/paper.ts plugins/ipad-scratchpad/tests/core.test.ts plugins/ipad-scratchpad/tests/paper.test.ts`
  - `git commit -m "feat(ipad-scratchpad): accept JPEG photos in attach and exam paper hand-in"`

---

### Task 4: Host Exam Paper Compatibility (`src/server/practice-bank.ts`)

**Files:**
- Modify: `src/server/practice-bank.ts`
- Test: `tests/practice-orchestrator.test.ts`

**Interfaces:**
- Consumes: `ipadPages` entry shape from `src/server/practice-ipad.ts`.
- Produces:
  - `export function ipadPageMime(file: string): "image/png" | "image/jpeg"` in `src/server/practice-bank.ts`
  - Updated `usedHeight(entry, annotations)` returning `1` when `entry.question.strokes` has no strokes for `entry.page.pageId`

- [ ] **Step 1: Write the failing test in `tests/practice-orchestrator.test.ts`**
  - Import `ipadPageMime` and `usedHeight` from `../src/server/practice-bank.ts`.
  - Assert `ipadPageMime("q1-p1.jpg") === "image/jpeg"`, `ipadPageMime("/tmp/q1-p1.JPEG") === "image/jpeg"`, `ipadPageMime("q1-p1.png") === "image/png"`.
  - Assert `usedHeight` returns `1` for a page whose `pageId` has zero strokes in `question.strokes` (both with `[]` annotations and with a top annotation at `y: 10`), while still returning `< 0.5` for a stroked page whose strokes end near the top.

- [ ] **Step 2: Run test to verify it fails**
  - Run: `npx tsx --test tests/practice-orchestrator.test.ts` in `.worktrees/ipad-photo-upload`
  - Expected: FAIL (`ipadPageMime` not exported / `usedHeight` returns `0.05` instead of `1`).

- [ ] **Step 3: Implement `ipadPageMime` and update `usedHeight`, `viewScanFromChat`, `recordAttemptFromChat` in `src/server/practice-bank.ts`**
  - Export `ipadPageMime(file: string): "image/png" | "image/jpeg"` matching `/\.jpe?g$/i`.
  - In `usedHeight(entry, annotations)`: check `const hasStrokes = entry.question.strokes.some((s) => s.page === entry.page.pageId); if (!hasStrokes) return 1;` before computing `bottom`.
  - In `viewScanFromChat` and `recordAttemptFromChat`: replace hardcoded `"image/png"` when reading `entry.file` with `ipadPageMime(entry.file)` (note: `withGrid` still outputs PNG, so its returned `{ mimeType: "image/png" }` stays `"image/png"`).

- [ ] **Step 4: Run host practice tests and typecheck**
  - Run: `npx tsx --test tests/practice-orchestrator.test.ts tests/practice-panel-handin.test.ts` in `.worktrees/ipad-photo-upload`
  - Expected: PASS.

- [ ] **Step 5: Commit**
  - `git add src/server/practice-bank.ts tests/practice-orchestrator.test.ts`
  - `git commit -m "fix(practice): support JPEG iPad hand-in pages and keep full height for photo pages"`

---

### Task 5: iPad Client Photo Processing & IndexedDB Persistence (`pad/photo.ts`)

**Files:**
- Create: `plugins/ipad-scratchpad/pad/photo.ts`
- Test: `plugins/ipad-scratchpad/tests/photo.test.ts`

**Interfaces:**
- Consumes: `MAX_IMAGE_BASE64`, `MAX_IMAGE_SIDE` from `../src/shared.ts`.
- Produces (exported from `pad/photo.ts`):
  - `export interface PhotoItem { readonly id: string; readonly mimeType: "image/jpeg"; readonly data: string; readonly width: number; readonly height: number; readonly addedAt: number }`
  - `export function fitDimensions(width: number, height: number, maxSide?: number): { width: number; height: number }`
  - `export function encodeUnderLimit(width: number, height: number, encode: (w: number, h: number, quality: number) => string, maxBase64?: number): { data: string; width: number; height: number }`
  - `export function processPhotoFile(file: File, makeId: () => string): Promise<PhotoItem>`
  - `export function rotatePhoto(photo: PhotoItem, makeId: () => string): Promise<PhotoItem>`
  - `export function putPhoto(photo: PhotoItem): Promise<void>`
  - `export function getPhotosByIds(ids: readonly string[]): Promise<Map<string, PhotoItem>>`
  - `export function prunePhotos(keepIds: ReadonlySet<string>): Promise<void>`

- [ ] **Step 1: Write the failing unit tests in `plugins/ipad-scratchpad/tests/photo.test.ts`**
  - `fitDimensions(4032, 3024, 2000)` → `{ width: 2000, height: 1500 }`.
  - `fitDimensions(1200, 1600, 2000)` → `{ width: 1200, height: 1600 }` (never upscales).
  - `fitDimensions(3000, 4000, 2000)` → `{ width: 1500, height: 2000 }`.
  - `fitDimensions(0, 100, 2000)` throws.
  - `encodeUnderLimit`: returns on first try at `0.86` when under limit; steps down through `[0.86, 0.74, 0.62, 0.5]` when oversized; scales dimensions by `0.75×` if still over limit at `0.5`; throws if image cannot fit even after shrinking.
  - `putPhoto` / `getPhotosByIds` / `prunePhotos`: resolve cleanly (empty map / no-op) when `globalThis.indexedDB` is undefined (Node / restricted Safari mode).

- [ ] **Step 2: Run test to verify it fails**
  - Run: `npm test` in `plugins/ipad-scratchpad`
  - Expected: FAIL (`Cannot find module '../pad/photo.ts'`).

- [ ] **Step 3: Implement `plugins/ipad-scratchpad/pad/photo.ts`**
  - Implement pure `fitDimensions` and `encodeUnderLimit`.
  - Implement `decodeImageSource(blob)` trying `createImageBitmap(blob)` first and falling back to `URL.createObjectURL` + `Image` load/decode (always releasing bitmap via `.close()` and revoking object URL in `finally`).
  - Implement `renderJpeg(source, w, h, rotate90, initialQuality)` filling white `#ffffff` background on offscreen canvas and using `encodeUnderLimit` with `canvas.toDataURL("image/jpeg", q).split(",")[1]!`.
  - Implement `processPhotoFile(file, makeId)` (starts at quality `0.86`) and `rotatePhoto(photo, makeId)` (draws rotated `Math.PI / 2` clockwise with swapped `height × width`, starts at quality `0.90`).
  - Implement IndexedDB wrapper for DB `"lhpad.photos.v1"`, version `1`, store `"photos"` (`keyPath: "id"`), with lazy cached `openDb()` and `try/catch` fallback so unavailable/blocked IndexedDB never throws out of `putPhoto`, `getPhotosByIds`, or `prunePhotos`.

- [ ] **Step 4: Run tests and typecheck**
  - Run: `npm run typecheck && npm test` in `plugins/ipad-scratchpad`
  - Expected: PASS.

- [ ] **Step 5: Commit**
  - `git add plugins/ipad-scratchpad/pad/photo.ts plugins/ipad-scratchpad/tests/photo.test.ts`
  - `git commit -m "feat(ipad-scratchpad): add client photo resize/JPEG encoder and IndexedDB store"`

---

### Task 6: iPad Client UI, Undo/Redo, Scratchpad & Exam Paper Integration (`pad.ts`, `pad.css`, metadata)

**Files:**
- Modify: `plugins/ipad-scratchpad/pad/pad.ts`
- Modify: `plugins/ipad-scratchpad/pad/pad.css`
- Modify: `plugins/ipad-scratchpad/manifest.json`
- Modify: `plugins/ipad-scratchpad/package.json`
- Modify: `plugins/ipad-scratchpad/README.md`

**Interfaces:**
- Consumes: `PhotoItem`, `processPhotoFile`, `rotatePhoto`, `putPhoto`, `getPhotosByIds`, `prunePhotos` from `./photo.ts`; `MAX_PAGES`, `MAX_PAPER_PAGES` from `../src/shared.ts`.
- Produces: Complete iPad web app bundle (`dist/pad/pad.js`, `dist/pad/pad.css`) at version `0.7.0`.

- [ ] **Step 1: Wire photo state, undo/redo, persistence & pre-hydration guard in `pad/pad.ts`**
  - Add `photos: PhotoItem[] = []` alongside `pages: Page[]`.
  - Widen `undoStack` / `redoStack` to `Snap[]` where `interface Snap { pages: Page[]; photos: PhotoItem[] }`; update `snapshot()`, `commit()`, `commitStroke()`, `undo()`, `redo()`, `PaperQ`, and `scratch`.
  - Update `signature()` to include photo IDs (`pages...` + `#` + `photos.map(p => p.id).join(",")`).
  - Replace `hasInk()` with `hasContent()` (`pages.some(p => p.strokes.length > 0) || photos.length > 0`) and `runHasInk()` with `runHasContent()`.
  - Extend `Saved` and `PAPER_STORE` JSON shapes with optional `photoIds?: string[]` (backwards compatible with existing saved state).
  - Track `pendingScratchPhotoIds: string[]` and per-question `pendingPaperPhotoIds` during async startup hydration (`hydrationPromise`):
    - While hydrating, `save()` preserves unhydrated IDs so `localStorage` is never clobbered with `[]`.
    - Once hydrated, merge hydrated photos ahead of any newly captured photos, re-render strip & attach state, and call `prunePhotos(allReferencedIds)`.
    - Flush `localStorage` immediately (in addition to `putPhoto(photo)`) whenever a photo is added, rotated, or removed; await `hydrationPromise` at the start of `send()` and `handInPaper()`.

- [ ] **Step 2: Add Camera & Photos toolbar controls, photo strip, and full-screen lightbox in `pad/pad.ts` & `pad/pad.css`**
  - Add `CAMERA`, `PHOTOS`, and `ROTATE` SVG icons matching existing `icon(...)` helper.
  - Add hidden `<input type="file" accept="image/*" capture="environment">` (`cameraInput`) and `<input type="file" accept="image/*" multiple>` (`libraryInput`), plus toolbar buttons `cameraBtn` ("Take photo") and `libraryBtn` ("Choose photos") inside `.pad-tools` (between settings and undo/redo, hidden/disabled when `onCover`).
  - Handle `change` on both inputs: read `Array.from(input.files ?? [])`, immediately reset `input.value = ""`, check remaining photo budget (`MAX_PAGES` in scratchpad; `MAX_PAPER_PAGES` across all questions in paper mode), decode/encode sequentially with `"Adding photo…"` toast, persist each via `await putPhoto(item)`, commit into `photos`, and in Exam Paper mode record activity (`firstStrokeAt ??= now`, `lastStrokeAt = now`, `runningSince ??= now`, `paperEvent("photo")`, `renderPaperClocks()`, `renderPaperBar()`).
  - Render `.pad-photos` section inside `.pad-scroller` between `questionCard` and `pageList` (hidden when `photos.length === 0 || onCover`), showing count header and `.pad-photo-card` items (thumbnail button opening `.pad-lightbox`, rotate ↻ button calling `rotatePhoto` + `putPhoto` + `commit`, remove × button calling `commit`).
  - Implement `.pad-lightbox` overlay with full-res image preview, Rotate, Remove, Close button, backdrop-click / Escape dismiss.
  - Style `.pad-photos`, `.pad-photo-card`, and `.pad-lightbox` in `pad/pad.css` using existing CSS variables.

- [ ] **Step 3: Wire export, limits, Clear, and acceptance clearing in `pad/pad.ts`**
  - `exportPages()` (Scratchpad): export `photos` first (`{ data, width, height }`), then non-empty ink `pages`; check combined count ≤ `MAX_PAGES` before sending (toast `"At most 12 pages and photos per attach."` if exceeded).
  - `handInPaper()` (Exam Paper): per question, export `q.photos` (`{ data, width, height, scale: 1, pageId: photo.id }`) followed by non-empty ink `q.pages`; check combined count across all questions ≤ `MAX_PAPER_PAGES` before sending; update confirm dialog to treat `q.firstStrokeAt || q.photos.length > 0` as attempted.
  - `send()` empty-content toast: `"Write or add a photo first."`.
  - `Clear` button confirmation: adapts to ink-only / photos-only / both, and commits `{ pages: [blankPage()], photos: [] }`.
  - `accepted` SSE handler: when `lastAttach.signature === signature()`, clear both `pages = [blankPage()]` and `photos = []` and reset undo/redo.

- [ ] **Step 4: Bump version to `0.7.0` and update `README.md`**
  - Update `"version": "0.7.0"` in `plugins/ipad-scratchpad/manifest.json` and `plugins/ipad-scratchpad/package.json`.
  - Update `plugins/ipad-scratchpad/README.md` to document the Camera & Photo Library buttons (both Scratchpad and Exam Paper mode).

- [ ] **Step 5: Verify plugin typecheck, tests, and esbuild bundle**
  - Run: `npm run typecheck && npm test && npm run build` in `.worktrees/ipad-photo-upload/plugins/ipad-scratchpad`
  - Expected: `tsc --noEmit` exits `0`, all tests pass, `dist/` builds cleanly with zero unexpected inputs.

- [ ] **Step 6: Commit**
  - `git add plugins/ipad-scratchpad/pad/pad.ts plugins/ipad-scratchpad/pad/pad.css plugins/ipad-scratchpad/manifest.json plugins/ipad-scratchpad/package.json plugins/ipad-scratchpad/README.md`
  - `git commit -m "feat(ipad-scratchpad): add camera and photo library upload UI (0.7.0)"`

---

### Task 7: Full Verification & Local Plugin Install

**Files:**
- Install target: `~/Library/Application Support/LearnHarness/data/plugins/ipad-scratchpad/dist/`

**Interfaces:**
- Consumes: Built `plugins/ipad-scratchpad/dist/` from Task 6 and host fix from Task 4.
- Produces: Verified branch `feat/ipad-photo-upload` and locally installed plugin v0.7.0.

- [ ] **Step 1: Run full plugin + host verification suite in the worktree**
  - In `.worktrees/ipad-photo-upload/plugins/ipad-scratchpad`: `npm run typecheck && npm test && npm run build`
  - In `.worktrees/ipad-photo-upload`: `npx tsx --test tests/practice-orchestrator.test.ts tests/practice-panel-handin.test.ts` and `npx tsc --noEmit` (or repo's typecheck script).
  - Verify `git status` in main repo root (`/Users/isaacwu/Desktop/code/learnharness`) is untouched.

- [ ] **Step 2: Install built plugin locally**
  - Run `node scripts/install.mjs` from `.worktrees/ipad-photo-upload/plugins/ipad-scratchpad` (only this install command requires unsandboxed write access to `~/Library/Application Support/LearnHarness/data/plugins/ipad-scratchpad`).
  - Verify installed `~/Library/Application Support/LearnHarness/data/plugins/ipad-scratchpad/dist/manifest.json` reports `"version": "0.7.0"` and sibling `data/` (pairing config) is untouched.
