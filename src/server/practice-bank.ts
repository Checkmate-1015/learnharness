import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { stores } from "./stores.ts";
import { orchestrationStore } from "../store/orchestration.ts";
import { paperDir, practiceStore } from "../store/practice.ts";
import { practiceScopeOf, type PracticeScope } from "./practice.ts";
import { ipadPages, openPaperOnIpad, processSummary, readIpadHandIn, timeOverlay } from "./practice-ipad.ts";
import { folderLineage } from "../core/orchestration.ts";
import {
	guessSourceKind, isMultipleChoice, localDay, MISTAKE_TYPES, QUESTION_ORIGINS, READABLE_EXTENSIONS, shortId, slug, SOURCE_KINDS,
	type Attempt, type AttemptResult, type BankQuestion, type McSheet, type MistakeType, SHEET_H, type Paper, type PaperQuestion, type QuestionOrigin, type SourceFile, type SourceKind,
} from "../core/practice.ts";
import { compileTex, findPdflatex, ipadTex, keyTex, markedTex, paperTex } from "./practice-latex.ts";
import { annotationSvg, keyHtml, markedHtml, paperHtml, type Annotation, type ScanPage } from "./practice-render.ts";
import { composeSheet, pngDimensions, planSheets } from "./practice-mc-sheets.ts";
import { getHeadless, htmlToPdf } from "../agent/subagents/headless.ts";
import { checkImageDimensions } from "../agent/tools/learner-image-dimensions.ts";

/**
 * LOCAL PATCH (practice-orchestrator): the question bank (built from the
 * course folder's files), paper generation (printable PDF + answer key)
 * and marking of scanned attempts (marks drawn onto the scan).
 */

const now = () => new Date().toISOString();
const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…` : t);

function requireScope(chatId: string): PracticeScope {
	const scope = practiceScopeOf(chatId);
	if (!scope) throw new Error("This chat is not an Exam Practice Orchestrator inside a course.");
	return scope;
}

const expand = (p: string) => (p === "~" ? os.homedir() : p.startsWith("~/") ? path.join(os.homedir(), p.slice(2)) : p);

/** Resource paths of the practice folder and every folder above it. */
export function inheritedPaths(scope: PracticeScope): string[] {
	const state = orchestrationStore.read();
	const lineage = folderLineage(stores.sourceOrganizationStore.read(), scope.folderId);
	const out: string[] = [];
	for (const id of lineage) for (const p of state.folders[id]?.paths ?? []) { const e = path.resolve(expand(p)); if (!out.includes(e)) out.push(e); }
	return out;
}

// ─── sources ─────────────────────────────────────────────────────────────────

const SKIP_DIR = /^(\.|_|node_modules$|__MACOSX$)/;
const MAX_FILES = 3000;

function walk(root: string, out: { path: string; size: number; mtime: string }[], depth = 0) {
	if (depth > 8 || out.length >= MAX_FILES) return;
	let entries: fs.Dirent[];
	try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return; }
	for (const e of entries) {
		if (out.length >= MAX_FILES) return;
		const full = path.join(root, e.name);
		if (e.isDirectory()) { if (!SKIP_DIR.test(e.name)) walk(full, out, depth + 1); continue; }
		if (!e.isFile() || e.name.startsWith(".")) continue;
		if (!READABLE_EXTENSIONS.includes(path.extname(e.name).toLowerCase())) continue;
		try { const st = fs.statSync(full); out.push({ path: full, size: st.size, mtime: st.mtime.toISOString() }); } catch { /* vanished */ }
	}
}

const mb = (n: number) => (n > 1_000_000 ? `${(n / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1000))} KB`);

export function scanSourcesFromChat(chatId: string, input: { kind?: string; only_new?: boolean }): string {
	const scope = requireScope(chatId);
	const roots = inheritedPaths(scope);
	if (!roots.length) return `The course "${scope.courseName}" has no resource folders. Ask the learner where the course files are, and have the course orchestrator save them as folder resources (or save them yourself on this folder with update_folder_settings).`;
	const found: { path: string; size: number; mtime: string }[] = [];
	for (const r of roots) {
		try { if (fs.statSync(r).isFile()) { const st = fs.statSync(r); found.push({ path: r, size: st.size, mtime: st.mtime.toISOString() }); } else walk(r, found); } catch { /* missing root */ }
	}
	const { list, added } = practiceStore.update(scope.folderId, (state) => {
		const byPath = new Map(state.sources.map((s) => [s.path, s]));
		let added = 0;
		const next: SourceFile[] = [];
		for (const f of found) {
			const prev = byPath.get(f.path);
			if (prev) { next.push({ ...prev, size: f.size, mtime: f.mtime, ...(prev.mtime !== f.mtime && prev.status === "read" ? { status: "new" as const } : {}) }); continue; }
			next.push({ path: f.path, kind: guessSourceKind(f.path), kindBy: "guess", status: "new", size: f.size, mtime: f.mtime });
			added++;
		}
		state.sources = next;
		return { list: next, added };
	});
	const missing = roots.filter((r) => !fs.existsSync(r));
	let shown = list;
	if (input.kind) shown = shown.filter((s) => s.kind === input.kind);
	if (input.only_new) shown = shown.filter((s) => s.status === "new");
	const groups = new Map<string, SourceFile[]>();
	for (const s of shown) (groups.get(s.kind) ?? groups.set(s.kind, []).get(s.kind)!).push(s);
	const order = [...SOURCE_KINDS];
	const text = [...groups].sort((a, b) => order.indexOf(a[0] as SourceKind) - order.indexOf(b[0] as SourceKind)).map(([kind, files]) => `## ${kind} (${files.length})\n${files.slice(0, 150).map((s) => `- ${s.path}  [${s.status}${s.kindBy === "learner" ? ", kind set by learner" : s.kindBy === "orchestrator" ? ", checked" : ", guessed"}${s.questions ? `, ${s.questions} questions banked` : ""}; ${mb(s.size)}]${s.note ? ` — ${s.note}` : ""}`).join("\n")}${files.length > 150 ? `\n… +${files.length - 150} more (filter by kind)` : ""}`).join("\n\n");
	return `Scanned ${roots.length} resource location(s): ${roots.join("; ")}${missing.length ? ` (missing: ${missing.join("; ")})` : ""}. ${list.length} readable files (folders starting with "." or "_" skipped), ${added} new since last scan.\n\n${text || "Nothing matches."}\n\nFix wrong kinds with classify_sources after opening a file. Read homework, past papers and mocks first.`;
}

