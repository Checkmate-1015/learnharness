import renderMathInElement from "katex/contrib/auto-render";
import {
	InkInput, PAGE_H, PAGE_W, PALETTES, SIZE_MAX, SIZE_MIN, drawInk, exportScale, inkBand, inkBounds, paintPage, paintStroke,
	strokesHit, type InkColor, type InkPoint, type InkStroke, type Palette, type PenKind,
} from "./ink.ts";
import { markdownToHtml } from "./markdown.ts";
import { canSubmitPad, getPhotosByIds, hasPaperQuestionContent, processPhotoFile, prunePhotos, putPhoto, rotatePhoto, type PhotoItem } from "./photo.ts";
import { scribbleTargets } from "./scribble.ts";
import {
	IDENTITY, OPPOSITE, closeLoop, isIdentity, lassoSelect, mapBox, moveTransform, outlineHandles, resizeTransform, strokesBox,
	transformPoints, transformStroke,
	type Box, type Corner, type Transform,
} from "./select.ts";
import { MAX_PAGES, MAX_PAPER_PAGES, type PadEvent, type PadPaper, type PadQuestion, type PadState } from "../src/shared.ts";

// ── Icons (Drawing Pad's set, plus redo / settings / camera / photos) ────────
const icon = (paths: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const PEN = icon('<path d="m16 3 5 5M4 20l4-1L21 6a2.12 2.12 0 0 0-3-3L5 16z"/>');
const ERASER = icon('<path d="m4 13 9-9a2 2 0 0 1 3 0l4 4a2 2 0 0 1 0 3l-9 9H7l-3-3a3 3 0 0 1 0-4Z"/><path d="m9 8 7 7M11 20h10"/>');
const LASSO = icon('<ellipse cx="12" cy="10" rx="9" ry="6.5" stroke-dasharray="3.2 3"/><path d="M7.5 15.5c-1.5 1.5-1.2 4 .8 5.5"/>');
const CAMERA = icon('<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3z"/><circle cx="12" cy="13" r="3"/>');
const PHOTOS = icon('<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.5-3.5a2 2 0 0 0-2.8 0L6 21"/>');
const ROTATE = icon('<path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><path d="M21 3v5h-5"/>');
const UNDO = icon('<path d="M3 10h6M3 10V4M3 10a9 9 0 1 1 2 9"/>');
const REDO = icon('<path d="M21 10h-6M21 10V4M21 10a9 9 0 1 0-2 9"/>');
const SLIDERS = icon('<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>');

// ── Persistent state (survives Safari reloading the tab) ──────────────────────
type Theme = "auto" | "dark" | "light";
interface Settings { pen: PenKind; presets: [number, number, number, number]; preset: 0 | 1 | 2 | 3; color: InkColor; smoothing: number; theme: Theme; scribble: boolean; scribbleTip?: boolean }
interface Page { id: string; strokes: InkStroke[] }
interface Snap { pages: Page[]; photos: PhotoItem[] }
interface Saved { v: 1; settings: Settings; pages: { id: string; strokes: { id: string; c: InkColor; s: number; k: PenKind; p: number[] }[] }[]; photoIds?: string[]; lastAttach?: { attachId: string; signature: string } }

const STORE = "lhpad.v1";
const DEFAULT_SETTINGS: Settings = { pen: "fountain", presets: [1.2, 2.2, 3.6, 5.0], preset: 1, color: "ink", smoothing: 35, theme: "auto", scribble: true };
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const blankPage = (): Page => ({ id: uid(), strokes: [] });

let settings: Settings = { ...DEFAULT_SETTINGS, presets: [...DEFAULT_SETTINGS.presets] as Settings["presets"] };
let pages: Page[] = [blankPage()];
let photos: PhotoItem[] = [];
let lastAttach: { attachId: string; signature: string } | undefined;
let pendingScratchPhotoIds: string[] = [];
const pendingPaperPhotoIds = new Map<number, string[]>();
type PackedPage = Saved["pages"][number];
const packPages = (list: readonly Page[]): PackedPage[] => list.map((page) => ({ id: page.id, strokes: page.strokes.map((s) => ({
	id: s.id, c: s.color, s: s.size, k: s.pen, p: s.points.flatMap((pt) => [Math.round(pt.x * 10) / 10, Math.round(pt.y * 10) / 10, Math.round(pt.p * 100) / 100]),
})) }));
const unpackPages = (list: readonly PackedPage[]): Page[] => list.map((page) => ({ id: page.id, strokes: page.strokes.map((s) => {
	const points: InkPoint[] = [];
	for (let i = 0; i + 2 < s.p.length; i += 3) points.push({ x: s.p[i]!, y: s.p[i + 1]!, p: s.p[i + 2]! });
	return { id: s.id, color: s.c, size: s.s, pen: s.k, points };
}) }));

// ── Exam paper mode (iPad mode of the Exam Practice Orchestrator) ─────────────
// Each question has its own pages, photos, and undo history. A question's clock
// starts on the first pen stroke or photo added to it, runs while it is the
// open question, and pauses when you switch away (or the pad goes to the
// background). Every stroke is timestamped so the marker can see how the working unfolded.
interface StrokeLog { id: string; page: string; t0: number; t1: number; x0: number; x1: number; y0: number; y1: number }
interface PaperQ { n: number; pages: Page[]; photos: PhotoItem[]; undo: Snap[]; redo: Snap[]; activeMs: number; runningSince: number | null; firstStrokeAt: number | null; lastStrokeAt: number | null; strokes: StrokeLog[] }
interface PaperRun { paper: PadPaper; current: number; qs: PaperQ[]; startedAt: number | null; events: { t: number; type: string; n: number | null }[] }
const PAPER_STORE = "lhpad.paper.v1";
let paperRun: PaperRun | null = null;
let inPaper = false;
let scratch: { pages: Page[]; photos: PhotoItem[]; undo: Snap[]; redo: Snap[] } | null = null;
try {
	const saved = JSON.parse(localStorage.getItem(PAPER_STORE) ?? "null") as { v: 1; inPaper: boolean; run: Omit<PaperRun, "qs"> & { qs: (Omit<PaperQ, "pages" | "photos" | "undo" | "redo"> & { pages: PackedPage[]; photoIds?: string[] })[] } } | null;
	if (saved?.v === 1 && saved.run?.paper?.key) {
		paperRun = {
			...saved.run,
			qs: saved.run.qs.map((q) => {
				const { photoIds, ...rest } = q;
				if (Array.isArray(photoIds) && photoIds.length) pendingPaperPhotoIds.set(q.n, photoIds.filter((id): id is string => typeof id === "string"));
				return { ...rest, runningSince: null, pages: unpackPages(q.pages), photos: [], undo: [], redo: [] };
			}),
		};
		inPaper = saved.inPaper === true;
	}
} catch { /* no paper in progress */ }
try {
	const saved = JSON.parse(localStorage.getItem(STORE) ?? "null") as Saved | null;
	if (saved?.v === 1) {
		settings = { ...settings, ...saved.settings };
		// Pads saved before the fourth size preset existed keep their three and gain 5.0.
		if (settings.presets.length < 4) settings.presets = [...settings.presets, ...DEFAULT_SETTINGS.presets.slice(settings.presets.length)] as Settings["presets"];
		const loaded = unpackPages(saved.pages);
		if (loaded.length) pages = loaded;
		if (Array.isArray(saved.photoIds)) pendingScratchPhotoIds = saved.photoIds.filter((id): id is string => typeof id === "string");
		lastAttach = saved.lastAttach;
	}
} catch { /* start fresh */ }

const uniqueIds = (ids: readonly string[]) => [...new Set(ids)];
function referencedPhotoIds(): Set<string> {
	const keep = new Set<string>(pendingScratchPhotoIds);
	for (const p of photos) keep.add(p.id);
	if (scratch) {
		for (const p of scratch.photos) keep.add(p.id);
		for (const s of [...scratch.undo, ...scratch.redo]) for (const p of s.photos) keep.add(p.id);
	}
	for (const s of [...undoStack, ...redoStack]) for (const p of s.photos) keep.add(p.id);
	for (const ids of pendingPaperPhotoIds.values()) for (const id of ids) keep.add(id);
	if (paperRun) {
		for (const q of paperRun.qs) {
			for (const p of q.photos) keep.add(p.id);
			for (const s of [...q.undo, ...q.redo]) for (const p of s.photos) keep.add(p.id);
		}
	}
	return keep;
}

let saveTimer: number | undefined;
function flushSave(): void {
	clearTimeout(saveTimer);
	saveTimer = undefined;
	const liveScratchPhotos = inPaper ? (scratch?.photos ?? []) : photos;
	const scratchPhotoIds = uniqueIds([...pendingScratchPhotoIds, ...liveScratchPhotos.map((p) => p.id)]);
	const data: Saved = {
		v: 1, settings, lastAttach,
		pages: packPages(inPaper ? (scratch?.pages ?? [blankPage()]) : pages),
		...(scratchPhotoIds.length ? { photoIds: scratchPhotoIds } : {}),
	};
	try {
		localStorage.setItem(STORE, JSON.stringify(data));
		if (!paperRun) localStorage.removeItem(PAPER_STORE);
		else {
			const qs = paperRun.qs.map((q, i) => {
				const livePages = inPaper && i === paperRun!.current ? pages : q.pages;
				const livePhotos = inPaper && i === paperRun!.current ? photos : q.photos;
				const qPhotoIds = uniqueIds([...(pendingPaperPhotoIds.get(q.n) ?? []), ...livePhotos.map((p) => p.id)]);
				const { undo: _u, redo: _r, photos: _p, ...rest } = q;
				return { ...rest, activeMs: paperElapsed(q), runningSince: null, pages: packPages(livePages), ...(qPhotoIds.length ? { photoIds: qPhotoIds } : {}) };
			});
			localStorage.setItem(PAPER_STORE, JSON.stringify({ v: 1, inPaper, run: { ...paperRun, qs } }));
		}
	}
	catch { toast("This iPad's browser storage is full; your pages are only kept until the tab closes.", true); }
}
function save(immediate = false): void {
	if (immediate) { flushSave(); return; }
	clearTimeout(saveTimer);
	saveTimer = window.setTimeout(flushSave, 400);
}

// ── Undo/redo: snapshots of pages & photos (strokes and photos are immutable) ─
let undoStack: Snap[] = [], redoStack: Snap[] = [];
const clonePages = (): Page[] => pages.map((page) => ({ id: page.id, strokes: [...page.strokes] }));
const snapshot = (): Snap => ({ pages: clonePages(), photos: [...photos] });
function commit(nextPages: Page[], nextPhotos: PhotoItem[] = photos, immediateSave = false): void {
	undoStack.push(snapshot()); if (undoStack.length > 200) undoStack.shift();
	redoStack = []; pages = nextPages; photos = nextPhotos; afterEdit(immediateSave);
}
function undo(): void { const prev = undoStack.pop(); if (!prev) return; clearSelection(); redoStack.push(snapshot()); pages = prev.pages; photos = prev.photos; afterEdit(true); paperEvent("undo"); }
function redo(): void { const next = redoStack.pop(); if (!next) return; clearSelection(); undoStack.push(snapshot()); pages = next.pages; photos = next.photos; afterEdit(true); paperEvent("redo"); }
const signature = () => `${pages.map((page) => page.strokes.map((s) => s.id).join(",")).join("|")}#${photos.map((p) => p.id).join(",")}`;
const hasInk = () => pages.some((page) => page.strokes.length > 0);
const hasContent = () => hasInk() || photos.length > 0;

// ── DOM ───────────────────────────────────────────────────────────────────────
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string): HTMLElementTagNameMap[K] => {
	const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node;
};
const app = document.getElementById("app")!;
const bar = el("header", "pad-bar");
const tools = el("div", "pad-tools"); tools.setAttribute("role", "group"); tools.setAttribute("aria-label", "Drawing tools");
const actions = el("div", "pad-actions");
bar.append(tools, actions);
const scroller = el("main", "pad-scroller");
const questionCard = el("section", "pad-question");
const photoStrip = el("section", "pad-photos"); photoStrip.hidden = true; photoStrip.setAttribute("aria-label", "Attached photos");
const pageList = el("div", "pad-pages");
const addPageButton = el("button", "pad-btn pad-add-page", "+ Add page");
const nextQuestionButton = el("button", "pad-btn pad-next-q"); nextQuestionButton.type = "button"; nextQuestionButton.hidden = true;
const coverView = el("section", "pad-cover"); coverView.hidden = true;
scroller.append(coverView, questionCard, photoStrip, pageList, addPageButton, nextQuestionButton);
const paperBar = el("nav", "pad-paper-bar"); paperBar.hidden = true; paperBar.setAttribute("aria-label", "Exam paper");
const toastBox = el("div", "pad-toast"); toastBox.setAttribute("role", "status");
const panel = el("div", "pad-panel"); panel.hidden = true;
const lightbox = el("div", "pad-lightbox"); lightbox.hidden = true; lightbox.setAttribute("role", "dialog"); lightbox.setAttribute("aria-modal", "true"); lightbox.setAttribute("aria-label", "Photo preview");
const cameraInput = el("input"); cameraInput.type = "file"; cameraInput.accept = "image/*"; cameraInput.setAttribute("capture", "environment"); cameraInput.hidden = true;
const libraryInput = el("input"); libraryInput.type = "file"; libraryInput.accept = "image/*"; libraryInput.multiple = true; libraryInput.hidden = true;
app.append(bar, paperBar, scroller, panel, lightbox, toastBox, cameraInput, libraryInput);

