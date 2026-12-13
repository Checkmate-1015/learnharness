# iPad Scratchpad — Camera & Photo Upload Design

**Date:** 2026-12-13  
**Target branch:** New git worktree branched off `feat/motion-visualizer` (leaves uncommitted `main` untouched)  
**Scope:** `plugins/ipad-scratchpad` (v0.6.3 → v0.7.0) + host exam-paper compatibility fix in `src/server/practice-bank.ts` + local plugin install into `~/Library/Application Support/LearnHarness/data/plugins/ipad-scratchpad`

---

## 1. Intent & Why

Learners using the iPad Scratchpad plugin with LearnHarness sometimes work on physical paper, textbooks, or whiteboards and want to photograph their work with the iPad's camera (or upload existing photos from the iPad's Photo Library / Files) and send those photos straight into LearnHarness — both for normal chat/question answers and for Exam Practice Orchestrator papers — without leaving the iPad Scratchpad workflow.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
- **1-tap Camera & multi-select Photo Library controls** in the iPad toolbar:
  - Camera button (`<input type="file" accept="image/*" capture="environment">`) jumps directly to the rear camera in 1 tap.
  - Photo Library button (`<input type="file" accept="image/*" multiple>`) opens the native iPadOS picker to select one or more existing photos/files.
- **Standalone photo attachments** alongside Apple Pencil canvas pages:
  - Keep native photo aspect ratios (no forced portrait canvas cropping).
  - Preview photos in a dedicated strip on the iPad, tap to view full-screen, rotate 90° clockwise, or remove individually.
  - Send via existing **Attach** / **Attach & Submit** (Scratchpad) and **Hand in** (Exam Paper) flows, working with photos only, ink only, or both together.
- **Both modes supported:** Regular Scratchpad mode (`/api/attach`) and Exam Paper mode (`/api/paper/submit`), with per-question photo ownership and timer/attempted tracking in Exam Paper mode.
- **Resilient iPad persistence:** Store photo image data in IndexedDB so photos survive iPadOS Safari reloading or discarding the background tab while the native Camera app is open.
- **Fast, sharp uploads:** Resize photos client-side to ≤2000 px on the longest side and encode as JPEG (adaptive quality under the 4.5 MiB base64 cap), while keeping Apple Pencil ink pages as crisp PNGs.
- **Marked-PDF compatibility:** Fix `src/server/practice-bank.ts` so exam paper hand-ins recognize `.jpg` MIME types and do not crop stroke-free photo pages to 20% height in generated marked PDFs.
- **Local installation:** Build and install the updated plugin into `~/Library/Application Support/LearnHarness/data/plugins/ipad-scratchpad` without touching existing pairing data (`data/config.json`).

### Non-Goals
- Drawing or annotating on top of photos with Apple Pencil (explicitly deferred; standalone attachments selected).
- Live in-page `getUserMedia` camera viewfinder (blocked by iPadOS Safari over plain `http://`).
- Image cropping, perspective correction, or color/contrast filters beyond automatic EXIF orientation, resizing, and 90° clockwise rotation.
- Rebuilding or reinstalling the LearnHarness Electron `.app` bundle in this task (the host `practice-bank.ts` fix is committed on the branch ready for the next app build; the plugin installs immediately via `install:local`).

### Anti-Goals
- Losing already-captured photos when iPadOS Safari reloads the tab after returning from the Camera app.
- Exceeding Safari's ~5 MiB `localStorage` quota by storing raw photo base64 inside `localStorage`.
- Trusting client-declared MIME types or dimensions on the backend without inspecting image magic bytes and headers.
- Cropping photographed exam pages to 20% height in marked PDFs or reporting photo-only exam questions as "not attempted".
- Modifying or disturbing uncommitted changes on `main`.

---

## 3. Constraints

- **Transport & Runtime:** The iPad connects to a local HTTP server (`:47950`) inside LearnHarness over Tailscale or LAN using iPadOS 16+ Safari / Add-to-Home-Screen PWA (plain `http://`, not HTTPS).
- **Host & Plugin Limits:**
  - `MAX_IMAGE_SIDE = 2000` px (both width and height).
  - `MAX_IMAGE_BASE64 = 6_000_000` (~4.5 MiB decoded per image).
  - `MAX_PAGES = 12` total items (ink pages + photos) per `/api/attach`.
  - `MAX_PAPER_PAGES = 60` total items (ink pages + photos) across all questions per `/api/paper/submit`.
  - `MAX_BODY_BYTES = 80 * 1024 * 1024` (80 MiB) HTTP body cap.