export function classifySourcesFromChat(chatId: string, input: { files: { path: string; kind?: string; status?: string; note?: string }[] }, by: "orchestrator" | "learner" = "orchestrator"): string {
	const scope = requireScope(chatId);
	const notes: string[] = [];
	practiceStore.update(scope.folderId, (state) => {
		for (const f of input.files) {
			const s = state.sources.find((x) => x.path === f.path || x.path === path.resolve(expand(f.path)));
			if (!s) { notes.push(`not in the catalog (scan first): ${f.path}`); continue; }
			if (f.kind) {
				if (!(SOURCE_KINDS as readonly string[]).includes(f.kind)) { notes.push(`bad kind ${f.kind}`); continue; }
				if (s.kindBy === "learner" && by !== "learner" && s.kind !== f.kind) notes.push(`${path.basename(s.path)}: kept the learner's kind "${s.kind}"`);
				else { s.kind = f.kind as SourceKind; s.kindBy = by; }
			}
			if (f.status === "new" || f.status === "read" || f.status === "skipped") s.status = f.status;
			if (f.note !== undefined) s.note = clip(f.note, 300);
		}
	});
	return `Saved ${input.files.length - notes.length} file(s).${notes.length ? `\n- ${notes.join("\n- ")}` : ""}`;
}

// ─── the bank ────────────────────────────────────────────────────────────────

interface QuestionInput { origin: string; text: string; topic_ids?: string[]; marks?: number; solution?: string; difficulty?: number; style?: string; source_path?: string; source_page?: number; source_label?: string; learner_note?: string; modelled_on?: string[] }