function iconButton(label: string, svg: string, onClick: () => void): HTMLButtonElement {
	const b = el("button", "pad-btn pad-icon"); b.type = "button"; b.title = label; b.setAttribute("aria-label", label);
	b.innerHTML = svg; b.addEventListener("click", onClick); return b;
}
function textButton(label: string, onClick: () => void, className = ""): HTMLButtonElement {
	const b = el("button", `pad-btn ${className}`, label); b.type = "button"; b.addEventListener("click", onClick); return b;
}

let tool: "pen" | "eraser" | "lasso" = "pen";
const penBtn = iconButton("Pen (tap again for pen settings)", PEN, () => { if (tool === "pen") togglePanel(); else { tool = "pen"; renderTools(); } });
const eraserBtn = iconButton("Eraser", ERASER, () => { tool = "eraser"; panel.hidden = true; renderTools(); });
const lassoBtn = iconButton("Lasso: loop around ink to select it, then drag to move or pull a corner to resize", LASSO, () => { tool = "lasso"; panel.hidden = true; renderTools(); });
const presetButtons = [0, 1, 2, 3].map((i) => {
	const b = el("button", "pad-btn pad-preset"); b.type = "button"; b.setAttribute("aria-label", `Pen size ${i + 1}`);
	const dot = el("span", "pad-dot"); b.append(dot);
	b.addEventListener("click", () => {
		if (tool === "pen" && settings.preset === i) togglePanel();
		settings.preset = i as Settings["preset"]; tool = "pen"; save(); renderTools(); renderPanel();
	});
	return b;
});
const colorBtn = el("button", "pad-btn pad-color"); colorBtn.type = "button"; colorBtn.setAttribute("aria-label", "Ink color");
const colorSwatch = el("span", "pad-swatch"); colorBtn.append(colorSwatch);
colorBtn.addEventListener("click", () => togglePanel());
const settingsBtn = iconButton("Pen settings", SLIDERS, () => togglePanel());
const cameraBtn = iconButton("Take photo", CAMERA, () => { panel.hidden = true; cameraInput.click(); });
const libraryBtn = iconButton("Choose photos", PHOTOS, () => { panel.hidden = true; libraryInput.click(); });
const undoBtn = iconButton("Undo", UNDO, undo);
const redoBtn = iconButton("Redo", REDO, redo);
const clearBtn = textButton("Clear", () => {
	if (!hasContent()) return;
	const msg = hasInk() && photos.length ? "Clear all pages and photos? You can undo this."
		: photos.length ? "Clear all photos? You can undo this."
		: "Clear all pages? You can undo this.";
	if (!confirm(msg)) return;
	clearSelection();
	closeLightbox();
	commit([blankPage()], [], true);
});
const sep = () => el("span", "pad-sep");
tools.append(penBtn, eraserBtn, lassoBtn, sep(), ...presetButtons, colorBtn, settingsBtn, sep(), cameraBtn, libraryBtn, sep(), undoBtn, redoBtn, clearBtn);

const statusDot = el("span", "pad-status-dot");
const statusText = el("span", "pad-status-text", "Connecting…");
const status = el("div", "pad-status"); status.append(statusDot, statusText);
const attachBtn = textButton("Attach", () => void send(false), "pad-outline");
const submitBtn = textButton("Attach & Submit", () => void send(true), "pad-primary");
const handInBtn = textButton("Hand in paper", () => void handInPaper(), "pad-primary"); handInBtn.hidden = true;
actions.append(status, attachBtn, submitBtn, handInBtn);

// ── Palette (follows the iPad's light/dark setting) ───────────────────────────
const lightQuery = matchMedia("(prefers-color-scheme: light)");
const isLight = () => (settings.theme === "auto" ? lightQuery.matches : settings.theme === "light");
const palette = (): Palette => (isLight() ? PALETTES.light : PALETTES.dark);
/** Appearance: follow the iPad (Auto) or force Dark/Light. Exports are unaffected. */
function applyTheme(): void {
	if (settings.theme === "auto") delete document.documentElement.dataset.theme;
	else document.documentElement.dataset.theme = settings.theme;
	document.querySelector('meta[name="theme-color"]')?.setAttribute("content", isLight() ? "#f4f4f2" : "#141414");
}
applyTheme();
lightQuery.addEventListener("change", () => { applyTheme(); renderTools(); renderPanel(); repaintAll(); });

const currentSize = () => settings.presets[settings.preset];
let photoBusy = false;
const onPaperCover = () => !!(inPaper && paperRun && !paperRun.startedAt);
function renderTools(): void {
	penBtn.classList.toggle("is-active", tool === "pen");
	eraserBtn.classList.toggle("is-active", tool === "eraser");
	lassoBtn.classList.toggle("is-active", tool === "lasso");
	if (tool !== "lasso") clearSelection();
	presetButtons.forEach((b, i) => {
		b.classList.toggle("is-active", tool === "pen" && settings.preset === i);
		const d = b.firstElementChild as HTMLElement, size = Math.max(3, Math.min(14, settings.presets[i]! * 2.4));
		d.style.width = d.style.height = `${size}px`; d.style.background = palette()[settings.color];
	});
	colorSwatch.style.background = palette()[settings.color];
	const cover = onPaperCover();
	cameraBtn.hidden = libraryBtn.hidden = cover;
	cameraBtn.disabled = libraryBtn.disabled = photoBusy || cover;
	undoBtn.disabled = undoStack.length === 0; redoBtn.disabled = redoStack.length === 0; clearBtn.disabled = !hasContent();
}