- **Host Compatibility:** LearnHarness's native submission pipeline (`src/core/plugin-submissions.ts`, `src/server/submission-images.ts`) already supports `"image/png"` and `"image/jpeg"` and verifies exact canonical base64 + magic bytes matching `mimeType`. `src/tray.ts` and `src/main.ts` already render `data:${page.mimeType};base64,${page.data}` dynamically.

---

## 4. Approaches Considered

1. **Approach A (Chosen) — JPEG for photos + IndexedDB persistence on iPad + backend/`practice-bank.ts` JPEG support:**
   - Resize photos to ≤2000 px and encode as JPEG (~200–600 KB each) for fast uploads and sharp handwritten math; keep ink pages as PNG.
   - Persist photo payloads in IndexedDB (`lhpad.photos.v1`) and keep only photo IDs in `localStorage`.
   - Validate both PNG and JPEG on the plugin backend and support `.jpg` + stroke-free full-height pages in `src/server/practice-bank.ts`.
   - *Why chosen:* Best image legibility and upload speed over Wi-Fi/Tailscale, resilient against iPadOS Safari camera reloads, and fixes Exam Paper marked-PDF rendering cleanly.
2. **Approach B (Rejected) — Re-encode photos as PNG on iPad + IndexedDB:**
   - Avoids MIME changes on the backend, but camera photos as PNG are 5–10× larger and must be aggressively downscaled to stay under 4.5 MiB, making small handwritten equations blurry and multi-page uploads slow.
3. **Approach C (Rejected) — JPEG pipeline, in-memory only (no IndexedDB):**
   - Saves ~50 lines of IndexedDB code, but iPadOS frequently reloads background Safari tabs while the Camera app is open, which would wipe previously captured photos mid-answer.

---

## 5. Detailed Design

### 5.1 Shared Contract (`plugins/ipad-scratchpad/src/shared.ts`)
- Add `export type ImageMimeType = "image/png" | "image/jpeg";`.
- Update `PadPage.mimeType` from `"image/png"` to `ImageMimeType`.

### 5.2 Server-Side Image Validation (`plugins/ipad-scratchpad/src/image.ts`, `src/png.ts`)
- Create `src/image.ts` exporting `detectImage(base64: string): { mimeType: ImageMimeType; width: number; height: number } | null`:
  - Reject non-strings, empty strings, strings longer than `MAX_IMAGE_BASE64`, or invalid base64 (`!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/`).
  - Decode bytes (`Buffer.from(base64, "base64")`) and verify canonical round-trip length/signature.
  - **PNG:** Check 8-byte PNG signature (`89 50 4E 47 0D 0A 1A 0A`) and `IHDR` chunk at offset 12; read `width` (UInt32BE @ 16) and `height` (UInt32BE @ 20).
  - **JPEG:** Check SOI (`FF D8`); walk marker segments starting at offset 2:
    - Skip fill `0xFF` bytes; read marker byte.
    - Reject EOI (`0xD9`) or SOS (`0xDA`) before finding an SOF frame header.
    - Standalone markers without length (`0x01`, `0xD0`–`0xD8`) advance by 0 payload bytes.
    - For SOF markers (`0xC0`, `0xC1`, `0xC2`, `0xC3`, `0xC5`–`0xC7`, `0xC9`–`0xCB`, `0xCD`–`0xCF`), verify remaining bytes ≥ 9, read `height` (UInt16BE @ +5) and `width` (UInt16BE @ +7), and return `{ mimeType: "image/jpeg", width, height }` if both ≥ 1.
    - For all other segments (APP0/APP1 EXIF, DQT, DHT, COM, etc.), read 16-bit BE segment length (must be ≥ 2 and fit within buffer) and advance.
- Keep `src/png.ts` exporting `pngSize` (delegating or unchanged) and re-exported from `src/backend.ts` so existing imports/tests remain backwards compatible.

### 5.3 Plugin Backend (`src/backend.ts` & `src/paper.ts`)
- **`src/backend.ts`:**
  - `parsePages(body)`: validate each item via `detectImage(data)` instead of `pngSize(data)`. Validate `1 <= width <= MAX_IMAGE_SIDE` and `1 <= height <= MAX_IMAGE_SIDE`. Always set `mimeType` from `detectImage` (never trust client-supplied `mimeType`). Update error text to `"Page ${i + 1} is not a valid PNG or JPEG image."`.
  - Update `HANDWRITING_INSTRUCTIONS` to note that attached images from the iPad may be either handwritten scratchpad pages or photos of handwritten/printed work.