export function addQuestionsFromChat(chatId: string, input: { questions: QuestionInput[]; mark_source_read?: boolean }): string {
	const scope = requireScope(chatId);
	const warnings: string[] = [];
	const added = practiceStore.update(scope.folderId, (state) => {
		const topics = new Set(state.topics.map((t) => t.id));
		const ids: string[] = [];
		for (const q of input.questions) {
			if (!q.text?.trim()) { warnings.push("A question without text was skipped."); continue; }
			const origin = (QUESTION_ORIGINS as readonly string[]).includes(q.origin) ? q.origin as QuestionOrigin : "generated";
			const topicIds = (q.topic_ids ?? []).map(slug);
			const unknown = topicIds.filter((t) => !topics.has(t));
			if (unknown.length) warnings.push(`unknown topic ids kept anyway: ${unknown.join(", ")}`);
			const sourcePath = q.source_path ? path.resolve(expand(q.source_path)) : undefined;
			const dupe = state.bank.find((b) => b.text.trim() === q.text.trim() || (sourcePath && b.source?.path === sourcePath && q.source_label && b.source.label === q.source_label));
			if (dupe) { warnings.push(`already in the bank as ${dupe.id}: ${clip(q.text.replace(/\s+/g, " "), 60)}`); continue; }
			const item: BankQuestion = {
				id: shortId("q"), origin, topicIds, text: q.text.trim(),
				...(q.marks !== undefined ? { marks: q.marks } : {}),
				...(q.solution?.trim() ? { solution: q.solution.trim() } : {}),
				...(q.difficulty !== undefined ? { difficulty: Math.max(1, Math.min(5, Math.round(q.difficulty))) } : {}),
				...(q.style?.trim() ? { style: q.style.trim() } : {}),
				...(sourcePath || q.source_page || q.source_label ? { source: { ...(sourcePath ? { path: sourcePath } : {}), ...(q.source_page ? { page: q.source_page } : {}), ...(q.source_label ? { label: q.source_label } : {}) } } : {}),
				...(q.learner_note?.trim() ? { learnerNote: q.learner_note.trim() } : {}),
				...(q.modelled_on?.length ? { modelledOn: q.modelled_on } : {}),
				addedAt: now(),
			};
			state.bank.push(item);
			ids.push(item.id);
			if (sourcePath) {
				const src = state.sources.find((s) => s.path === sourcePath);
				if (src) { src.questions = (src.questions ?? 0) + 1; if (input.mark_source_read !== false) src.status = "read"; }
			}
		}
		return ids;
	});
	return `Added ${added.length} question(s) to the bank: ${added.join(", ") || "none"}.${warnings.length ? `\n- ${warnings.join("\n- ")}` : ""}`;
}

export function searchBankFromChat(chatId: string, input: { topic_ids?: string[]; origin?: string[]; query?: string; limit?: number; full?: boolean }): string {
	const scope = requireScope(chatId);
	const state = practiceStore.read(scope.folderId);
	const topics = new Set((input.topic_ids ?? []).map(slug));
	const terms = (input.query ?? "").toLowerCase().split(/\s+/).filter((t) => t.length > 1);
	let hits = state.bank.filter((q) => (!topics.size || q.topicIds.some((t) => topics.has(t)))
		&& (!input.origin?.length || input.origin.includes(q.origin))
		&& (!terms.length || terms.every((t) => `${q.text} ${q.style ?? ""} ${q.source?.label ?? ""}`.toLowerCase().includes(t))));
	const used = new Map<string, number>();
	for (const p of state.papers) for (const q of p.questions) if (q.bankId) used.set(q.bankId, (used.get(q.bankId) ?? 0) + 1);
	hits = hits.slice(0, Math.max(1, Math.min(80, input.limit ?? 30)));
	if (!hits.length) return `No bank questions match (bank size ${state.bank.length}).`;
	return hits.map((q) => `### ${q.id} · ${q.origin}${q.source?.label ? ` · ${q.source.label}` : ""}${q.source?.path ? ` · ${path.basename(q.source.path)}${q.source.page ? ` p.${q.source.page}` : ""}` : ""}${q.marks ? ` · ${q.marks} marks` : ""}${q.difficulty ? ` · difficulty ${q.difficulty}` : ""}${used.get(q.id) ? ` · used in ${used.get(q.id)} paper(s)` : ""}\nTopics: ${q.topicIds.join(", ") || "—"}${q.style ? `\nStyle: ${q.style}` : ""}${q.learnerNote ? `\nLearner: ${q.learnerNote}` : ""}\n${input.full ? q.text : clip(q.text, 500)}${input.full && q.solution ? `\n\nSolution:\n${q.solution}` : q.solution ? "\n(has solution)" : ""}`).join("\n\n");
}

// ─── papers ──────────────────────────────────────────────────────────────────

export interface PracticeFilesDetails { practiceFiles: { folder: string; paper: string; title: string; files: { name: string; label: string }[]; mode: "print" | "ipad"; } }

interface PaperQuestionInput { bank_id?: string; text?: string; marks: number; topic_ids?: string[]; solution?: string; space_lines?: number; multiple_choice?: boolean }