// ── Pen settings panel (GoodNotes-style) ──────────────────────────────────────
function togglePanel(): void { panel.hidden = !panel.hidden; if (!panel.hidden) renderPanel(); }
/** The tap that closes the pen panel only closes it: it never inks the page. */
let swallowPointer: number | undefined;
document.addEventListener("pointerdown", (event) => {
	if (panel.hidden) return;
	const target = event.target as Node;
	if (!panel.contains(target) && !tools.contains(target)) { panel.hidden = true; swallowPointer = event.pointerId; }
}, true);
const previewCanvas = el("canvas", "pad-preview");
function renderPanel(): void {
	if (panel.hidden) return;
	panel.replaceChildren();
	const row = (label: string, ...children: Node[]) => { const r = el("div", "pad-row"); r.append(el("div", "pad-label", label), ...children); return r; };
	const segment = el("div", "pad-segment");
	for (const [kind, label] of [["ballpoint", "Ballpoint"], ["fountain", "Fountain"]] as const) {
		const b = textButton(label, () => { settings.pen = kind; save(); renderPanel(); }, settings.pen === kind ? "is-active" : "");
		segment.append(b);
	}
	const presetRow = el("div", "pad-segment");
	settings.presets.forEach((value, i) => {
		const b = textButton("", () => { settings.preset = i as Settings["preset"]; save(); renderTools(); renderPanel(); }, `pad-preset-choice${settings.preset === i ? " is-active" : ""}`);
		const dot = el("span", "pad-dot"), d = Math.max(3, Math.min(14, value * 2.4));
		dot.style.width = dot.style.height = `${d}px`; dot.style.background = palette()[settings.color];
		b.append(dot, el("span", "pad-preset-value", value.toFixed(1)));
		presetRow.append(b);
	});
	const size = el("input", "pad-slider"); size.type = "range"; size.min = String(SIZE_MIN); size.max = String(SIZE_MAX); size.step = "0.1";
	size.value = String(currentSize());
	const sizeValue = el("span", "pad-value", `${currentSize().toFixed(1)}`);
	size.addEventListener("input", () => {
		settings.presets[settings.preset] = Number(size.value); sizeValue.textContent = Number(size.value).toFixed(1);
		const chosen = presetRow.children[settings.preset] as HTMLElement, d = Math.max(3, Math.min(14, Number(size.value) * 2.4));
		const [dot, label] = chosen.children as unknown as [HTMLElement, HTMLElement];
		dot.style.width = dot.style.height = `${d}px`; label.textContent = Number(size.value).toFixed(1);
		save(); renderTools(); paintPreview();
	});
	const smooth = el("input", "pad-slider"); smooth.type = "range"; smooth.min = "0"; smooth.max = "100"; smooth.step = "1"; smooth.value = String(settings.smoothing);
	const smoothValue = el("span", "pad-value", `${settings.smoothing}%`);
	smooth.addEventListener("input", () => { settings.smoothing = Number(smooth.value); smoothValue.textContent = `${smooth.value}%`; save(); paintPreview(); });
	const colors = el("div", "pad-colors");
	for (const color of ["ink", "blue", "red", "green"] as const) {
		const b = el("button", `pad-color-choice${settings.color === color ? " is-active" : ""}`); b.type = "button";
		b.setAttribute("aria-label", color === "ink" ? "Default ink" : color); b.style.background = palette()[color];
		b.addEventListener("click", () => { settings.color = color; save(); renderTools(); renderPanel(); });
		colors.append(b);
	}
	const themeRow = el("div", "pad-segment");
	for (const [value, label] of [["auto", "Auto"], ["dark", "Dark"], ["light", "Light"]] as const) {
		themeRow.append(textButton(label, () => { settings.theme = value; save(); applyTheme(); renderTools(); renderPanel(); repaintAll(); }, settings.theme === value ? "is-active" : ""));
	}
	const scribbleRow = el("div", "pad-segment");
	for (const [value, label] of [[true, "On"], [false, "Off"]] as const) {
		scribbleRow.append(textButton(label, () => { settings.scribble = value; save(); renderPanel(); }, settings.scribble === value ? "is-active" : ""));
	}
	const sizeRow = el("div", "pad-inline"); sizeRow.append(size, sizeValue);
	const smoothRow = el("div", "pad-inline"); smoothRow.append(smooth, smoothValue);
	panel.append(
		row("Pen", segment),
		row("Size presets", presetRow),
		row("Size", sizeRow),
		row("Stabilization", smoothRow),
		el("p", "pad-hint", "0% is your own line with only pixel fuzz removed. Higher rounds out shakes. It never lags: the ink right under the Pencil settles smooth a moment later. (Pen engine 3)"),
		row("Color", colors),
		previewCanvas,
		row("Scribble to erase", scribbleRow),
		el("p", "pad-hint", "Scrub back and forth over ink to erase it, as in GoodNotes. Undo brings it back."),
		row("Appearance", themeRow),
		el("p", "pad-hint", "Auto follows your iPad's light/dark setting. Pages always reach the teacher as dark ink on white."),
	);
	paintPreview();
}
function paintPreview(): void {
	const w = 280, h = 64, ratio = Math.min(devicePixelRatio || 1, 2);
	previewCanvas.width = w * ratio; previewCanvas.height = h * ratio;
	previewCanvas.style.width = `${w}px`; previewCanvas.style.height = `${h}px`;
	const g = previewCanvas.getContext("2d")!;
	g.setTransform(ratio, 0, 0, ratio, 0, 0); g.clearRect(0, 0, w, h);
	g.fillStyle = palette().paper; g.fillRect(0, 0, w, h);
	// A slow, shaky wave (pixel-rounded like real Pencil input, 120 Hz) through
	// the current stabilization: what writing will feel like.
	const input = new InkInput(settings.smoothing / 100);
	for (let i = 0; i <= 150; i++) {
		const t = i / 150, x = 16 + t * (w - 32);
		const raw = { x, y: Math.round((h / 2 + Math.sin(t * Math.PI * 3) * 14 + Math.sin(i * 2.3) * 0.6) * 2) / 2, p: 0.25 + 0.7 * Math.sin(t * Math.PI) };
		input.add(raw);
	}
	paintStroke(g, { id: "preview", color: settings.color, size: currentSize(), pen: settings.pen, points: input.finish() }, palette());
}

// ── Pages and drawing ─────────────────────────────────────────────────────────
interface View { page: Page; wrap: HTMLDivElement; canvas: HTMLCanvasElement; g: CanvasRenderingContext2D; scale: number }
let views: View[] = [];
function layout(): void {
	const width = Math.min(pageList.clientWidth, 1100);
	const ratio = Math.min(devicePixelRatio || 1, 2);
	for (const view of views) {
		const cssW = width, cssH = Math.round((width * PAGE_H) / PAGE_W);
		view.canvas.style.width = `${cssW}px`; view.canvas.style.height = `${cssH}px`;
		const pw = Math.round(cssW * ratio), ph = Math.round(cssH * ratio);
		if (view.canvas.width !== pw || view.canvas.height !== ph) { view.canvas.width = pw; view.canvas.height = ph; }
		view.scale = pw / PAGE_W;
		view.g.setTransform(view.scale, 0, 0, view.scale, 0, 0);
		paintPage(view.g, view.page.strokes, palette(), PAGE_W, PAGE_H);
	}
	renderSelection();
}
function rebuildPages(): void {
	const existing = new Map(views.map((view) => [view.page.id, view]));
	views = pages.map((page, index) => {
		const reuse = existing.get(page.id);
		if (reuse) { reuse.page = page; reuse.wrap.dataset.index = String(index + 1); return reuse; }
		const wrap = el("div", "pad-page"); wrap.dataset.index = String(index + 1);
		const canvas = el("canvas", "pad-canvas");
		canvas.setAttribute("aria-label", `Page ${index + 1}. Write with Apple Pencil; scroll with a finger.`);
		wrap.append(canvas);
		const view: View = { page, wrap, canvas, g: canvas.getContext("2d")!, scale: 1 };
		attachInput(view);
		return view;
	});
	pageList.replaceChildren(...views.map((view) => view.wrap));
	layout();
}
function repaintAll(): void { for (const view of views) paintPage(view.g, view.page.strokes, palette(), PAGE_W, PAGE_H); }
function afterEdit(immediateSave = false): void {
	if (pages.length === 0) pages = [blankPage()];
	rebuildPages(); renderPhotos(); renderTools(); save(immediateSave); renderAttachState();
}
addPageButton.addEventListener("click", () => {
	commit([...clonePages(), blankPage()]);
	requestAnimationFrame(() => views.at(-1)?.wrap.scrollIntoView({ behavior: "smooth", block: "start" }));
});
new ResizeObserver(() => layout()).observe(pageList);

// ── Photos strip, lightbox, capture & rotate ──────────────────────────────────
let lightboxPhotoId: string | null = null;
function closeLightbox(): void {
	if (!lightboxPhotoId && lightbox.hidden) return;
	lightboxPhotoId = null;
	lightbox.hidden = true;
	lightbox.replaceChildren();
}
function renderLightbox(): void {
	if (!lightboxPhotoId) { closeLightbox(); return; }
	const index = photos.findIndex((p) => p.id === lightboxPhotoId);
	if (index < 0) { closeLightbox(); return; }
	const item = photos[index]!;
	lightbox.replaceChildren();
	const sheet = el("div", "pad-lightbox-sheet");
	const head = el("div", "pad-lightbox-head");
	head.append(el("span", "pad-lightbox-title", `Photo ${index + 1} of ${photos.length}`));
	const controls = el("div", "pad-lightbox-controls");
	const rot = iconButton("Rotate 90° clockwise", ROTATE, () => void handleRotatePhoto(item.id));
	rot.disabled = photoBusy;
	const del = textButton("Remove", () => removePhotoById(item.id), "pad-outline");
	const close = textButton("Done", () => closeLightbox(), "pad-primary");
	controls.append(rot, del, close);
	head.append(controls);
	const body = el("div", "pad-lightbox-body");
	const img = document.createElement("img");
	img.alt = `Photo ${index + 1}`;
	img.src = `data:${item.mimeType};base64,${item.data}`;
	body.append(img);
	sheet.append(head, body);
	lightbox.append(sheet);
	lightbox.hidden = false;
}
lightbox.addEventListener("click", (e) => { if (e.target === lightbox) closeLightbox(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !lightbox.hidden) closeLightbox(); });

function renderPhotos(): void {
	if (onPaperCover() || photos.length === 0) {
		photoStrip.hidden = true;
		photoStrip.replaceChildren();
		if (lightboxPhotoId) closeLightbox();
		return;
	}
	photoStrip.hidden = false;
	photoStrip.replaceChildren();
	const head = el("div", "pad-photos-head");
	head.append(el("span", "pad-photos-label", photos.length === 1 ? "Photo (1)" : `Photos (${photos.length})`));
	const grid = el("div", "pad-photos-grid");
	photos.forEach((item, index) => {
		const card = el("div", "pad-photo-card");
		const thumbBtn = el("button", "pad-photo-thumb"); thumbBtn.type = "button";
		thumbBtn.title = `View photo ${index + 1}`; thumbBtn.setAttribute("aria-label", `View photo ${index + 1}`);
		const img = document.createElement("img");
		img.alt = `Photo ${index + 1}`; img.decoding = "async";
		img.src = `data:${item.mimeType};base64,${item.data}`;
		thumbBtn.append(img);
		thumbBtn.addEventListener("click", () => { lightboxPhotoId = item.id; renderLightbox(); });
		const actionsRow = el("div", "pad-photo-actions");
		const rotBtn = iconButton(`Rotate photo ${index + 1} clockwise`, ROTATE, () => void handleRotatePhoto(item.id));
		rotBtn.classList.add("pad-photo-action"); rotBtn.disabled = photoBusy;
		const rmBtn = el("button", "pad-btn pad-photo-action", "×"); rmBtn.type = "button";
		rmBtn.title = `Remove photo ${index + 1}`; rmBtn.setAttribute("aria-label", `Remove photo ${index + 1}`);
		rmBtn.addEventListener("click", () => removePhotoById(item.id));
		actionsRow.append(rotBtn, rmBtn);
		card.append(thumbBtn, actionsRow);
		grid.append(card);
	});
	photoStrip.append(head, grid);
	if (lightboxPhotoId) renderLightbox();
}

