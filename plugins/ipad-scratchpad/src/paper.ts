/** iPad exam-paper mode: the hand-off file LearnHarness's Exam Practice
 *  Orchestrator writes, and the pad's hand-in written back next to the paper. */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { detectImage } from "./image.ts";
import { MAX_IMAGE_SIDE, MAX_PAPER_PAGES, MAX_PAPER_STROKES, type ImageMimeType, type PadPaper } from "./shared.ts";

/** Written by LearnHarness at <data>/practice/ipad-paper.json. */
export const ACTIVE_PAPER_FILE = path.join("practice", "ipad-paper.json");
const ID = /^[A-Za-z0-9_-]{1,120}$/;

/** LearnHarness's data directory: the server's LH_DATA_DIR, else the nearest
 *  ancestor of this plugin's data folder that looks like it. */
export function findDataDir(pluginDataDirectory: string, env: NodeJS.ProcessEnv = process.env): string | null {
	const fromEnv = env.LH_DATA_DIR;
	if (fromEnv && fs.existsSync(path.join(fromEnv, "settings.json"))) return fromEnv;
	let dir = path.resolve(pluginDataDirectory);
	for (let i = 0; i < 6; i++) {
		const parent = path.dirname(dir);
		if (parent === dir) break;
		dir = parent;
		if (fs.existsSync(path.join(dir, "settings.json")) && fs.existsSync(path.join(dir, "chats"))) return dir;
	}
	return fromEnv ?? null;
}

export interface ActivePaper extends PadPaper { folderId: string; paperId: string }

/** Parse the hand-off file; null when absent or malformed. */
export function parseActivePaper(raw: unknown): ActivePaper | null {
	const r = raw as Record<string, unknown> | null;
	if (!r || r.version !== 1 || typeof r.folderId !== "string" || typeof r.paperId !== "string") return null;
	if (!ID.test(r.folderId) || !ID.test(r.paperId) || !Array.isArray(r.questions) || !r.questions.length) return null;
	const questions = r.questions.flatMap((q) => {
		const x = q as Record<string, unknown>;
		return Number.isInteger(x?.n) && typeof x.text === "string"
			? [{ n: x.n as number, text: x.text.slice(0, 20_000), marks: typeof x.marks === "number" ? x.marks : null }] : [];
	}).slice(0, 60);
	if (!questions.length) return null;
	const str = (v: unknown, max = 400) => (typeof v === "string" && v.trim() ? v.slice(0, max) : null);
	return {
		key: `${r.folderId}/${r.paperId}`, folderId: r.folderId, paperId: r.paperId,
		title: str(r.title) ?? "Exam paper", course: str(r.course), instructions: str(r.instructions, 4000),
		durationMinutes: typeof r.durationMinutes === "number" && r.durationMinutes > 0 ? r.durationMinutes : null,
		questions, submittedAt: str(r.submittedAt, 40), images: r.images === true,
	};
}

export function readActivePaper(dataDir: string | null): ActivePaper | null {
	if (!dataDir) return null;
	try { return parseActivePaper(JSON.parse(fs.readFileSync(path.join(dataDir, ACTIVE_PAPER_FILE), "utf8"))); }
	catch { return null; }
}

/** A LaTeX-rendered page of the open paper: "cover" or a question number. */
export function paperImagePath(dataDir: string | null, paper: ActivePaper | null, which: string): string | null {
	if (!dataDir || !paper?.images) return null;
	const name = which === "cover" ? "cover.png" : /^\d{1,3}$/.test(which) && paper.questions.some((q) => q.n === Number(which)) ? `q${Number(which)}.png` : null;
	return name ? path.join(dataDir, "practice", paper.folderId, "papers", paper.paperId, "ipad-pages", name) : null;
}

export const publicPaper = ({ folderId: _f, paperId: _p, ...paper }: ActivePaper): PadPaper => paper;

// ── Hand-in ──────────────────────────────────────────────────────────────────
export interface SubmittedPage { data: string; mimeType: ImageMimeType; width: number; height: number; scale: number; pageId: string }
export interface StrokeRecord { page: string; t0: number; t1: number; x0: number; x1: number; y0: number; y1: number; erased: boolean }
export interface QuestionHandIn { n: number; seconds: number; firstStrokeAt: number | null; lastStrokeAt: number | null; pages: SubmittedPage[]; strokes: StrokeRecord[] }
export interface PaperEvent { t: number; type: string; n: number | null }
export interface PaperHandIn { key: string; startedAt: number | null; submittedAt: number; questions: QuestionHandIn[]; events: PaperEvent[] }

const num = (v: unknown, fallback = 0) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
const time = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : null);