export async function makePaperFromChat(chatId: string, input: { title: string; mode?: "print" | "ipad"; duration_minutes: number; instructions?: string; questions: PaperQuestionInput[]; plan_item_id?: string }): Promise<{ text: string; details: PracticeFilesDetails }> {
	const scope = requireScope(chatId);
	const state = practiceStore.read(scope.folderId);
	const questions: PaperQuestion[] = input.questions.map((q, i) => {
		const bank = q.bank_id ? state.bank.find((b) => b.id === q.bank_id) : undefined;
		if (q.bank_id && !bank) throw new Error(`Question ${i + 1}: no bank question ${q.bank_id}.`);
		const text = q.text?.trim() || bank?.text;
		const solution = q.solution?.trim() || bank?.solution;
		if (!text) throw new Error(`Question ${i + 1} needs text (or a bank_id).`);
		if (!solution) throw new Error(`Question ${i + 1} needs a worked solution for the answer key; solve it yourself first.`);
		return { n: i + 1, ...(bank ? { bankId: bank.id } : {}), text, marks: Math.max(1, Math.round(q.marks || bank?.marks || 5)), topicIds: (q.topic_ids ?? bank?.topicIds ?? []).map(slug), solution, ...(q.space_lines ? { space: q.space_lines } : {}), ...(q.multiple_choice !== undefined ? { mc: q.multiple_choice } : {}) };
	});
	if (!questions.length) throw new Error("A paper needs at least one question.");
	const paper: Paper = { id: shortId("paper"), title: input.title.trim() || "Practice paper", mode: input.mode ?? "print", createdAt: now(), durationMinutes: Math.max(5, Math.round(input.duration_minutes)), ...(input.instructions?.trim() ? { instructions: input.instructions.trim() } : {}), questions };
	const dir = paperDir(scope.folderId, paper.id);
	fs.mkdirSync(dir, { recursive: true });
	// Typeset with real LaTeX; the HTML renderer is only a fallback for a Mac without TeX.
	const latex = !!findPdflatex();
	if (latex) {
		fs.writeFileSync(path.join(dir, "paper.pdf"), await compileTex(paperTex(paper, scope.courseName)));
		fs.writeFileSync(path.join(dir, "answer-key.pdf"), await compileTex(keyTex(paper, scope.courseName)));
	} else {
		fs.writeFileSync(path.join(dir, "paper.pdf"), await htmlToPdf(paperHtml(paper, scope.courseName)));
		fs.writeFileSync(path.join(dir, "answer-key.pdf"), await htmlToPdf(keyHtml(paper, scope.courseName)));
	}
	paper.files = { paper: "paper.pdf", key: "answer-key.pdf" };
	if (paper.mode === "ipad") {
		const sheets = latex ? await ipadImages(dir, paper, scope.courseName) : false;
		if (sheets && sheets.length) paper.sheets = sheets;
		openPaperOnIpad(scope.folderId, paper, scope.courseName, sheets !== false);
	}
	practiceStore.update(scope.folderId, (s) => {
		s.papers.push(paper);
		if (input.plan_item_id) { const item = s.plan.flatMap((d) => d.items).find((i) => i.id === input.plan_item_id); if (item) item.paperId = paper.id; }
	});
	const total = questions.reduce((s, q) => s + q.marks, 0);
	return {
		text: `Made "${paper.title}" (paper id ${paper.id}): ${questions.length} questions, ${total} marks, ${paper.durationMinutes} minutes, ${questions.filter((q) => q.bankId).length} from the bank. ${paper.mode === "ipad" ? "iPad mode: the iPad Scratchpad now shows \"Exam paper ready\" with an Open paper button (within ~10 s); each question gets its own pages and a clock that starts on the first pen stroke. When they tap Hand in paper, mark it with view_scan and record_paper_attempt using paper_id. The printable PDF is also there as a backup." : "The learner sees Open paper / Open answer key buttons under this message (the PDFs open in their PDF app, ready to print)."} Files: ${path.join(dir, "paper.pdf")} and ${path.join(dir, "answer-key.pdf")}. Tell them not to open the answer key until they finish.${latex ? "" : " (No LaTeX on this Mac, so the PDFs used the simpler HTML typesetting: suggest installing MacTeX or TinyTeX for exam-quality papers.)"}`,
		details: { practiceFiles: { folder: scope.folderId, paper: paper.id, title: paper.title, mode: paper.mode, files: [{ name: "paper.pdf", label: "Open paper" }, { name: "answer-key.pdf", label: "Answer key" }] } },
	};
}

/** iPad mode: the cover and each question typeset with LaTeX, as PNGs in
 *  <paper>/ipad-pages/ (cover.png, q<n>.png), plus the MC pages
 *  (mc<k>.png, LOCAL PATCH mc-pages), whose layouts it returns. False if
 *  that failed (the pad then falls back to its own KaTeX rendering, one
 *  question per page). */