function removePhotoById(id: string): void {
	const next = photos.filter((p) => p.id !== id);
	if (next.length === photos.length) return;
	if (lightboxPhotoId === id) closeLightbox();
	commit(clonePages(), next, true);
}

async function handleRotatePhoto(id: string): Promise<void> {
	if (photoBusy) return;
	const index = photos.findIndex((p) => p.id === id);
	if (index < 0) return;
	const current = photos[index]!;
	photoBusy = true; renderTools(); renderAttachState(); renderPhotos();
	try {
		const rotated = await rotatePhoto(current, uid);
		await putPhoto(rotated);
		const liveIdx = photos.findIndex((p) => p.id === id);
		if (liveIdx < 0) return;
		const next = photos.map((p, i) => (i === liveIdx ? rotated : p));
		if (lightboxPhotoId === id) lightboxPhotoId = rotated.id;
		commit(clonePages(), next, true);
	} catch (error) {
		toast(error instanceof Error ? error.message : "Could not rotate that photo.", true);
	} finally {
		photoBusy = false; renderTools(); renderAttachState(); renderPhotos();
	}
}

async function handleSelectedFiles(fileList: FileList | null): Promise<void> {
	const files = fileList ? Array.from(fileList) : [];
	if (!files.length || onPaperCover()) return;
	if (photoBusy) { toast("Still adding the previous photo…"); return; }
	await hydrationPromise;
	if (onPaperCover()) return;
	const limit = inPaper ? MAX_PAPER_PAGES : MAX_PAGES;
	const currentTotal = inPaper && paperRun
		? paperRun.qs.reduce((sum, q, i) => sum + (i === paperRun!.current ? photos : q.photos).length, 0)
		: photos.length;
	const remaining = Math.max(0, limit - currentTotal);
	if (remaining === 0) {
		toast(inPaper ? `Limit of ${MAX_PAPER_PAGES} photos across this paper reached.` : `Limit of ${MAX_PAGES} photos per attach reached.`, true);
		return;
	}
	const chosen = files.slice(0, remaining);
	const skipped = files.length - chosen.length;
	const targetInPaper = inPaper, targetPaperKey = paperRun?.paper.key ?? null, targetQ = inPaper && paperRun ? paperRun.current : -1;
	photoBusy = true; renderTools(); renderAttachState();
	toast(chosen.length === 1 ? "Adding photo…" : `Adding ${chosen.length} photos…`);
	try {
		const added: PhotoItem[] = [];
		let failed = 0;
		for (const file of chosen) {
			try {
				const item = await processPhotoFile(file, uid);
				await putPhoto(item);
				added.push(item);
			} catch { failed++; }
		}
		if (!added.length) {
			toast("Could not read that photo.", true);
			return;
		}
		const sameTarget = inPaper === targetInPaper && (!targetInPaper || (paperRun?.paper.key === targetPaperKey && paperRun?.current === targetQ));
		if (sameTarget) {
			commit(clonePages(), [...photos, ...added], true);
			if (inPaper && paperRun?.startedAt) paperPhotoAdded();
		} else if (!targetInPaper && scratch) {
			scratch.photos = [...scratch.photos, ...added];
			save(true);
		} else if (targetInPaper && paperRun && paperRun.paper.key === targetPaperKey && paperRun.qs[targetQ]) {
			const q = paperRun.qs[targetQ]!;
			q.photos = [...q.photos, ...added];
			const now = Date.now();
			if (!q.firstStrokeAt) q.firstStrokeAt = now;
			q.lastStrokeAt = now;
			save(true);
		}
		const parts = [`Added ${added.length} photo${added.length === 1 ? "" : "s"}.`];
		if (skipped) parts.push(`Skipped ${skipped} over the ${limit}-item limit.`);
		if (failed) parts.push(`${failed} could not be read.`);
		toast(parts.join(" "), failed > 0);
	} finally {
		photoBusy = false; renderTools(); renderAttachState(); renderPhotos();
	}
}
cameraInput.addEventListener("change", () => {
	const files = cameraInput.files;
	void handleSelectedFiles(files).finally(() => { cameraInput.value = ""; });
});
libraryInput.addEventListener("change", () => {
	const files = libraryInput.files;
	void handleSelectedFiles(files).finally(() => { libraryInput.value = ""; });
});

// Wet ink: the stroke being written lives on one overlay canvas and is redrawn
// whole on every Pencil sample (clean curves, no seams); on lift it is painted
// once onto its page.
const wet = el("canvas", "pad-wet"); wet.setAttribute("aria-hidden", "true");
const wetG = wet.getContext("2d")!;
let wetBox: { x: number; y: number; w: number; h: number } | null = null;
function wetBegin(view: View): void {
	if (wet.parentElement !== view.wrap) view.wrap.append(wet);
	if (wet.width !== view.canvas.width || wet.height !== view.canvas.height) { wet.width = view.canvas.width; wet.height = view.canvas.height; }
	wet.style.width = view.canvas.style.width; wet.style.height = view.canvas.style.height;
	wetG.setTransform(view.scale, 0, 0, view.scale, 0, 0);
	wetG.clearRect(0, 0, PAGE_W, PAGE_H); wetBox = null;
}
function wetDraw(stroke: InkStroke, points: readonly InkPoint[]): void {
	if (wetBox) wetG.clearRect(wetBox.x, wetBox.y, wetBox.w, wetBox.h);
	drawInk(wetG, stroke, points, palette(), false);
	wetBox = inkBounds(stroke, points);
}
function wetEnd(): void { if (wetBox) wetG.clearRect(wetBox.x, wetBox.y, wetBox.w, wetBox.h); wetBox = null; }
/** Add a finished stroke without repainting every page. */
function commitStroke(view: View, finished: InkStroke): void {
	undoStack.push(snapshot()); if (undoStack.length > 200) undoStack.shift();
	redoStack = [];
	pages = clonePages().map((p) => (p.id === view.page.id ? { ...p, strokes: [...p.strokes, finished] } : p));
	for (const v of views) v.page = pages.find((p) => p.id === v.page.id) ?? v.page;
	paintStroke(view.g, finished, palette());
	wetEnd();
	renderTools(); save(); renderAttachState();
}

/** A scribble over ink: erase what it covers (one undo step), and drop the scribble. */
function scribbleOut(view: View, ids: readonly string[]): void {
	wetEnd();
	commit(clonePages().map((p) => (p.id === view.page.id ? { ...p, strokes: p.strokes.filter((s) => !ids.includes(s.id)) } : p)));
	if (!settings.scribbleTip) {
		settings.scribbleTip = true; save();
		toast("Scribbled out. Undo brings it back; you can turn this off in pen settings.");
	}
}

// ── Lasso selection (GoodNotes-style) ─────────────────────────────────────────
// Draw a free-form loop around ink: it closes back to where you started, and
// the ink mostly inside it is selected. The highlight IS that loop (dashed,
// lightly shaded) and it travels and scales with the ink. Drag inside the
// loop (Pencil or finger) to move; pull a handle on the loop to resize (the
// ink's thickness scales too). Touching outside the loop starts a new lasso.
// The menu deletes, duplicates or recolours. Each change is one undo step.
// While dragging, the ink rides on the wet canvas as a bitmap, so even a
// whole page of it moves smoothly.
const SELECT_COLOR = "#3b82f6";
const SVG_NS = "http://www.w3.org/2000/svg";
function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string> = {}): SVGElementTagNameMap[K] {
	const node = document.createElementNS(SVG_NS, tag);
	for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
	return node;
}
type Pt = { x: number; y: number };
let selection: { view: View; ids: string[]; outline: Pt[] } | null = null;
const selLayer = svgEl("svg", { class: "pad-sel", viewBox: `0 0 ${PAGE_W} ${PAGE_H}`, preserveAspectRatio: "none", "aria-hidden": "true" });
const selShape = svgEl("path", { class: "pad-sel-shape" });
selLayer.append(selShape);
const selHandles = (["nw", "ne", "sw", "se"] as const).map((corner) => {
	const g = svgEl("g", { class: "pad-sel-handle" }); g.dataset.corner = corner;
	const hit = svgEl("circle", { class: "pad-sel-hit" }), dot = svgEl("circle", { class: "pad-sel-dot" });
	g.append(hit, dot); selLayer.append(g);
	return { corner, g, hit, dot };
});
const selMenu = el("div", "pad-sel-menu"); selMenu.setAttribute("role", "toolbar"); selMenu.setAttribute("aria-label", "Selection");
selMenu.append(textButton("Delete", () => deleteSelection()), textButton("Duplicate", () => duplicateSelection()));
const selColors = (["ink", "blue", "red", "green"] as const).map((color) => {
	const b = el("button", "pad-sel-color"); b.type = "button"; b.setAttribute("aria-label", `Make it ${color === "ink" ? "default ink" : color}`);
	b.addEventListener("click", () => recolorSelection(color)); selMenu.append(b);
	return { b, color };
});