/** Validate a hand-in body against the paper it claims to answer. */
export function parseHandIn(body: unknown, paper: ActivePaper): PaperHandIn {
	const b = body as Record<string, unknown> | null;
	if (!b || b.key !== paper.key) throw new Error("That paper is no longer the one open on your Mac.");
	if (!Array.isArray(b.questions)) throw new Error("No answers in the hand-in.");
	const known = new Set(paper.questions.map((q) => q.n));
	let pageCount = 0, strokeCount = 0;
	const questions = b.questions.map((raw): QuestionHandIn => {
		const q = raw as Record<string, unknown>;
		if (!Number.isInteger(q?.n) || !known.has(q.n as number)) throw new Error("A hand-in answer names a question that is not on the paper.");
		const pages = (Array.isArray(q.pages) ? q.pages : []).map((rawPage, i): SubmittedPage => {
			const p = rawPage as Record<string, unknown>;
			const info = typeof p?.data === "string" ? detectImage(p.data) : null;
			if (!info || info.width > MAX_IMAGE_SIDE || info.height > MAX_IMAGE_SIDE) throw new Error(`Question ${q.n}, page ${i + 1} is not a valid page image.`);
			return { data: p.data as string, mimeType: info.mimeType, width: info.width, height: info.height, scale: num(p.scale, 1), pageId: typeof p.pageId === "string" ? p.pageId.slice(0, 64) : String(i) };
		});
		const strokes = (Array.isArray(q.strokes) ? q.strokes : []).map((rawStroke): StrokeRecord => {
			const s = rawStroke as Record<string, unknown>;
			return {
				page: typeof s?.page === "string" ? s.page.slice(0, 64) : "", t0: num(s?.t0), t1: num(s?.t1),
				x0: num(s?.x0), x1: num(s?.x1), y0: num(s?.y0), y1: num(s?.y1), erased: s?.erased === true,
			};
		});
		pageCount += pages.length; strokeCount += strokes.length;
		return { n: q.n as number, seconds: Math.max(0, Math.round(num(q.seconds))), firstStrokeAt: time(q.firstStrokeAt), lastStrokeAt: time(q.lastStrokeAt), pages, strokes };
	});
	if (pageCount > MAX_PAPER_PAGES) throw new Error(`At most ${MAX_PAPER_PAGES} pages per paper.`);
	if (strokeCount > MAX_PAPER_STROKES) throw new Error("Too many strokes in one hand-in.");
	if (!questions.some((q) => q.pages.length)) throw new Error("Write or photograph an answer first.");
	const events = (Array.isArray(b.events) ? b.events : []).slice(0, 5000).map((raw): PaperEvent => {
		const e = raw as Record<string, unknown>;
		return { t: num(e?.t), type: typeof e?.type === "string" ? e.type.slice(0, 20) : "?", n: Number.isInteger(e?.n) ? e.n as number : null };
	});
	return { key: paper.key, startedAt: time(b.startedAt), submittedAt: Date.now(), questions: questions.sort((a, b2) => a.n - b2.n), events };
}

/** Write the hand-in next to the paper (practice/<folder>/papers/<paper>/ipad/),
 *  keeping any earlier hand-in as ipad-<time>/, and mark the paper submitted. */
export function writeHandIn(dataDir: string, paper: ActivePaper, handIn: PaperHandIn): { dir: string; pages: number } {
	const paperDir = path.join(dataDir, "practice", paper.folderId, "papers", paper.paperId);
	if (!fs.existsSync(paperDir)) throw new Error("This paper's folder is missing on your Mac.");
	const target = path.join(paperDir, "ipad");
	const staging = path.join(paperDir, `.ipad-${randomUUID()}`);
	fs.mkdirSync(staging);
	let pages = 0;
	try {
		const timeline = {
			version: 1, key: handIn.key, startedAt: handIn.startedAt, submittedAt: handIn.submittedAt, events: handIn.events,
			questions: handIn.questions.map((q) => ({
				n: q.n, seconds: q.seconds, firstStrokeAt: q.firstStrokeAt, lastStrokeAt: q.lastStrokeAt,
				pages: q.pages.map((p, i) => {
					const ext = p.mimeType === "image/jpeg" ? "jpg" : "png";
					const file = `q${q.n}-p${i + 1}.${ext}`;
					fs.writeFileSync(path.join(staging, file), Buffer.from(p.data, "base64"));
					pages++;
					return { file, pageId: p.pageId, width: p.width, height: p.height, scale: p.scale };
				}),
				strokes: q.strokes,
			})),
		};
		fs.writeFileSync(path.join(staging, "timeline.json"), JSON.stringify(timeline));
		if (fs.existsSync(target)) fs.renameSync(target, path.join(paperDir, `ipad-${new Date().toISOString().replace(/[:.]/g, "-")}`));
		fs.renameSync(staging, target);
	} finally { fs.rmSync(staging, { recursive: true, force: true }); }
	// Mark the hand-off file submitted (it may have moved on to another paper meanwhile).
	const file = path.join(dataDir, ACTIVE_PAPER_FILE);
	try {
		const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
		if (raw.folderId === paper.folderId && raw.paperId === paper.paperId) {
			raw.submittedAt = new Date(handIn.submittedAt).toISOString();
			const tmp = `${file}.${randomUUID()}.tmp`;
			fs.writeFileSync(tmp, JSON.stringify(raw, null, 2));
			fs.renameSync(tmp, file);
		}
	} catch { /* the paper folder still has the hand-in */ }
	return { dir: target, pages };
}