async function ipadImages(dir: string, paper: Paper, course: string): Promise<McSheet[] | false> {
	const out = path.join(dir, "ipad-pages");
	const tmp = path.join(os.tmpdir(), `lh-ipad-${paper.id}.pdf`);
	try {
		fs.writeFileSync(tmp, await compileTex(ipadTex(paper, course)));
		const pages = await getHeadless().renderPdfPages(tmp, Array.from({ length: paper.questions.length + 1 }, (_, i) => i + 1), { dpi: 230 });
		if (pages.length !== paper.questions.length + 1) return false;
		fs.mkdirSync(out, { recursive: true });
		pages.forEach((p, i) => fs.writeFileSync(path.join(out, i === 0 ? "cover.png" : `q${paper.questions[i - 1]!.n}.png`), p.png));
		return await mcSheetImages(out, paper, pages.slice(1).map((p) => p.png));
	} catch (error) {
		console.error("[practice] iPad page images failed:", error);
		return false;
	} finally { fs.rmSync(tmp, { force: true }); }
}

/** LOCAL PATCH (mc-pages): MC questions packed onto pages (mc<k>.png).
 *  Without them (a failure) every question keeps its own page. */
async function mcSheetImages(out: string, paper: Paper, questionPngs: Buffer[]): Promise<McSheet[]> {
	try {
		const images = new Map(paper.questions.map((q, i) => [q.n, { png: questionPngs[i]!, ...pngDimensions(questionPngs[i]!) }]));
		const plans = planSheets(paper.questions.map((q) => ({ n: q.n, mc: isMultipleChoice(q), ...images.get(q.n)! })));
		for (const plan of plans) fs.writeFileSync(path.join(out, `${plan.id}.png`), await composeSheet(plan, images));
		return plans.map(({ id, slots }) => ({ id, slots }));
	} catch (error) {
		console.error("[practice] iPad MC pages failed:", error);
		return [];
	}
}

// ─── scans ───────────────────────────────────────────────────────────────────

const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".heic", ".heif", ".tif", ".tiff"]);

/** One scan file → page images (PNG/JPEG buffers). HEIC/TIFF go through
 * macOS `sips`. */
async function scanPages(file: string, pages: number[] | undefined, dpi: number): Promise<{ page: number; bytes: Buffer; mime: string }[]> {
	const abs = path.resolve(expand(file));
	if (!fs.existsSync(abs)) throw new Error(`No such file: ${file}`);
	const ext = path.extname(abs).toLowerCase();
	if (ext === ".pdf") {
		const want = pages?.length ? pages : Array.from({ length: 40 }, (_, i) => i + 1);
		const rendered = await getHeadless().renderPdfPages(abs, want, { dpi, fitLongSide: Math.round(11.7 * dpi) });
		return rendered.map((r) => ({ page: r.page, bytes: r.png, mime: "image/png" }));
	}
	if (!IMAGE_EXT.has(ext)) throw new Error(`Not a scan (PDF or image): ${file}`);
	let bytes = fs.readFileSync(abs);
	let mime = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : ext === ".gif" ? "image/gif" : "image/jpeg";
	if ([".heic", ".heif", ".tif", ".tiff"].includes(ext)) {
		if (process.platform !== "darwin") throw new Error("HEIC/TIFF photos can only be converted on a Mac; export them as JPEG.");
		const out = path.join(os.tmpdir(), `lh-scan-${Date.now()}.jpg`);
		execFileSync("/usr/bin/sips", ["-s", "format", "jpeg", "-Z", "2400", abs, "--out", out], { stdio: "ignore", timeout: 20_000 });
		bytes = fs.readFileSync(out); fs.rmSync(out, { force: true }); mime = "image/jpeg";
	}
	return [{ page: 1, bytes, mime }];
}

/** The page with a labelled percent grid on top (for placing marks). */
async function withGrid(bytes: Buffer, mime: string, extra?: (W: number, H: number) => string): Promise<Buffer> {
	const { width, height } = checkImageDimensions(bytes, mime);
	const W = 1100, H = Math.round((height / width) * W);
	const lines: string[] = [];
	for (let i = 1; i < 10; i++) {
		const x = (W * i) / 10, y = (H * i) / 10;
		lines.push(`<line x1="${x}" y1="0" x2="${x}" y2="${H}" stroke="#0077ff" stroke-opacity="0.35" stroke-width="1"/>`, `<line x1="0" y1="${y}" x2="${W}" y2="${y}" stroke="#0077ff" stroke-opacity="0.35" stroke-width="1"/>`);
		lines.push(`<text x="${x + 2}" y="12" font-size="11" fill="#0055cc">${i * 10}</text>`, `<text x="2" y="${y - 2}" font-size="11" fill="#0055cc">${i * 10}</text>`);
	}
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}"><image width="${W}" height="${H}" href="data:${mime};base64,${bytes.toString("base64")}"/>${lines.join("")}${extra?.(W, H) ?? ""}</svg>`;
	const { Resvg } = await import("@resvg/resvg-js");
	return Buffer.from(new Resvg(svg, { fitTo: { mode: "width", value: W }, font: { loadSystemFonts: true } }).render().asPng());
}