function selectedStrokes(): InkStroke[] {
	if (!selection) return [];
	const ids = new Set(selection.ids);
	return selection.view.page.strokes.filter((s) => ids.has(s.id));
}
const loopPath = (outline: readonly Pt[]) => (outline.length ? `M${outline.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join("L")}Z` : "");
/** Draw the selection's loop (and its handles), and the menu above it. */
function placeOutline(view: View, outline: readonly Pt[], showMenu: boolean): void {
	if (selLayer.parentNode !== view.wrap) view.wrap.append(selLayer, selMenu);
	const k = view.canvas.clientWidth / PAGE_W; // CSS px per page unit
	selLayer.style.width = view.canvas.style.width; selLayer.style.height = view.canvas.style.height;
	selShape.setAttribute("d", loopPath(outline));
	selShape.setAttribute("stroke-width", String(1.6 / k));
	selShape.setAttribute("stroke-dasharray", `${6 / k} ${5 / k}`);
	const handles = outlineHandles(outline);
	for (const { corner, g, hit, dot } of selHandles) {
		const p = handles?.[corner];
		g.style.display = p ? "" : "none";
		if (!p) continue;
		for (const c of [hit, dot]) { c.setAttribute("cx", String(p.x)); c.setAttribute("cy", String(p.y)); }
		hit.setAttribute("r", String(20 / k)); // a fingertip-sized grab area
		dot.setAttribute("r", String(6 / k)); dot.setAttribute("stroke-width", String(2 / k));
	}
	selMenu.hidden = !showMenu;
	if (!showMenu || !outline.length) return;
	// Above the loop (below it near the top of the page), kept on the page.
	let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
	for (const p of outline) { minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y); }
	const mw = selMenu.offsetWidth, mh = selMenu.offsetHeight, pageW = view.canvas.clientWidth;
	const above = minY * k - mh - 14;
	selMenu.style.left = `${Math.min(pageW - mw - 6, Math.max(6, ((minX + maxX) / 2) * k - mw / 2))}px`;
	selMenu.style.top = `${above >= 6 ? above : maxY * k + 14}px`;
}
function renderSelection(): void {
	const view = selection && views.find((v) => v.page.id === selection!.view.page.id);
	if (selection && view) {
		selection.view = view;
		const onPage = new Set(view.page.strokes.map((s) => s.id));
		selection.ids = selection.ids.filter((id) => onPage.has(id));
	}
	if (!view || !selection?.ids.length || selection.outline.length < 3) { selection = null; selLayer.remove(); selMenu.remove(); return; }
	for (const { b, color } of selColors) b.style.background = palette()[color];
	placeOutline(view, selection.outline, true);
}
function setSelection(view: View, ids: string[], outline: Pt[]): void { selection = ids.length ? { view, ids, outline } : null; renderSelection(); }
function clearSelection(): void { if (selection || selLayer.isConnected) { selection = null; renderSelection(); } }

/** The page list with the selection's page rebuilt by `edit`. */
function editSelectedPage(view: View, edit: (strokes: InkStroke[]) => InkStroke[]): Page[] {
	return clonePages().map((p) => (p.id === view.page.id ? { ...p, strokes: edit(p.strokes) } : p));
}
/** Replace each selected stroke via `make` (new ids), keep it selected, one undo step. */
function rewriteSelection(make: (stroke: InkStroke) => InkStroke, outline?: Pt[]): void {
	if (!selection) return;
	const { view } = selection, chosen = new Set(selection.ids), fresh: string[] = [];
	const next = editSelectedPage(view, (strokes) => strokes.map((s) => {
		if (!chosen.has(s.id)) return s;
		const made = make(s); fresh.push(made.id); return made;
	}));
	selection = { view, ids: fresh, outline: outline ?? selection.outline }; // re-drawn by the commit's layout
	commit(next);
}
function deleteSelection(): void {
	if (!selection) return;
	const { view } = selection, chosen = new Set(selection.ids);
	selection = null;
	commit(editSelectedPage(view, (strokes) => strokes.filter((s) => !chosen.has(s.id))));
}
function duplicateSelection(): void {
	const strokes = selectedStrokes(), box = strokesBox(strokes);
	if (!selection || !box) return;
	const shift = moveTransform(box, 24, 24);
	const copies = strokes.map((s) => transformStroke(s, shift, uid()));
	const { view } = selection;
	selection = { view, ids: copies.map((c) => c.id), outline: transformPoints(selection.outline, shift) };
	commit(editSelectedPage(view, (all) => [...all, ...copies]));
}
function recolorSelection(color: InkColor): void { rewriteSelection((s) => ({ ...s, id: uid(), color })); }

// Move / resize. The ink is lifted as a bitmap for the drag and committed as
// real strokes on release.
interface Lift { bitmap: HTMLCanvasElement; box: Box }
let gesture: {
	pointerId: number; target: Element; corner: Corner | undefined; start: Pt; ink: Box;
	outline: Pt[]; handles: Record<Corner, Pt> | null; t: Transform; lift: Lift;
} | null = null;
function liftSelection(view: View): Lift {
	const strokes = selectedStrokes(), ink = strokesBox(strokes)!, pad = 2;
	const box = { x: ink.x - pad, y: ink.y - pad, w: ink.w + 2 * pad, h: ink.h + 2 * pad };
	const bitmap = el("canvas");
	bitmap.width = Math.max(1, Math.ceil(box.w * view.scale)); bitmap.height = Math.max(1, Math.ceil(box.h * view.scale));
	const g = bitmap.getContext("2d")!;
	g.setTransform(view.scale, 0, 0, view.scale, -box.x * view.scale, -box.y * view.scale);
	for (const s of strokes) paintStroke(g, s, palette());
	const chosen = new Set(selection!.ids);
	paintPage(view.g, view.page.strokes.filter((s) => !chosen.has(s.id)), palette(), PAGE_W, PAGE_H);
	wetBegin(view);
	const lifted = { bitmap, box };
	drawLift(lifted, IDENTITY);
	return lifted;
}
function drawLift(lifted: Lift, t: Transform): void {
	wetG.clearRect(0, 0, PAGE_W, PAGE_H);
	const r = mapBox(lifted.box, t);
	wetG.drawImage(lifted.bitmap, r.x, r.y, r.w, r.h);
}
function selPoint(view: View, e: PointerEvent): Pt {
	const rect = view.canvas.getBoundingClientRect();
	return { x: ((e.clientX - rect.left) * PAGE_W) / rect.width, y: ((e.clientY - rect.top) * PAGE_H) / rect.height };
}
/** The handle (or the inside of the loop) a pointer landed on. */
function grabbed(target: EventTarget | null): { corner: Corner | undefined } | null {
	const node = target as Element | null;
	const handle = node?.closest?.(".pad-sel-handle") as SVGGElement | null;
	if (handle) return { corner: handle.dataset.corner as Corner };
	return node === selShape ? { corner: undefined } : null;
}
// Safari scrolls on a touch unless told not to: a touch on the loop or a handle is a drag.
selLayer.addEventListener("touchstart", (e) => { if (grabbed(e.target)) e.preventDefault(); }, { passive: false });
selLayer.addEventListener("pointerdown", (e) => {
	const grab = grabbed(e.target);
	if (!selection || gesture || !grab || (e.pointerType === "mouse" && e.button !== 0)) return;
	const ink = strokesBox(selectedStrokes());
	if (!ink) return;
	e.preventDefault(); e.stopPropagation(); panel.hidden = true;
	const target = e.target as Element;
	target.setPointerCapture(e.pointerId);
	gesture = {
		pointerId: e.pointerId, target, corner: grab.corner, start: selPoint(selection.view, e), ink,
		outline: selection.outline, handles: outlineHandles(selection.outline), t: IDENTITY, lift: liftSelection(selection.view),
	};
	selMenu.hidden = true;
});
selLayer.addEventListener("pointermove", (e) => {
	if (!gesture || !selection || e.pointerId !== gesture.pointerId) return;
	e.preventDefault();
	const p = selPoint(selection.view, e), { corner, handles } = gesture;
	gesture.t = corner && handles
		? resizeTransform(handles[OPPOSITE[corner]], handles[corner], p, gesture.ink)
		: moveTransform(gesture.ink, p.x - gesture.start.x, p.y - gesture.start.y);
	drawLift(gesture.lift, gesture.t);
	placeOutline(selection.view, transformPoints(gesture.outline, gesture.t), false);
});
function endGesture(e: PointerEvent): void {
	if (!gesture || e.pointerId !== gesture.pointerId) return;
	const { t, target, outline } = gesture; gesture = null;
	if (target.hasPointerCapture(e.pointerId)) target.releasePointerCapture(e.pointerId);
	wetG.clearRect(0, 0, PAGE_W, PAGE_H);
	if (!selection) return;
	if (isIdentity(t) || e.type === "pointercancel") {
		const { view } = selection;
		paintPage(view.g, view.page.strokes, palette(), PAGE_W, PAGE_H);
		renderSelection();
		return;
	}
	rewriteSelection((s) => transformStroke(s, t, uid()), transformPoints(outline, t));
}
selLayer.addEventListener("pointerup", endGesture);
selLayer.addEventListener("pointercancel", endGesture);
selLayer.addEventListener("contextmenu", (e) => e.preventDefault());

/** The lasso while it's being drawn: the path so far, already closed back to
 *  its start (a dot marks the start), with the area it will select shaded. */
function drawLasso(loop: readonly InkPoint[]): void {
	wetG.clearRect(0, 0, PAGE_W, PAGE_H);
	if (!loop.length) return;
	wetG.save();
	if (loop.length > 1) {
		wetG.beginPath(); wetG.moveTo(loop[0]!.x, loop[0]!.y);
		for (const p of loop) wetG.lineTo(p.x, p.y);
		wetG.closePath();
		wetG.fillStyle = "rgba(59, 130, 246, 0.08)"; wetG.fill("evenodd");
		wetG.setLineDash([6, 5]); wetG.lineWidth = 1.6; wetG.lineJoin = "round"; wetG.lineCap = "round";
		wetG.strokeStyle = SELECT_COLOR; wetG.stroke();
	}
	wetG.setLineDash([]);
	wetG.beginPath(); wetG.arc(loop[0]!.x, loop[0]!.y, 3.5, 0, Math.PI * 2);
	wetG.fillStyle = SELECT_COLOR; wetG.fill();
	wetG.restore();
}