- **`src/paper.ts`:**
  - Add `mimeType: ImageMimeType` to `SubmittedPage`.
  - `parseHandIn`: validate each submitted page via `detectImage(p.data)` and populate `mimeType` from the sniffed result. Update empty hand-in error to `"Write or photograph an answer first."`.
  - `writeHandIn`: choose file extension `p.mimeType === "image/jpeg" ? "jpg" : "png"`, write `q${q.n}-p${i + 1}.${ext}`, and store that filename in `timeline.json`.

### 5.4 Host Exam Paper Fix (`src/server/practice-bank.ts`)
- Add helper `ipadPageMime(file: string): "image/png" | "image/jpeg"` returning `"image/jpeg"` for `.jpg`/`.jpeg` (case-insensitive) and `"image/png"` otherwise.
- Use `ipadPageMime(entry.file)` in both `viewScanFromChat` and `recordAttemptFromChat` instead of hardcoding `"image/png"`.
- In `usedHeight(entry, annotations)`: if `entry.question.strokes` contains no stroke with `s.page === entry.page.pageId`, return `1` (full height, no bottom cropping). Drawn pages with strokes retain the exact existing cropping behavior.

### 5.5 iPad Client (`pad/photo.ts`, `pad/pad.ts`, `pad/pad.css`)

#### Data Model & Persistence (Our Call: IndexedDB + ID-only `localStorage`)
- `interface PhotoItem { id: string; mimeType: "image/jpeg"; data: string; width: number; height: number; addedAt: number }`
- `PhotoItem` objects are treated as **immutable** — rotating a photo creates a new `PhotoItem` with a new `id`. This keeps undo/redo snapshots cheap (array shallow-copies `[...photos]`) and ensures `signature()` automatically detects rotations, additions, and removals.
- **State integration:**
  - Scratchpad holds `photos: PhotoItem[]` alongside `pages: Page[]`.
  - `UndoSnapshot` stores `{ pages: Page[]; photos: PhotoItem[] }` so adding, rotating, removing, or clearing photos integrates seamlessly with Undo / Redo.
  - `PaperQ` gains `photos: PhotoItem[]` (and `scratch` stashes `photos` when switching into/out of Exam Paper mode).
  - `signature()` includes both stroke IDs and photo IDs (`pages...` + `photos.map(p => p.id).join(",")`).
  - `hasContent()` (`pages.some(p => p.strokes.length > 0) || photos.length > 0`) replaces `hasInk()` for Clear, Attach, and Attach & Submit.
  - `runHasContent(run)` replaces `runHasInk(run)` for Exam Paper Hand-in and discard confirmation.
- **IndexedDB (`pad/photo.ts`):**
  - DB name: `lhpad.photos.v1`, store: `photos` (`keyPath: "id"`).
  - `localStorage` (`lhpad.v1` and `lhpad.paper.v1`) stores `photoIds?: string[]` (backwards compatible when absent in older saved state).
  - On startup: load `photoIds` from `localStorage`, asynchronously read matching `PhotoItem` records from IndexedDB, hydrate scratchpad and/or `paperRun` questions in place (preserving any new photos added before hydration completes), re-render the photo strip and attach state, and prune unreferenced IndexedDB records *only after* hydration succeeds.
  - **Pre-hydration race guard (our call):** Do not overwrite persisted `photoIds` in `localStorage` with an empty list before hydration resolves, and await the hydration promise inside `send()` / `handInPaper()` if the user taps Attach/Hand-in immediately after a reload.
  - On every photo add/rotate/remove: write the new photo to IndexedDB and flush `localStorage` immediately (no debounce lag before the user switches back to the Camera app).
  - If IndexedDB throws or is unavailable (e.g. restricted browsing mode), degrade gracefully to in-memory storage without breaking capture/upload.

#### Client Image Pipeline (`pad/photo.ts`)
- `processPhotoFile(file: File): Promise<PhotoItem>`:
  - Decode via `createImageBitmap(file)` (fallback to `URL.createObjectURL` + `Image.decode()` if `createImageBitmap` fails, always revoking object URL in `finally`).
  - Compute scaled dimensions so `Math.max(w, h) <= MAX_IMAGE_SIDE` (2000), preserving aspect ratio and never upscaling.
  - Render onto an offscreen canvas with white background (`#ffffff`) before drawing the image (handles PNGs with alpha cleanly).
  - Encode as `canvas.toDataURL("image/jpeg", quality)` starting at `quality = 0.86`. If base64 payload length exceeds `MAX_IMAGE_BASE64`, retry at `0.74`, `0.62`, `0.50`, and if still over, shrink dimensions by `0.75×` and re-encode.
  - Throw a clear learner-facing error if the file cannot be decoded as an image.