/** A page of working with the red marks burnt in, as a PNG for LaTeX.
 *  `keep` (0–1) crops the blank bottom of the page away. */
async function burnMarks(bytes: Buffer, mime: string, annotations: Annotation[], keep = 1): Promise<Buffer> {
	const { width, height } = checkImageDimensions(bytes, mime);
	const vw = 1000, vh = (height / width) * vw, ch = Math.max(1, vh * Math.min(1, Math.max(0.2, keep)));
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 ${vw} ${ch.toFixed(1)}" width="${vw}" height="${Math.round(ch)}"><rect width="${vw}" height="${ch.toFixed(1)}" fill="#ffffff"/><image width="${vw}" height="${vh.toFixed(1)}" href="data:${mime};base64,${bytes.toString("base64")}"/>${annotationSvg(annotations, vw, vh)}</svg>`;
	const { Resvg } = await import("@resvg/resvg-js");
	return Buffer.from(new Resvg(svg, { fitTo: { mode: "width", value: 1600 }, font: { loadSystemFonts: true } }).render().asPng());
}

/** How much of an iPad page (from the top, 0–1) holds ink or marks. */
export function usedHeight(entry: ReturnType<typeof ipadPages>[number], annotations: Annotation[]): number {
	const { page } = entry;
	// An MC page is printed top to bottom: keep all of it.
	if (page.sheet) return 1;
	let bottom = 0;
	for (const s of entry.strokes) bottom = Math.max(bottom, (s.y1 * page.scale) / page.height);
	for (const a of annotations) bottom = Math.max(bottom, a.y / 100 + (a.kind === "note" ? 0.12 : 0.04));
	return Math.min(1, bottom + 0.05);
}

/** The marked paper: LaTeX (question on top, the marked working under it)
 *  when it is installed, else the HTML version. */
export async function markedPdf(paper: Paper, course: string, attempt: Attempt, pages: { bytes: Buffer; mime: string; n?: number; keep?: number; sheet?: string }[], annotations: Annotation[]): Promise<Buffer> {
	// LOCAL PATCH (mc-pages): questions handed in together on an MC page.
	const groups = [...new Set(pages.flatMap((p) => (p.sheet ? [p.sheet] : [])))].flatMap((id) => {
		const sheet = paper.sheets?.find((x) => x.id === id);
		return sheet ? [sheet.slots.map((sl) => sl.n)] : [];
	});
	if (findPdflatex()) try {
		const files: Record<string, Buffer> = {};
		const work = new Map<number, string[]>();
		const scans: string[] = [];
		for (let i = 0; i < pages.length; i++) {
			const p = pages[i]!, name = `work-${i + 1}.png`;
			files[name] = await burnMarks(p.bytes, p.mime, annotations.filter((a) => a.page === i + 1), p.keep);
			if (p.n === undefined) scans.push(name);
			else work.set(p.n, [...(work.get(p.n) ?? []), name]);
		}
		return await compileTex(markedTex(paper, course, attempt, [...work].map(([n, images]) => ({ n, images })), scans, groups), files);
	} catch (e) {
		console.warn("[practice] LaTeX marked paper failed, using HTML:", e instanceof Error ? e.message.slice(0, 300) : e);
	}
	const scanPages: ScanPage[] = pages.map((p) => { const d = checkImageDimensions(p.bytes, p.mime); return { dataUrl: `data:${p.mime};base64,${p.bytes.toString("base64")}`, width: d.width, height: d.height, ...(p.n !== undefined ? { n: p.n } : {}), ...(p.keep !== undefined ? { keep: p.keep } : {}) }; });
	return htmlToPdf(markedHtml(paper, course, attempt, scanPages, annotations, groups));
}

/** "Q3 page 1", or "MC page Q1–5" for an MC page (LOCAL PATCH mc-pages). */
function pageLabel(paper: Paper, e: ReturnType<typeof ipadPages>[number]): string {
	// Pages added after an MC page belong to the same questions.
	const sheet = paper.sheets?.find((x) => (e.page.sheet ? x.id === e.page.sheet : x.slots[0]?.n === e.n));
	if (!sheet) return `Q${e.n} page ${e.index}`;
	const ns = sheet.slots.map((sl) => sl.n);
	const name = `MC page Q${ns[0]}${ns.length > 1 ? `–${ns.at(-1)}` : ""}`;
	return e.page.sheet ? name : `${name}, extra page ${e.index - 1}`;
}