/** Apple Pencil draws; fingers scroll (palm rejection). A mouse also draws, for testing. */
function attachInput(view: View): void {
	const { canvas } = view;
	// Stop Safari from scrolling when the touch is the Pencil; finger touches scroll natively.
	canvas.addEventListener("touchstart", (event) => {
		if ([...event.touches].some((t) => (t as Touch & { touchType?: string }).touchType === "stylus")) event.preventDefault();
	}, { passive: false });
	canvas.addEventListener("touchmove", (event) => {
		if ([...event.touches].some((t) => (t as Touch & { touchType?: string }).touchType === "stylus")) event.preventDefault();
	}, { passive: false });
	let pointer: number | undefined, stroke: InkStroke | undefined, input: InkInput | undefined, strokeT0 = 0;
	let erasing: { before: Snap; changed: boolean } | undefined;
	let lasso: InkPoint[] | undefined;
	// A finger tap on the page (not a scroll) drops the selection, as in GoodNotes.
	let tap: { id: number; x: number; y: number } | undefined;
	canvas.addEventListener("pointerdown", (e) => { if (e.pointerType === "touch") tap = selection ? { id: e.pointerId, x: e.clientX, y: e.clientY } : undefined; });
	canvas.addEventListener("pointerup", (e) => {
		if (tap?.id === e.pointerId && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) < 10) clearSelection();
		if (tap?.id === e.pointerId) tap = undefined;
	});
	canvas.addEventListener("pointercancel", (e) => { if (tap?.id === e.pointerId) tap = undefined; });
	const toPage = (e: PointerEvent): InkPoint => {
		const rect = canvas.getBoundingClientRect();
		const p = e.pointerType === "pen" ? Math.max(0.05, e.pressure || 0) : 0.5;
		return { x: ((e.clientX - rect.left) * PAGE_W) / rect.width, y: ((e.clientY - rect.top) * PAGE_H) / rect.height, p };
	};
	const eraseAt = (pt: InkPoint) => {
		const hit = strokesHit(view.page.strokes, pt.x, pt.y, 10);
		if (!hit.length) return;
		const page = pages.find((p) => p.id === view.page.id);
		if (!page) return;
		page.strokes = page.strokes.filter((s) => !hit.includes(s.id));
		view.page = page; erasing!.changed = true;
		paintPage(view.g, page.strokes, palette(), PAGE_W, PAGE_H);
	};
	canvas.addEventListener("pointerdown", (e) => {
		if (e.pointerType === "touch" || pointer !== undefined || (e.pointerType === "mouse" && e.button !== 0)) return;
		if (swallowPointer === e.pointerId) { swallowPointer = undefined; e.preventDefault(); return; }
		e.preventDefault(); panel.hidden = true;
		pointer = e.pointerId; canvas.setPointerCapture(e.pointerId);
		const pt = toPage(e);
		if (tool === "eraser" || (e.buttons & 32) !== 0) {
			erasing = { before: snapshot(), changed: false };
			// Work on a fresh copy so the snapshot stays intact.
			pages = clonePages(); view.page = pages.find((p) => p.id === view.page.id)!;
			eraseAt(pt);
			return;
		}
		if (tool === "lasso") {
			clearSelection();
			lasso = [pt];
			wetBegin(view); drawLasso(lasso);
			return;
		}
		strokeT0 = Date.now(); paperPenDown();
		input = new InkInput(settings.smoothing / 100);
		input.add(pt);
		stroke = { id: uid(), color: settings.color, size: currentSize(), pen: settings.pen, points: [] };
		wetBegin(view); wetDraw(stroke, input.live());
	});
	canvas.addEventListener("pointermove", (e) => {
		if (e.pointerId !== pointer) return;
		e.preventDefault();
		const samples = e.getCoalescedEvents?.().length ? e.getCoalescedEvents() : [e];
		for (const sample of samples) {
			const pt = toPage(sample);
			if (erasing) { eraseAt(pt); continue; }
			if (lasso) { lasso.push(pt); continue; }
			input?.add(pt);
		}
		if (lasso) drawLasso(lasso);
		if (stroke && input) wetDraw(stroke, input.live());
	});
	const end = (e: PointerEvent) => {
		if (e.pointerId !== pointer) return;
		pointer = undefined;
		if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
		if (erasing) {
			const { before, changed } = erasing; erasing = undefined;
			if (changed) { undoStack.push(before); if (undoStack.length > 200) undoStack.shift(); redoStack = []; afterEdit(); paperEvent("erase"); }
			else { pages = before.pages; photos = before.photos; }
			return;
		}
		if (lasso) {
			const loop = lasso; lasso = undefined;
			wetG.clearRect(0, 0, PAGE_W, PAGE_H);
			const outline = closeLoop(loop);
			if (e.type === "pointerup" && outline.length) setSelection(view, lassoSelect(loop, view.page.strokes), outline);
			return;
		}
		if (stroke && input) {
			const finished: InkStroke = { ...stroke, points: input.finish(e.type === "pointerup" ? toPage(e) : undefined) };
			// Judge the scribble by the Pencil's raw path: stabilization would
			// round a small, quick scrub away.
			const raw = { ...finished, points: [...input.points] };
			stroke = undefined; input = undefined;
			const erase = settings.scribble ? scribbleTargets(raw, view.page.strokes) : [];
			if (erase.length) { scribbleOut(view, erase); paperEvent("scribble"); }
			else { commitStroke(view, finished); paperStroke(view, finished, strokeT0); }
		}
	};
	canvas.addEventListener("pointerup", end);
	canvas.addEventListener("pointercancel", end);
	canvas.addEventListener("contextmenu", (e) => e.preventDefault());
}

// ── Question card ─────────────────────────────────────────────────────────────
function richText(target: HTMLElement, text: string): void {
	target.classList.add("pad-md");
	target.innerHTML = markdownToHtml(text);
	renderMathInElement(target, {
		delimiters: [
			{ left: "$$", right: "$$", display: true }, { left: "\\[", right: "\\]", display: true },
			{ left: "$", right: "$", display: false }, { left: "\\(", right: "\\)", display: false },
		],
		throwOnError: false,
	});
}
let shownChecks = new Set<string>();
let questionOpen = true;
function renderQuestion(question: PadQuestion | null, laptopOnline: boolean): void {
	questionCard.replaceChildren();
	questionCard.hidden = false;
	if (!laptopOnline) { questionCard.append(el("div", "pad-q-label", "Mac"), el("p", "pad-q-muted", "Open a session in LearnHarness on your Mac to connect this pad.")); return; }
	if (!question) { questionCard.append(el("div", "pad-q-label", "No question waiting"), el("p", "pad-q-muted", "Your pages will go with your next message to the teacher.")); return; }
	const head = el("button", "pad-q-head"); head.type = "button";
	head.append(el("span", "pad-q-label", question.label + (question.multiSelect ? " · select all that apply" : "")), el("span", "pad-q-toggle", questionOpen ? "Hide" : "Show"));
	head.addEventListener("click", () => { questionOpen = !questionOpen; renderQuestion(question, laptopOnline); });
	questionCard.append(head);
	if (!questionOpen) return;
	if (question.gated && !shownChecks.has(question.id)) {
		const reveal = textButton("Show the check", () => { shownChecks.add(question.id); renderQuestion(question, laptopOnline); }, "pad-outline");
		questionCard.append(el("p", "pad-q-muted", "A check is waiting. Read the lesson first, then show it here or open it on the Mac."), reveal);
		return;
	}
	const text = el("div", "pad-q-text"); richText(text, question.text); questionCard.append(text);
	if (question.details) { const d = el("div", "pad-q-details"); richText(d, question.details); questionCard.append(d); }
	if (question.options.length) {
		const list = el("ol", "pad-q-options");
		for (const option of question.options) { const li = el("li", "pad-q-option"); richText(li, option); list.append(li); }
		questionCard.append(list, el("p", "pad-q-muted", "Choose your answer on the Mac; write your working here."));
	}
}

// ── Exam paper mode ───────────────────────────────────────────────────────────
function paperElapsed(q: PaperQ, now = Date.now()): number { return q.activeMs + (q.runningSince ? now - q.runningSince : 0); }
const clock = (ms: number) => { const total = Math.floor(ms / 1000), m = Math.floor(total / 60), sec = total % 60; return `${m}:${String(sec).padStart(2, "0")}`; };
const openQ = (): PaperQ | null => (inPaper && paperRun ? paperRun.qs[paperRun.current] ?? null : null);
function pauseQ(q: PaperQ): void { if (q.runningSince) { q.activeMs += Date.now() - q.runningSince; q.runningSince = null; } }
/** A started question's clock runs whenever it is the open question. */
function resumeQ(q: PaperQ): void { if (paperRun?.startedAt && q.firstStrokeAt && !q.runningSince && document.visibilityState === "visible") q.runningSince = Date.now(); }
function paperEvent(type: string): void {
	if (!inPaper || !paperRun) return;
	paperRun.events.push({ t: Date.now(), type, n: openQ()?.n ?? null });
	if (paperRun.events.length > 5000) paperRun.events.shift();
}
/** The Pencil touched the open question: its clock starts (or keeps) running. */
function paperPenDown(): void {
	const q = openQ();
	if (!q) return;
	const now = Date.now();
	if (!paperRun!.startedAt) return; // the cover is showing: nothing to write on yet
	if (!q.firstStrokeAt) { q.firstStrokeAt = now; paperEvent("start"); }
	if (!q.runningSince) q.runningSince = now;
	renderPaperClocks();
}
function paperStroke(view: View, stroke: InkStroke, t0: number): void {
	const q = openQ(), box = inkBounds(stroke, stroke.points);
	if (!q || !box) return;
	const now = Date.now();
	q.lastStrokeAt = now;
	q.strokes.push({ id: stroke.id, page: view.page.id, t0, t1: now, x0: Math.round(box.x), x1: Math.round(box.x + box.w), y0: Math.round(box.y), y1: Math.round(box.y + box.h) });
}
/** A photo was added to the open exam question: mark it started and active. */
function paperPhotoAdded(): void {
	const q = openQ();
	if (!q || !paperRun?.startedAt) return;
	const now = Date.now();
	if (!q.firstStrokeAt) { q.firstStrokeAt = now; paperEvent("start"); }
	q.lastStrokeAt = now;
	if (!q.runningSince && document.visibilityState === "visible") q.runningSince = now;
	paperEvent("photo");
	save(true);
	renderPaperBar();
}
const stashOpen = (q: PaperQ) => { q.pages = pages; q.photos = photos; q.undo = undoStack; q.redo = redoStack; };
const loadPages = (from: { pages: Page[]; photos: PhotoItem[]; undo: Snap[]; redo: Snap[] }) => {
	pages = from.pages.length ? from.pages : [blankPage()]; photos = from.photos; undoStack = from.undo; redoStack = from.redo;
};
const freshRun = (paper: PadPaper): PaperRun => ({
	paper, current: 0, startedAt: null, events: [],
	qs: paper.questions.map((q) => ({ n: q.n, pages: [blankPage()], photos: [], undo: [], redo: [], activeMs: 0, runningSince: null, firstStrokeAt: null, lastStrokeAt: null, strokes: [] })),
});
const runHasContent = (run: PaperRun) => run.qs.some((q, i) => {
	const livePages = inPaper && i === run.current ? pages : q.pages;
	const livePhotos = inPaper && i === run.current ? photos : q.photos;
	return hasPaperQuestionContent({
		hasInk: livePages.some((p) => p.strokes.length > 0),
		photoCount: livePhotos.length,
		pendingPhotoCount: pendingPaperPhotoIds.get(q.n)?.length ?? 0,
	});
});
function afterPaperSwitch(): void {
	closeLightbox();
	rebuildPages(); renderPhotos(); renderTools(); save(true); renderAttachState(); renderQuestionArea(); renderPaperBar();
	scroller.scrollTo({ top: 0 });
}
/** Open the paper (resuming it if it is the one already in progress). */
function enterPaper(paper: PadPaper): void {
	if (!paperRun || paperRun.paper.key !== paper.key) {
		if (paperRun && paperRun.paper.key !== paper.key && runHasContent(paperRun) && !confirm(`Start "${paper.title}"? Your answers to "${paperRun.paper.title}" were never handed in and will be dropped.`)) return;
		if (inPaper) leavePaper();
		pendingPaperPhotoIds.clear();
		paperRun = freshRun(paper);
	}
	if (inPaper) return;
	clearSelection();
	scratch = { pages, photos, undo: undoStack, redo: redoStack };
	inPaper = true;
	const q = openQ()!;
	loadPages(q); resumeQ(q); paperEvent("open");
	afterPaperSwitch();
}
/** Back to the scratchpad; the paper (and its clocks, paused) waits. */
function leavePaper(): void {
	if (!inPaper || !paperRun) return;
	clearSelection();
	const q = openQ()!;
	paperEvent("leave"); pauseQ(q); stashOpen(q);
	inPaper = false;
	loadPages(scratch ?? { pages: [blankPage()], photos: [], undo: [], redo: [] }); scratch = null;
	afterPaperSwitch();
}
function goToQuestion(index: number): void {
	if (!inPaper || !paperRun || index === paperRun.current || index < 0 || index >= paperRun.qs.length) return;
	clearSelection();
	const from = openQ()!;
	paperEvent("leave"); pauseQ(from); stashOpen(from);
	paperRun.current = index;
	const to = openQ()!;
	loadPages(to); resumeQ(to); paperEvent("open");
	afterPaperSwitch();
}
nextQuestionButton.addEventListener("click", () => { if (paperRun) goToQuestion(paperRun.current + 1); });
document.addEventListener("visibilitychange", () => {
	if (document.visibilityState === "hidden") save(true);
	const q = openQ();
	if (!q) return;
	if (document.visibilityState === "hidden") { paperEvent("hidden"); pauseQ(q); save(true); }
	else { resumeQ(q); paperEvent("visible"); }
});

