/**
 * iPad mode of the Exam Practice Orchestrator: the hand-off to the iPad
 * Scratchpad plugin and the hand-in it writes back.
 *
 * - make_paper (mode "ipad") writes data/practice/ipad-paper.json: the paper's
 *   questions WITHOUT solutions. The plugin offers it on the pad.
 * - The pad hands in to data/practice/<folder>/papers/<paper>/ipad/:
 *   q<n>-p<k>.png per answer page and timeline.json (per-question clock,
 *   timestamped strokes with page positions, and open/leave/erase events).
 */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Paper, PracticeState } from "../core/practice.ts";
import { PRACTICE_DIR, paperDir } from "../store/practice.ts";

export const IPAD_PAPER_FILE = () => path.join(/* turbopackIgnore: true */ PRACTICE_DIR, "ipad-paper.json");

/** Offer this paper on the iPad (replaces whatever paper was offered before). */
export function openPaperOnIpad(folderId: string, paper: Paper, course: string, images = false): void {
	const file = IPAD_PAPER_FILE();
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const body = {
		version: 1, folderId, paperId: paper.id, title: paper.title, course, durationMinutes: paper.durationMinutes,
		instructions: paper.instructions ?? null, openedAt: new Date().toISOString(), images,
		questions: paper.questions.map((q) => ({ n: q.n, text: q.text, marks: q.marks })),
		// LOCAL PATCH (mc-pages): MC questions printed several to a page.
		...(images && paper.sheets?.length ? { sheets: paper.sheets } : {}),
	};
	const tmp = `${file}.${randomUUID()}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify(body, null, 2));
	fs.renameSync(tmp, file);
}

export function ipadOffer(): { folderId: string; paperId: string; submittedAt: string | null } | null {
	try {
		const raw = JSON.parse(fs.readFileSync(IPAD_PAPER_FILE(), "utf8")) as { folderId?: string; paperId?: string; submittedAt?: string };
		return raw.folderId && raw.paperId ? { folderId: raw.folderId, paperId: raw.paperId, submittedAt: raw.submittedAt ?? null } : null;
	} catch { return null; }
}

export interface IpadStroke { page: string; t0: number; t1: number; x0: number; x1: number; y0: number; y1: number; erased: boolean }
/** `sheet`: the MC page (LOCAL PATCH mc-pages) printed under this page's ink;
 *  such a page is handed in once, under the first question on it. */
export interface IpadPage { file: string; pageId: string; width: number; height: number; scale: number; sheet?: string }
export interface IpadQuestion { n: number; seconds: number; firstStrokeAt: number | null; lastStrokeAt: number | null; pages: IpadPage[]; strokes: IpadStroke[] }
export interface IpadTimeline { version: 1; key: string; startedAt: number | null; submittedAt: number; events: { t: number; type: string; n: number | null }[]; questions: IpadQuestion[] }

export function readIpadHandIn(folderId: string, paperId: string): { dir: string; timeline: IpadTimeline } | null {
	const dir = path.join(/* turbopackIgnore: true */ paperDir(folderId, paperId), "ipad");
	try {
		const timeline = JSON.parse(fs.readFileSync(path.join(dir, "timeline.json"), "utf8")) as IpadTimeline;
		return timeline?.version === 1 && Array.isArray(timeline.questions) ? { dir, timeline } : null;
	} catch { return null; }
}

/** Every answer page in hand-in order (questions ascending, then pages).
 *  `strokes`: every question's strokes on that page (an MC page holds
 *  several questions' writing). */
export function ipadPages(handIn: { dir: string; timeline: IpadTimeline }): { n: number; index: number; file: string; page: IpadPage; question: IpadQuestion; strokes: IpadStroke[] }[] {
	const all = handIn.timeline.questions.flatMap((q) => q.strokes);
	return handIn.timeline.questions.flatMap((q) => q.pages.map((page, i) => ({ n: q.n, index: i + 1, file: path.join(handIn.dir, path.basename(page.file)), page, question: q, strokes: all.filter((s) => s.page === page.pageId) })));
}

const clock = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

/** SVG overlay for an answer page (in a W×H frame): paper-clock time stamps in
 *  the right margin where the learner (re)started writing, and dashed boxes
 *  where ink was later erased. */
export function timeOverlay(entry: { page: IpadPage; question: IpadQuestion; strokes?: IpadStroke[] }, startedAt: number | null, W: number, H: number): string {
	const { page, question } = entry;
	const zero = startedAt ?? question.firstStrokeAt ?? 0;
	const fx = (x: number) => (x * page.scale / page.width) * W, fy = (y: number) => (y * page.scale / page.height) * H;
	const strokes = (entry.strokes ?? question.strokes).filter((s) => s.page === page.pageId).sort((a, b) => a.t0 - b.t0);
	const out: string[] = [];
	for (const s of strokes.filter((x) => x.erased).slice(0, 300))
		out.push(`<rect x="${fx(s.x0).toFixed(1)}" y="${fy(s.y0).toFixed(1)}" width="${(fx(s.x1) - fx(s.x0)).toFixed(1)}" height="${(fy(s.y1) - fy(s.y0)).toFixed(1)}" fill="none" stroke="#dc2626" stroke-opacity="0.55" stroke-dasharray="4 3" stroke-width="1"/>`);
	let prevT = -Infinity, prevLabelY = -Infinity;
	for (const s of strokes) {
		const gap = s.t0 - prevT;
		prevT = s.t1;
		if (gap < 20_000) continue;
		const y = Math.min(H - 4, Math.max(12, fy((s.y0 + s.y1) / 2) + 4));
		if (Math.abs(y - prevLabelY) < 14) continue;
		prevLabelY = y;
		const label = clock(s.t0 - zero) + (Number.isFinite(gap) && gap >= 60_000 ? ` (+${clock(gap)})` : "");
		const w = label.length * 6.6 + 6;
		out.push(`<rect x="${W - w - 2}" y="${y - 11}" width="${w}" height="14" rx="3" fill="#fff7ed" fill-opacity="0.9" stroke="#ea580c" stroke-width="0.8"/>`,
			`<text x="${W - w + 1}" y="${y}" font-size="11" font-family="Menlo, monospace" fill="#c2410c">${label}</text>`);
	}
	return out.join("");
}

/** The learner's process, question by question, for marking and feedback. */
export function processSummary(paper: Paper, timeline: IpadTimeline): string {
	const zero = timeline.startedAt ?? Math.min(...timeline.questions.map((q) => q.firstStrokeAt ?? Infinity));
	const totalMarks = paper.questions.reduce((s, q) => s + q.marks, 0) || 1;
	const opens = timeline.events.filter((e) => e.type === "open" && e.n !== null).map((e) => e.n!);
	const order: number[] = [];
	for (const n of opens) if (order.at(-1) !== n) order.push(n);
	const lines: string[] = [];
	const totalSeconds = timeline.questions.reduce((s, q) => s + q.seconds, 0);
	lines.push(`Paper clock = time since the learner tapped Start on the paper (or their first stroke). Total pen time ${clock(totalSeconds * 1000)} of ${paper.durationMinutes}:00 allowed. Question order: ${order.map((n) => `Q${n}`).join(" → ") || "n/a"}.`);
	const hidden = timeline.events.filter((e) => e.type === "hidden").length;
	if (hidden) lines.push(`The pad went to the background ${hidden} time(s) (clocks paused meanwhile).`);
	for (const pq of paper.questions) {
		const q = timeline.questions.find((x) => x.n === pq.n);
		const expected = (paper.durationMinutes * 60 * pq.marks) / totalMarks;
		if (!q || !q.firstStrokeAt) { lines.push(`- Q${pq.n} (${pq.marks} marks): not attempted.`); continue; }
		const strokes = [...q.strokes].sort((a, b) => a.t0 - b.t0);
		const ev = timeline.events.filter((e) => e.n === pq.n);
		const count = (t: string) => ev.filter((e) => e.type === t).length;
		const away: [number, number][] = [];
		let leftAt: number | null = null;
		for (const e of ev) {
			if (e.type === "leave" || e.type === "hidden") leftAt = e.t;
			else if ((e.type === "open" || e.type === "visible") && leftAt !== null) { away.push([leftAt, e.t]); leftAt = null; }
		}
		const pauses: string[] = [];
		for (let i = 1; i < strokes.length; i++) {
			const a = strokes[i - 1]!.t1, b = strokes[i]!.t0;
			if (b - a < 60_000 || away.some(([x, y]) => x >= a && y <= b)) continue;
			// An MC question's writing sits on the page handed in under the first question on it.
			const owner = timeline.questions.find((x) => x.pages.some((p) => p.pageId === strokes[i]!.page)) ?? q;
			const page = owner.pages.findIndex((p) => p.pageId === strokes[i]!.page) + 1;
			const pct = page ? Math.round((strokes[i]!.y0 * owner.pages[page - 1]!.scale / owner.pages[page - 1]!.height) * 100) : null;
			pauses.push(`${clock(b - a)} before writing at ${clock(b - zero)}${page ? ` (${owner === q ? "" : `Q${owner.n}'s `}page ${page}, ~${pct}% down)` : ""}`);
		}
		const erased = strokes.filter((s) => s.erased).length;
		const ratio = q.seconds / Math.max(1, expected);
		lines.push(`- Q${pq.n} (${pq.marks} marks): ${clock(q.seconds * 1000)} on the clock (mark-rate budget ${clock(expected * 1000)}${ratio > 1.4 ? ", SLOW" : ratio < 0.5 ? ", quick" : ""}); started at ${clock(q.firstStrokeAt - zero)}, last stroke ${q.lastStrokeAt ? clock(q.lastStrokeAt - zero) : "?"}; visited ${Math.max(1, count("open"))}×; ${strokes.length} strokes, ${erased} later erased (${count("erase")} eraser, ${count("scribble")} scribble-outs, ${count("undo")} undos)${pauses.length ? `; long pauses: ${pauses.slice(0, 5).join("; ")}` : ""}.`);
	}
	return lines.join("\n");
}

/** Papers whose iPad hand-in is newer than their last recorded attempt. */
export function pendingIpadHandIns(folderId: string, state: PracticeState): { paper: Paper; submittedAt: number }[] {
	return state.papers.flatMap((paper) => {
		if (paper.mode !== "ipad") return [];
		const handIn = readIpadHandIn(folderId, paper.id);
		if (!handIn) return [];
		const marked = state.attempts.some((a) => a.paperId === paper.id && Date.parse(a.submittedAt) >= handIn.timeline.submittedAt);
		return marked ? [] : [{ paper, submittedAt: handIn.timeline.submittedAt }];
	});
}