export async function viewScanFromChat(chatId: string, input: { path?: string; paper_id?: string; pages?: number[] }): Promise<{ text: string; images: { data: string; mimeType: string }[] }> {
	const scope = requireScope(chatId);
	if (input.paper_id) {
		const paper = practiceStore.read(scope.folderId).papers.find((p) => p.id === input.paper_id);
		if (!paper) throw new Error(`No paper ${input.paper_id}.`);
		const handIn = readIpadHandIn(scope.folderId, paper.id);
		if (!handIn) throw new Error(`"${paper.title}" has no iPad hand-in yet. The learner taps Hand in paper on the iPad when done.`);
		const all = ipadPages(handIn);
		const want = (input.pages?.length ? input.pages : all.map((_, i) => i + 1)).filter((i) => i >= 1 && i <= all.length).slice(0, 6);
		const images = await Promise.all(want.map(async (i) => {
			const entry = all[i - 1]!;
			const png = fs.readFileSync(entry.file);
			return { data: (await withGrid(png, "image/png", (W, H) => timeOverlay(entry, handIn.timeline.startedAt, W, H))).toString("base64"), mimeType: "image/png" };
		}));
		const index = all.map((e, i) => `${i + 1} = ${pageLabel(paper, e)}`).join(", ");
		const mcPages = all.flatMap((e, i) => {
			const sheet = e.page.sheet ? paper.sheets?.find((x) => x.id === e.page.sheet) : undefined;
			return sheet ? [`page ${i + 1}: ${sheet.slots.map((sl) => `Q${sl.n} ${Math.round((sl.top / SHEET_H) * 100)}–${Math.round((sl.bottom / SHEET_H) * 100)}%`).join(", ")}`] : [];
		});
		return {
			text: `iPad hand-in for "${paper.title}" (${new Date(handIn.timeline.submittedAt).toLocaleString()}). Pages (${all.length}): ${index}. Shown: ${want.join(", ")}${all.length > want.length ? `; ask for others with pages=[…] (at most 6 per call)` : ""}.\n${mcPages.length ? `MC pages: several multiple-choice questions are printed on one page and the learner wrote on it, circling their answer to each like on a real paper; read each question's answer from its band (percent down the page): ${mcPages.join("; ")}. Record a result for every question on the page; put annotations on that page.\n` : ""}On each page: blue grid = percent of width/height (use as x/y for annotations, page = the number above); orange stamps in the right margin = paper clock when the learner (re)started writing there, "(+m:ss)" = how long they had stopped before; red dashed boxes = ink they wrote and later erased.\n\nProcess timeline:\n${processSummary(paper, handIn.timeline)}`,
			images,
		};
	}
	if (!input.path) throw new Error("Give the scan's path, or paper_id for an iPad hand-in.");
	const pages = (await scanPages(input.path, input.pages, 110)).slice(0, 6);
	const images = await Promise.all(pages.map(async (p) => ({ data: (await withGrid(p.bytes, p.mime)).toString("base64"), mimeType: "image/png" })));
	return { text: `${path.basename(input.path)}: ${pages.length} page(s) shown (${pages.map((p) => p.page).join(", ")}), at most 6 per call; ask for more with pages=[…]. The blue grid labels are percent of the page width (top) and height (left): use them as x/y for annotations.`, images };
}

interface AttemptInput {
	paper_id: string; mode?: "print" | "ipad"; scan?: string[]; summary: string;
	results: { n: number; marks: number; max?: number; seconds?: number; minutes?: number; mistakes?: { type: string; note: string }[]; feedback: string }[];
	annotations?: { file?: number; page: number; x: number; y: number; kind: Annotation["kind"]; text?: string; size?: number }[];
	topic_updates_done?: boolean;
}