let clockLabels: { q: PaperQ; label: HTMLElement }[] = [];
let totalLabel: HTMLElement | null = null;
function renderPaperClocks(): void {
	if (!paperRun) return;
	const now = Date.now();
	for (const { q, label } of clockLabels) label.textContent = q.firstStrokeAt ? clock(paperElapsed(q, now)) : "–";
	if (totalLabel) {
		const used = paperRun.startedAt ? now - paperRun.startedAt : 0, limit = paperRun.paper.durationMinutes;
		totalLabel.textContent = limit ? `${clock(used)} / ${limit}:00` : clock(used);
		totalLabel.classList.toggle("is-over", !!limit && used > limit * 60_000);
	}
}
let clockTicks = 0;
setInterval(() => {
	if (!inPaper) return;
	renderPaperClocks();
	if (++clockTicks % 10 === 0) save(); // keep the clocks if Safari drops the tab
}, 1000);

/** The strip under the toolbar: a waiting paper's invitation, or the open paper's question tabs. */
function renderPaperBar(): void {
	clockLabels = []; totalLabel = null;
	paperBar.replaceChildren();
	const offered = server?.paper && !server.paper.submittedAt ? server.paper : null;
	nextQuestionButton.hidden = !inPaper || !paperRun || paperRun.current >= paperRun.qs.length - 1;
	if (inPaper && paperRun) {
		const run = paperRun;
		nextQuestionButton.textContent = `Next: Question ${run.qs[run.current + 1]?.n ?? ""} →`;
		const head = el("div", "pad-paper-head");
		totalLabel = el("span", "pad-paper-total");
		head.append(el("span", "pad-paper-title", run.paper.title), totalLabel);
		if (!run.startedAt) {
			nextQuestionButton.hidden = true;
			const back = textButton("Scratchpad", () => leavePaper(), "pad-outline");
			paperBar.append(el("div", "pad-paper-head", run.paper.title), back);
			paperBar.hidden = false;
			return;
		}
		const tabs = el("div", "pad-paper-tabs"); tabs.setAttribute("role", "tablist");
		run.qs.forEach((q, i) => {
			const tab = el("button", `pad-btn pad-paper-tab${i === run.current ? " is-active" : ""}${q.firstStrokeAt ? " is-started" : ""}`);
			tab.type = "button"; tab.setAttribute("role", "tab"); tab.setAttribute("aria-selected", String(i === run.current));
			const label = el("span", "pad-paper-clock");
			tab.append(el("span", "", `Q${q.n}`), label);
			tab.addEventListener("click", () => goToQuestion(i));
			clockLabels.push({ q, label });
			tabs.append(tab);
		});
		const scratchBtn = textButton("Scratchpad", () => leavePaper(), "pad-outline");
		scratchBtn.title = "Leave the paper for the scratchpad. Its clocks pause until you come back.";
		paperBar.append(head, tabs, scratchBtn);
		paperBar.hidden = false;
		renderPaperClocks();
		tabs.querySelector(".is-active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
		return;
	}
	const resumable = paperRun && (!offered || offered.key === paperRun.paper.key) ? paperRun.paper : null;
	const target = resumable ?? offered;
	if (!target) { paperBar.hidden = true; return; }
	const parts = [`${target.questions.length} question${target.questions.length === 1 ? "" : "s"}`];
	if (target.durationMinutes) parts.push(`${target.durationMinutes} min`);
	const note = el("span", "pad-paper-invite", `${resumable ? "Paper in progress" : "Exam paper ready"}: ${target.title} · ${parts.join(" · ")}`);
	paperBar.append(note, textButton(resumable ? "Back to paper" : "Open paper", () => enterPaper(target), "pad-primary"));
	paperBar.hidden = false;
}

function renderPaperQuestion(run: PaperRun): void {
	const q = run.paper.questions[run.current]!;
	questionCard.replaceChildren();
	questionCard.hidden = false;
	const label = `Question ${q.n}${q.marks ? ` · ${q.marks} mark${q.marks === 1 ? "" : "s"}` : ""}`;
	questionCard.append(el("div", "pad-q-label", `${label} · ${run.current + 1} of ${run.qs.length}`));
	const text = el("div", "pad-q-text");
	if (run.paper.images) paperImage(text, String(q.n), () => richText(text, q.text));
	else richText(text, q.text);
	questionCard.append(text);
}
/** A page the Mac typeset with LaTeX; `fallback` renders the text if it cannot load. */
function paperImage(target: HTMLElement, which: string, fallback: () => void): void {
	const img = document.createElement("img");
	img.className = "pad-latex"; img.alt = ""; img.decoding = "async";
	img.src = `/api/paper/image?n=${encodeURIComponent(which)}&k=${encodeURIComponent(paperRun?.paper.key ?? "")}`;
	img.addEventListener("error", () => { img.remove(); fallback(); }, { once: true });
	target.append(img);
}
/** Before Start: the cover page and a Start button; nothing is timed yet. */
function renderCover(run: PaperRun): void {
	coverView.replaceChildren();
	const sheet = el("div", "pad-cover-sheet");
	const written = () => {
		const p = run.paper, total = p.questions.reduce((s, q) => s + (q.marks ?? 0), 0);
		if (p.course) sheet.append(el("div", "pad-cover-course", p.course));
		sheet.append(el("h1", "pad-cover-title", p.title));
		const facts = [`${p.questions.length} question${p.questions.length === 1 ? "" : "s"}`];
		if (total) facts.push(`${total} marks`);
		if (p.durationMinutes) facts.push(`${p.durationMinutes} minutes`);
		sheet.append(el("div", "pad-cover-facts", facts.join(" · ")));
		if (p.instructions) { const d = el("div", "pad-cover-instructions"); richText(d, p.instructions); sheet.append(d); }
	};
	if (run.paper.images) paperImage(sheet, "cover", written); else written();
	const start = textButton("Start", () => startPaper(), "pad-primary pad-cover-start");
	coverView.append(sheet, start, el("p", "pad-cover-note", "The clock starts when you tap Start. Each question keeps its own time too."));
}
function startPaper(): void {
	if (!inPaper || !paperRun || paperRun.startedAt) return;
	paperRun.startedAt = Date.now();
	paperEvent("start-paper");
	afterPaperSwitch();
}
function renderQuestionArea(): void {
	const onCover = onPaperCover();
	coverView.hidden = !onCover;
	pageList.hidden = addPageButton.hidden = onCover;
	renderPhotos();
	renderTools();
	if (onCover) { questionCard.hidden = true; renderCover(paperRun!); return; }
	if (inPaper && paperRun) renderPaperQuestion(paperRun);
	else renderQuestion(server?.question ?? null, !!server?.laptop.online);
}

/** One answer page as an image that keeps its top: page y maps to image y × scale. */
async function exportAnswerPage(page: Page): Promise<{ data: string; width: number; height: number; scale: number; pageId: string } | null> {
	const band = inkBand(page.strokes);
	if (!band) return null;
	const scale = exportScale(band.bottom);
	const canvas = document.createElement("canvas");
	canvas.width = Math.round(PAGE_W * scale); canvas.height = Math.max(1, Math.round(band.bottom * scale));
	const g = canvas.getContext("2d")!;
	g.setTransform(scale, 0, 0, scale, 0, 0);
	paintPage(g, page.strokes, PALETTES.export, PAGE_W, PAGE_H);
	await new Promise((resolve) => setTimeout(resolve, 0));
	return { data: canvas.toDataURL("image/png").split(",")[1]!, width: canvas.width, height: canvas.height, scale, pageId: page.id };
}
async function handInPaper(): Promise<void> {
	if (busy || photoBusy || !inPaper || !paperRun) return;
	await hydrationPromise;
	if (busy || photoBusy || !inPaper || !paperRun) return;
	const run = paperRun, open = openQ()!;
	stashOpen(open);
	if (!runHasContent(run)) { toast("Write or add a photo first.", true); return; }
	const totalItems = run.qs.reduce((sum, q) => sum + q.photos.length + q.pages.filter((p) => p.strokes.length > 0).length, 0);
	if (totalItems > MAX_PAPER_PAGES) { toast(`At most ${MAX_PAPER_PAGES} pages and photos per paper.`, true); return; }
	const lines = run.qs.map((q) => {
		const attempted = !!q.firstStrokeAt || q.photos.length > 0;
		const statusLabel = !attempted ? "not attempted"
			: q.firstStrokeAt ? clock(paperElapsed(q))
			: `${q.photos.length} photo${q.photos.length === 1 ? "" : "s"}`;
		return `Q${q.n}: ${statusLabel}`;
	});
	if (!confirm(`Hand in "${run.paper.title}"?\n\n${lines.join("\n")}`)) return;
	busy = true; renderAttachState(); toast("Handing in…");
	pauseQ(open); paperEvent("hand-in");
	try {
		const questions = [];
		for (const q of run.qs) {
			const exported: { data: string; width: number; height: number; scale: number; pageId: string }[] = [];
			for (const photo of q.photos) exported.push({ data: photo.data, width: photo.width, height: photo.height, scale: 1, pageId: photo.id });
			for (const page of q.pages) { const out = await exportAnswerPage(page); if (out) exported.push(out); }
			const alive = new Set(q.pages.flatMap((p) => p.strokes.map((s) => s.id)));
			questions.push({
				n: q.n, seconds: Math.round(paperElapsed(q) / 1000), firstStrokeAt: q.firstStrokeAt, lastStrokeAt: q.lastStrokeAt, pages: exported,
				strokes: q.strokes.map(({ id, ...s }) => ({ ...s, erased: !alive.has(id) })),
			});
		}
		const res = await fetch("/api/paper/submit", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: run.paper.key, startedAt: run.startedAt, questions, events: run.events }) });
		const body = await res.json().catch(() => ({})) as { error?: string; pages?: number };
		if (!res.ok) throw new Error(body.error ?? `The Mac refused the paper (${res.status}).`);
		inPaper = false; paperRun = null; pendingPaperPhotoIds.clear();
		loadPages(scratch ?? { pages: [blankPage()], photos: [], undo: [], redo: [] }); scratch = null;
		afterPaperSwitch();
		void prunePhotos(referencedPhotoIds());
		toast("Handed in. Ask your Exam Practice chat on the Mac to mark it.");
	} catch (error) {
		resumeQ(open);
		toast(error instanceof Error ? error.message : "Could not reach the Mac.", true);
	} finally { busy = false; renderAttachState(); }
}