- `rotatePhoto(photo: PhotoItem): Promise<PhotoItem>`:
  - Decode `data:image/jpeg;base64,${photo.data}`, draw rotated 90° clockwise onto a swapped `(height × width)` canvas, encode as JPEG (`0.90`, with the same size-cap guard), and return a new `PhotoItem` with a fresh `id`.

#### Toolbar & UI (`pad/pad.ts`, `pad/pad.css`)
- **Toolbar buttons** (added to `.pad-tools` with a separator, visible in both landscape and portrait; hidden/disabled while on Exam Paper cover before Start):
  - **Camera** (`iconButton`, camera SVG, `aria-label="Take photo"`) → clicks hidden `<input type="file" accept="image/*" capture="environment">`.
  - **Photos** (`iconButton`, gallery/image SVG, `aria-label="Choose photos"`) → clicks hidden `<input type="file" accept="image/*" multiple>`.
  - After handling `change`, clear `input.value = ""` so re-picking the same file or taking consecutive photos always triggers `change`.
- **Photo Strip (`.pad-photos`)** inside `.pad-scroller` directly below `questionCard` and above `pageList` (hidden when `photos.length === 0` or on Exam Paper cover):
  - Header showing `Photo` / `Photos (N)`.
  - Responsive horizontal wrap strip of cards (`.pad-photo-card`, ~132–156 px wide) with thumbnail (`object-fit: cover`, aspect ratio framed cleanly), tap thumbnail to open full-screen lightbox (`.pad-lightbox`) showing the uncropped image with **Rotate**, **Remove**, and **Close** controls, plus compact **Rotate (↻)** and **Remove (×)** buttons directly on each card.
- **Upload Order & Limits (Our Call: Visual top-to-bottom order):**
  - Scratchpad `exportPages()` exports `photos` first (matching their top-of-scroller position), followed by non-empty ink `pages` — keeping the total count ≤ `MAX_PAGES` (12). If the user has more than 12 combined items (e.g., 10 photos + 3 ink pages), show a clear toast and do not send.
  - When adding photos via Camera / Photo Library, enforce the remaining budget (Scratchpad: `MAX_PAGES` = 12 minus current photos; Exam Paper: `MAX_PAPER_PAGES` = 60 minus total photos across all questions) and toast if excess files were skipped.
- **Exam Paper Mode Integration:**
  - Adding a photo to an open, started exam question sets `q.firstStrokeAt ??= now`, `q.lastStrokeAt = now`, starts `q.runningSince ??= now` (if visible), logs `paperEvent("photo")`, updates the question tab's started/clock UI, and saves.
  - `handInPaper()` exports each question's `photos` (with `scale: 1, pageId: photo.id`) followed by its non-empty ink `pages`, checking combined total ≤ `MAX_PAPER_PAGES` (60).
  - The Hand-in confirmation dialog marks a question as attempted if `q.firstStrokeAt || q.photos.length > 0`.
- **Acceptance & Clear Behavior:**
  - When `accepted` arrives and `lastAttach.signature === signature()`, clear both `pages` (to `[blankPage()]`) and `photos` (to `[]`), reset undo/redo, and save.
  - **Clear** button confirmation adapts to what is present ("Clear all pages and photos?", "Clear all photos?", or "Clear all pages?").
  - Empty-send toast adapts to `"Write or add a photo first."`.

### 5.6 Plugin Version & Docs
- Bump `plugins/ipad-scratchpad/manifest.json` and `package.json` from `0.6.3` to `0.7.0`.
- Update `plugins/ipad-scratchpad/README.md` to document the Camera & Photos buttons.

### 5.7 What's Left to the Builder
- Exact SVG path strings for the Camera, Photo Library, and Rotate icons matching existing `pad.ts` stroke style (`24×24`, `stroke-width="2"`).
- Exact CSS spacing/colors for `.pad-photos`, `.pad-photo-card`, and `.pad-lightbox` using existing CSS variables (`--card`, `--border`, `--muted-foreground`, `--background`).
- Exact unit test fixtures (minimal valid JPEG byte buffers alongside PNG fixtures) in `plugins/ipad-scratchpad/tests/` and host tests for `src/server/practice-bank.ts`.