export async function recordAttemptFromChat(chatId: string, input: AttemptInput): Promise<{ text: string; details?: PracticeFilesDetails }> {
	const scope = requireScope(chatId);
	const state = practiceStore.read(scope.folderId);
	const paper = state.papers.find((p) => p.id === input.paper_id);
	if (!paper) throw new Error(`No paper ${input.paper_id}. Papers: ${state.papers.map((p) => `${p.id} (${p.title})`).join("; ") || "none"}`);
	const results: AttemptResult[] = input.results.map((r) => {
		const q = paper.questions.find((x) => x.n === r.n);
		const seconds = r.seconds ?? (r.minutes !== undefined ? Math.round(r.minutes * 60) : undefined);
		return {
			n: r.n, marks: r.marks, max: r.max ?? q?.marks ?? r.marks,
			...(seconds !== undefined ? { seconds } : {}),
			mistakes: (r.mistakes ?? []).map((m) => ({ type: ((MISTAKE_TYPES as readonly string[]).includes(m.type) ? m.type : "concept") as MistakeType, note: clip(m.note, 400) })),
			feedback: clip(r.feedback, 1500),
		};
	});
	const handIn = (input.mode ?? paper.mode) === "ipad" && !input.scan?.length ? readIpadHandIn(scope.folderId, paper.id) : null;
	if ((input.mode ?? paper.mode) === "ipad" && !input.scan?.length && !handIn) throw new Error(`"${paper.title}" has no iPad hand-in yet.`);
	if (handIn) for (const r of results) {
		const q = handIn.timeline.questions.find((x) => x.n === r.n);
		if (r.seconds === undefined && q?.firstStrokeAt) r.seconds = q.seconds;
	}
	const attempt: Attempt = { id: shortId("att"), paperId: paper.id, mode: input.mode ?? paper.mode, submittedAt: now(), ...(input.scan?.length ? { scan: input.scan.map((s) => path.resolve(expand(s))) } : {}), results, summary: clip(input.summary, 3000), ...(handIn ? { scan: [handIn.dir], process: clip(processSummary(paper, handIn.timeline), 6000) } : {}) };
	let details: PracticeFilesDetails | undefined;
	if (handIn) {
		const entries = ipadPages(handIn);
		const annotations: Annotation[] = (input.annotations ?? []).filter((a) => a.page >= 1 && a.page <= entries.length).map(({ file: _f, ...a }) => a);
		attempt.annotations = annotations;
		const pages = entries.map((e, i) => ({ bytes: fs.readFileSync(e.file), mime: "image/png", n: e.n, keep: usedHeight(e, annotations.filter((a) => a.page === i + 1)), ...(e.page.sheet ? { sheet: e.page.sheet } : {}) }));
		const dir = paperDir(scope.folderId, paper.id);
		const name = `marked-${attempt.id}.pdf`;
		fs.writeFileSync(path.join(dir, name), await markedPdf(paper, scope.courseName, attempt, pages, annotations));
		attempt.markedFile = name;
		details = { practiceFiles: { folder: scope.folderId, paper: paper.id, title: `${paper.title} — marked`, mode: "ipad", files: [{ name, label: "Open marked paper" }, { name: "answer-key.pdf", label: "Answer key" }] } };
	}
	if (input.scan?.length) {
		const pages: { bytes: Buffer; mime: string }[] = [];
		const annotations: Annotation[] = [];
		for (let f = 0; f < input.scan.length; f++) {
			const rendered = await scanPages(input.scan[f]!, undefined, 130);
			const offset = pages.length;
			for (const p of rendered) pages.push({ bytes: p.bytes, mime: p.mime });
			for (const { file, ...a } of input.annotations ?? []) if ((file ?? 1) === f + 1) annotations.push({ ...a, page: offset + a.page });
		}
		attempt.annotations = annotations;
		const dir = paperDir(scope.folderId, paper.id);
		fs.mkdirSync(dir, { recursive: true });
		const name = `marked-${attempt.id}.pdf`;
		fs.writeFileSync(path.join(dir, name), await markedPdf(paper, scope.courseName, attempt, pages, annotations));
		attempt.markedFile = name;
		details = { practiceFiles: { folder: scope.folderId, paper: paper.id, title: `${paper.title} — marked`, mode: "print", files: [{ name, label: "Open marked paper" }, { name: "answer-key.pdf", label: "Answer key" }] } };
	}
	practiceStore.update(scope.folderId, (s) => {
		s.attempts.push(attempt);
		for (const d of s.plan) for (const i of d.items) if (i.paperId === paper.id && i.status !== "done") i.status = "done";
	});
	const got = results.reduce((s, r) => s + r.marks, 0), max = results.reduce((s, r) => s + r.max, 0);
	const slow = results.filter((r) => r.seconds !== undefined && r.marks === r.max && r.seconds > (paper.durationMinutes * 60 * r.max) / Math.max(1, paper.questions.reduce((s, q) => s + q.marks, 0)) * 1.4);
	return {
		text: `Recorded attempt ${attempt.id} on "${paper.title}": ${got}/${max}.${attempt.markedFile ? ` The marked paper is ready (Open marked paper button under this message; file ${path.join(paperDir(scope.folderId, paper.id), attempt.markedFile)}).` : ""}${slow.length ? ` Right but slow (over 1.4× the mark-rate time): ${slow.map((r) => `Q${r.n}`).join(", ")}.` : ""} Now update the weakness map from these results and plan follow-up drills (today is ${localDay()}).`,
		...(details ? { details } : {}),
	};
}