// ── Connection to the Mac ─────────────────────────────────────────────────────
let server: PadState | null = null;
let busy = false;
let pendingSubmit: string | null = null;
let toastTimer: number | undefined;
function toast(message: string, error = false): void {
	toastBox.textContent = message; toastBox.classList.toggle("is-error", error); toastBox.classList.add("is-visible");
	clearTimeout(toastTimer); toastTimer = window.setTimeout(() => toastBox.classList.remove("is-visible"), error ? 7000 : 4000);
}
function renderAttachState(): void {
	const online = !!server?.laptop.online;
	statusDot.classList.toggle("is-on", online);
	const attached = server?.attached.count ?? 0;
	const unsentChanges = attached > 0 && !!lastAttach && lastAttach.attachId === server?.attached.attachId && lastAttach.signature !== signature();
	statusText.textContent = !server ? "Connecting…" : !online ? "Mac offline"
		: attached ? `${attached} page${attached === 1 ? "" : "s"} attached${unsentChanges ? " · edited since" : ""}` : (server.laptop.title ?? "Connected");
	const disabled = !canSubmitPad({ busy, photoBusy, online });
	attachBtn.disabled = submitBtn.disabled = disabled;
	attachBtn.hidden = submitBtn.hidden = inPaper; handInBtn.hidden = !inPaper || !paperRun?.startedAt; handInBtn.disabled = disabled;
	attachBtn.textContent = attached ? "Re-attach" : "Attach";
}
function apply(state: PadState): void {
	const questionChanged = state.question?.id !== server?.question?.id;
	server = state;
	if (questionChanged) questionOpen = true;
	renderQuestionArea();
	renderAttachState();
	renderPaperBar();
}

async function exportPages(): Promise<{ data: string; width: number; height: number }[]> {
	const out: { data: string; width: number; height: number }[] = [];
	for (const photo of photos) out.push({ data: photo.data, width: photo.width, height: photo.height });
	for (const page of pages) {
		const band = inkBand(page.strokes);
		if (!band) continue;
		const scale = exportScale(band.bottom - band.top);
		const canvas = document.createElement("canvas");
		canvas.width = Math.round(PAGE_W * scale); canvas.height = Math.max(1, Math.round((band.bottom - band.top) * scale));
		const g = canvas.getContext("2d")!;
		g.setTransform(scale, 0, 0, scale, 0, -band.top * scale);
		paintPage(g, page.strokes, PALETTES.export, PAGE_W, PAGE_H);
		out.push({ data: canvas.toDataURL("image/png").split(",")[1]!, width: canvas.width, height: canvas.height });
		await new Promise((resolve) => setTimeout(resolve, 0));
	}
	return out;
}

async function send(submit: boolean): Promise<void> {
	if (busy || photoBusy) return;
	await hydrationPromise;
	if (busy || photoBusy || inPaper) return;
	if (!hasContent()) { toast("Write or add a photo first.", true); return; }
	const totalItems = photos.length + pages.filter((p) => p.strokes.length > 0).length;
	if (totalItems > MAX_PAGES) { toast(`At most ${MAX_PAGES} pages and photos per attach.`, true); return; }
	busy = true; renderAttachState();
	toast(submit ? "Sending and submitting…" : "Attaching…");
	try {
		const exported = await exportPages();
		const sig = signature();
		const res = await fetch("/api/attach", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pages: exported, submit }) });
		const body = await res.json().catch(() => ({})) as { error?: string; attachId?: string; count?: number; requestId?: string | null };
		if (!res.ok || !body.attachId) throw new Error(body.error ?? `The Mac refused the pages (${res.status}).`);
		lastAttach = { attachId: body.attachId, signature: sig }; save(true);
		pendingSubmit = body.requestId ?? null;
		if (!submit) toast(`Attached ${body.count} page${body.count === 1 ? "" : "s"}. Finish your answer on the Mac and submit there.`);
	} catch (error) {
		toast(error instanceof Error ? error.message : "Could not reach the Mac.", true);
	} finally { busy = false; renderAttachState(); }
}

function onEvent(event: PadEvent): void {
	if (event.type === "state") apply(event.state);
	else if (event.type === "submit-result" && event.requestId === pendingSubmit) {
		pendingSubmit = null;
		toast(event.ok ? "Submitted on your Mac…" : event.message, !event.ok);
	} else if (event.type === "accepted") {
		void hydrationPromise.then(() => {
			if (lastAttach?.attachId !== event.attachId) return;
			// The teacher has these pages. Start fresh, unless you kept editing after attaching.
			if (lastAttach.signature === signature()) {
				clearSelection();
				closeLightbox();
				undoStack = []; redoStack = []; pages = [blankPage()]; photos = []; lastAttach = undefined; afterEdit(true);
				void prunePhotos(referencedPhotoIds());
				scroller.scrollTo({ top: 0 });
				toast("The teacher has your pages. New page ready.");
			} else { lastAttach = undefined; save(true); toast("Sent. You edited after attaching; attach again to send the rest."); }
		});
	}
}
function connect(): void {
	const source = new EventSource("/api/events");
	source.onmessage = (message) => { try { onEvent(JSON.parse(message.data) as PadEvent); } catch { /* ignore */ } };
	source.onerror = () => {
		if (server) { server = { ...server, laptop: { ...server.laptop, online: false } }; renderAttachState(); }
		if (source.readyState === EventSource.CLOSED) setTimeout(connect, 3000);
	};
}
document.addEventListener("visibilitychange", () => {
	if (document.visibilityState === "visible") fetch("/api/state").then((r) => r.json()).then((s: PadState) => apply(s)).catch(() => {});
});

async function hydrateSavedPhotos(): Promise<void> {
	const ids = new Set<string>(pendingScratchPhotoIds);
	for (const list of pendingPaperPhotoIds.values()) for (const id of list) ids.add(id);
	if (ids.size) {
		const loaded = await getPhotosByIds([...ids]);
		const merge = (savedIds: readonly string[], live: readonly PhotoItem[]) => {
			const seen = new Set(live.map((p) => p.id));
			const restored: PhotoItem[] = [];
			for (const id of savedIds) {
				if (seen.has(id)) continue;
				const item = loaded.get(id);
				if (item) { seen.add(id); restored.push(item); }
			}
			return [...restored, ...live];
		};
		if (pendingScratchPhotoIds.length) {
			if (inPaper && scratch) scratch.photos = merge(pendingScratchPhotoIds, scratch.photos);
			else if (!inPaper) photos = merge(pendingScratchPhotoIds, photos);
		}
		if (paperRun) {
			for (let i = 0; i < paperRun.qs.length; i++) {
				const q = paperRun.qs[i]!;
				const qIds = pendingPaperPhotoIds.get(q.n);
				if (!qIds?.length) continue;
				if (inPaper && i === paperRun.current) photos = merge(qIds, photos);
				else q.photos = merge(qIds, q.photos);
			}
		}
		pendingScratchPhotoIds = [];
		pendingPaperPhotoIds.clear();
		renderPhotos();
		renderTools();
		renderAttachState();
		renderPaperBar();
	}
	await prunePhotos(referencedPhotoIds());
}

if (inPaper && paperRun) {
	// Reopened mid-paper: back to the open question (its clock stays paused until you write).
	inPaper = false; scratch = null;
	enterPaper(paperRun.paper);
}
const hydrationPromise = hydrateSavedPhotos().catch(() => {
	pendingScratchPhotoIds = [];
	pendingPaperPhotoIds.clear();
});
rebuildPages();
renderPhotos();
renderTools();
renderAttachState();
renderQuestionArea();
renderPaperBar();
connect();
