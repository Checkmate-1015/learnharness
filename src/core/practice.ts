/**
 * LOCAL PATCH (practice-orchestrator): the Practice Orchestrator's state —
 * an exam coach that lives in a practice subfolder of a course (e.g.
 * "MATH 2024 / Practice"). One file per practice folder:
 * data/practice/<folderId>.json. Pure and browser-safe.
 *
 * - exam: the exam date, daily time budget, the learner's own ratings.
 * - topics: the weakness map. One row per exam topic, a 0–100 mastery score
 *   with the evidence behind it and a short history.
 * - plan: day-by-day practice items (drills, papers, reviews).
 * - sources / bank: the course folder's files sorted by kind, and the
 *   question bank extracted from them.
 * - papers / attempts: generated papers (print or iPad) and how each
 *   attempt went, question by question.
 */

export const PRACTICE_VERSION = 1;

export const RATINGS = ["weak", "shaky", "ok", "solid"] as const;
export type Rating = (typeof RATINGS)[number];

export interface ExamProfile {
	/** e.g. "MATH 2024 Final". */
	name?: string;
	/** YYYY-MM-DD. */
	date?: string;
	/** Start time, HH:MM (local). */
	time?: string;
	/** Practice minutes per day the learner can give. */
	dailyMinutes?: number;
	/** Days off or other constraints, in the learner's words. */
	notes?: string;
	selfRatings?: { topic: string; rating: Rating }[];
	updatedAt?: string;
}

export interface TopicHistory { at: string; score: number; why: string }

export interface Topic {
	/** Short slug, stable once created (e.g. "polar-double-integrals"). */
	id: string;
	title: string;
	/** Course sessions that taught it. */
	sessions?: string[];
	/** Knowledge-graph proposition ids that make it up. */
	propositionIds?: string[];
	/** Topic ids it builds on or links to (drills can span them). */
	related?: string[];
	/** 0 = can't do it, 100 = exam-ready. */
	score: number;
	selfRating?: Rating;
	/** One or two lines: what the score rests on. */
	evidence: string;
	history: TopicHistory[];
	updatedAt: string;
}

export const PLAN_KINDS = ["drill", "paper", "review", "lesson"] as const;
export type PlanKind = (typeof PLAN_KINDS)[number];
export const PLAN_STATUSES = ["todo", "started", "done", "skipped"] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];

export interface PlanItem {
	id: string;
	kind: PlanKind;
	title: string;
	topicIds: string[];
	minutes: number;
	status: PlanStatus;
	/** The practice session it became. */
	sessionId?: string;
	paperId?: string;
	note?: string;
}

export interface PlanDay { date: string; items: PlanItem[]; note?: string }

export const SOURCE_KINDS = [
	"lecture-notes", "slides", "textbook", "homework", "homework-solutions", "submitted-homework",
	"past-paper", "past-paper-solutions", "mock", "tutorial", "worksheet", "other",
] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

export interface SourceFile {
	path: string;
	kind: SourceKind;
	/** Who decided the kind: a file-name guess, the orchestrator after
	 * reading it, or the learner (wins, never overwritten). */
	kindBy: "guess" | "orchestrator" | "learner";
	status: "new" | "read" | "skipped";
	questions?: number;
	size: number;
	mtime: string;
	note?: string;
}

export const QUESTION_ORIGINS = ["past-paper", "mock", "homework", "submitted-homework", "tutorial", "worksheet", "lecture-example", "textbook", "generated"] as const;
export type QuestionOrigin = (typeof QUESTION_ORIGINS)[number];

export interface BankQuestion {
	id: string;
	origin: QuestionOrigin;
	/** Where it came from (file path, page, the paper's own number). */
	source?: { path?: string; page?: number; label?: string };
	topicIds: string[];
	/** The question, Markdown + LaTeX, all parts included. */
	text: string;
	marks?: number;
	/** Model solution / marking scheme, Markdown + LaTeX. */
	solution?: string;
	/** 1 easy … 5 hardest exam question. */
	difficulty?: number;
	/** Phrasing/structure notes ("3 parts, proof then computation"). */
	style?: string;
	/** For generated questions: the bank question(s) it was modelled on. */
	modelledOn?: string[];
	/** The learner's own mistakes on it (from submitted homework). */
	learnerNote?: string;
	addedAt: string;
}

export interface PaperQuestion {
	n: number;
	bankId?: string;
	text: string;
	marks: number;
	topicIds: string[];
	solution: string;
	/** Working space in the printed paper, in lines (default by marks). */
	space?: number;
	/** LOCAL PATCH (mc-pages): a multiple-choice question, tagged by the
	 *  tutor. Untagged questions are detected (`isMultipleChoice`). */
	mc?: boolean;
}

/** Options written (A), (B), (C)… in order, inline or one per line, or
 *  A. / A) at the start of lines. */
const MC_PAREN = /\(A\)[\s\S]*?\(B\)[\s\S]*?\(C\)/;
const MC_LINES = /(?:^|\n)\s*\**A[.)]\**\s[\s\S]*?\n\s*\**B[.)]\**\s[\s\S]*?\n\s*\**C[.)]\**\s/;

/** LOCAL PATCH (mc-pages): the tutor's tag when given, else detected from
 *  the options in the text. */
export function isMultipleChoice(q: Pick<PaperQuestion, "text" | "mc">): boolean {
	return q.mc ?? (MC_PAREN.test(q.text) || MC_LINES.test(q.text));
}

export interface Paper {
	id: string;
	title: string;
	mode: "print" | "ipad";
	createdAt: string;
	durationMinutes: number;
	instructions?: string;
	questions: PaperQuestion[];
	/** File names inside data/practice/<folderId>/papers/<id>/. */
	files?: { paper?: string; key?: string };
	/** LOCAL PATCH (mc-pages): iPad mode's MC pages, each printed with
	 *  several MC questions (ipad-pages/<id>.png). */
	sheets?: McSheet[];
}

/** LOCAL PATCH (mc-pages): one iPad MC page. `slots` split the page height
 *  (pad page units, SHEET_W × SHEET_H) between its questions, top to bottom:
 *  writing inside a slot counts for that question. */
export interface McSheet { id: string; slots: { n: number; top: number; bottom: number }[] }
/** The iPad Scratchpad's page size in its own units (pad/ink.ts PAGE_W/H). */
export const SHEET_W = 1000, SHEET_H = 1414;

export const MISTAKE_TYPES = ["concept", "setup", "algebra", "careless", "incomplete", "time", "presentation"] as const;
export type MistakeType = (typeof MISTAKE_TYPES)[number];

export interface AttemptResult {
	n: number;
	marks: number;
	max: number;
	/** Time on the question: handwritten box (print) or pen timer (iPad). */
	seconds?: number;
	mistakes: { type: MistakeType; note: string }[];
	feedback: string;
}

export interface Attempt {
	id: string;
	paperId: string;
	mode: "print" | "ipad";
	submittedAt: string;
	/** The learner's scan(s) (print mode). */
	scan?: string[];
	results: AttemptResult[];
	/** The marked PDF (print) inside the paper's folder. */
	markedFile?: string;
	summary: string;
	/** iPad mode: per-question stroke timeline summary. */
	process?: string;
	/** The marks drawn on the working (page = page of the hand-in or scans,
	 *  x/y in percent), kept so the marked paper can be rebuilt. */
	annotations?: { page: number; x: number; y: number; kind: "tick" | "cross" | "circle" | "underline" | "note" | "score"; text?: string; size?: number }[];
}

export interface PracticeState {
	version: 1;
	exam?: ExamProfile;
	topics: Topic[];
	plan: PlanDay[];
	sources: SourceFile[];
	bank: BankQuestion[];
	papers: Paper[];
	attempts: Attempt[];
}

/** When the exam starts (local time): the profile's date and time, else a
 *  "16:30–19:30"-style time in its notes, else 09:00. Null without a date. */
export function examStart(exam: ExamProfile | undefined): Date | null {
	if (!exam?.date || !/^\d{4}-\d{2}-\d{2}$/.test(exam.date)) return null;
	const t = (exam.time && /^\d{1,2}:\d{2}$/.test(exam.time) ? exam.time : null) ?? /\b(\d{1,2}):(\d{2})\s*[–-]\s*\d{1,2}:\d{2}/.exec(exam.notes ?? "")?.slice(1, 3).join(":") ?? "09:00";
	const [y, m, d] = exam.date.split("-").map(Number) as [number, number, number];
	const [hh, mm] = t.split(":").map(Number) as [number, number];
	return new Date(y, m - 1, d, hh, mm);
}

export const emptyPractice = (): PracticeState => ({ version: 1, topics: [], plan: [], sources: [], bank: [], papers: [], attempts: [] });

/** Lenient read: fills missing lists, refuses a different version. */
export function parsePractice(raw: unknown): PracticeState {
	if (!raw || typeof raw !== "object") throw new Error("Could not read the practice data.");
	const r = raw as Partial<PracticeState>;
	if (r.version !== 1) throw new Error("The practice data is newer than this app.");
	const list = <T>(x: unknown): T[] => (Array.isArray(x) ? x as T[] : []);
	return {
		version: 1,
		...(r.exam && typeof r.exam === "object" ? { exam: r.exam } : {}),
		topics: list(r.topics), plan: list(r.plan), sources: list(r.sources), bank: list(r.bank), papers: list(r.papers), attempts: list(r.attempts),
	};
}

export const slug = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "topic";

export const shortId = (prefix: string) => `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** Whole days from `today` (YYYY-MM-DD) to the exam date; null if unset. */
export function daysUntil(date: string | undefined, today: string): number | null {
	if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
	const a = Date.parse(`${today}T00:00:00Z`), b = Date.parse(`${date}T00:00:00Z`);
	if (Number.isNaN(a) || Number.isNaN(b)) return null;
	return Math.round((b - a) / 86_400_000);
}

/** YYYY-MM-DD in the machine's local time zone. */
export function localDay(d: Date = new Date()): string {
	const p = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// ─── sorting the course folder's files ───────────────────────────────────────

/** A first guess at what a course file is, from its path. The orchestrator
 * corrects it after reading; the learner's choice always wins. */
export function guessSourceKind(filePath: string): SourceKind {
	const p = filePath.toLowerCase().replace(/[_\-.]+/g, " ");
	const name = p.split("/").pop() ?? p;
	const has = (re: RegExp) => re.test(p);
	const sol = /\b(sol|soln|solns|solutions?|answers?|marking|scheme|key)\b/;
	if (has(/\b(my|submitted|submission|mine|written|handwritten|scan(ned)?)\b/) && has(/\b(hw\s?\d*|homeworks?|assignments?|asg\s?\d*|problem sets?|ps\s?\d+)\b/)) return "submitted-homework";
	if (has(/\b(mock)\b/)) return "mock";
	// "Post-Midterm Lecture Notes" are notes, not a paper.
	const notesNamed = /\b(lecture|notes?|slides?|handout)\b/.test(name) && !/\b(papers?|questions?)\b/.test(name);
	if (!notesNamed && has(/\b(past|final|midterm|mid term|exam|quiz|test)\b/) && !has(/\b(prep|study plan|memoris|memoriz|cheat|formula sheet)\b/)) return sol.test(name) ? "past-paper-solutions" : "past-paper";
	if (has(/\b(hw\s?\d*|homeworks?|assignments?|asg\s?\d*|problem sets?|ps\s?\d+)\b/)) return sol.test(name) ? "homework-solutions" : "homework";
	if (has(/\b(tutorial|tut|recitation)\b/)) return "tutorial";
	if (has(/\b(worksheet|exercise|exercises|practice)\b/)) return "worksheet";
	if (has(/\b(slides?|lecture \d|lec \d|ppt|pptx|key(note)?)\b/) || /\.(pptx?|key)$/.test(filePath.toLowerCase())) return "slides";
	if (has(/\b(notes?|lecture|handout|chapter|ch \d)\b/)) return "lecture-notes";
	if (has(/\b(textbook|edition|\(\d{4}\)|calculus|algebra|analysis)\b/)) return "textbook";
	return "other";
}

/** File types the orchestrator can read (vision covers scans and photos). */
export const READABLE_EXTENSIONS = [".pdf", ".png", ".jpg", ".jpeg", ".heic", ".heif", ".webp", ".gif", ".tif", ".tiff", ".docx", ".doc", ".pptx", ".ppt", ".key", ".pages", ".txt", ".md", ".tex", ".rtf"];

// ─── the prompt view ─────────────────────────────────────────────────────────

const bar = (score: number) => { const n = Math.round(Math.max(0, Math.min(100, score)) / 10); return "█".repeat(n) + "░".repeat(10 - n); };

/** The practice state as the orchestrator reads it every turn. */
export function practiceStateText(state: PracticeState, today: string): string {
	const out: string[] = [];
	const e = state.exam;
	const left = daysUntil(e?.date, today);
	out.push(`## Exam\n${e?.date ? `${e.name ?? "Exam"} on ${e.date} (${left === null ? "?" : left < 0 ? `${-left} days ago` : left === 0 ? "TODAY" : `${left} day${left === 1 ? "" : "s"} from today, ${today}`}).` : "Not set yet: ask the learner for the exam date, days available and daily time, then save_exam_profile."}${e?.dailyMinutes ? ` Daily practice budget: ${e.dailyMinutes} min.` : ""}${e?.notes ? `\nNotes: ${e.notes}` : ""}${e?.selfRatings?.length ? `\nLearner's own ratings: ${e.selfRatings.map((r) => `${r.topic} = ${r.rating}`).join("; ")}` : ""}`);
	if (state.topics.length) {
		const rows = [...state.topics].sort((a, b) => a.score - b.score).map((t) => {
			const last = t.history.at(-2);
			const trend = last ? (t.score > last.score ? " ↑" : t.score < last.score ? " ↓" : "") : "";
			return `- ${bar(t.score)} ${String(Math.round(t.score)).padStart(3)} ${t.title} (id: ${t.id})${trend}${t.selfRating ? ` [self: ${t.selfRating}]` : ""}${t.propositionIds?.length ? ` · ${t.propositionIds.length} propositions` : ""}${t.related?.length ? ` · links: ${t.related.join(", ")}` : ""}${t.evidence?.trim() ? `\n  ${t.evidence.trim()}` : ""}`;
		});
		out.push(`## Weakness map (${state.topics.length} topics, weakest first)\n${rows.join("\n")}`);
	} else out.push("## Weakness map\nEmpty. Build it with course_evidence + the learner's self-ratings, then update_weakness_map.");
	const upcoming = state.plan.filter((d) => d.date >= today).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 7);
	const past = state.plan.filter((d) => d.date < today).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 3);
	const dayLine = (d: PlanDay) => `- ${d.date}${d.date === today ? " (today)" : ""}${d.note ? ` — ${d.note}` : ""}\n${d.items.map((i) => `    - [${i.status}] ${i.kind}: ${i.title} (${i.minutes} min; item id ${i.id}${i.topicIds.length ? `; topics ${i.topicIds.join(", ")}` : ""}${i.sessionId ? `; session ${i.sessionId}` : ""}${i.paperId ? `; paper ${i.paperId}` : ""})`).join("\n")}`;
	out.push(`## Plan\n${upcoming.length ? upcoming.map(dayLine).join("\n") : "No days planned from today on."}${past.length ? `\nRecent days:\n${past.map(dayLine).join("\n")}` : ""}`);
	const byOrigin = new Map<string, number>();
	for (const q of state.bank) byOrigin.set(q.origin, (byOrigin.get(q.origin) ?? 0) + 1);
	const unread = state.sources.filter((s) => s.status === "new" && s.kind !== "other").length;
	out.push(`## Question bank\n${state.bank.length ? `${state.bank.length} questions: ${[...byOrigin].map(([k, v]) => `${v} ${k}`).join(", ")}.` : "Empty."} Source files catalogued: ${state.sources.length}${unread ? ` (${unread} not read yet)` : ""}.`);
	if (state.papers.length) {
		out.push(`## Papers\n${state.papers.slice(-8).map((p) => {
			const att = state.attempts.filter((a) => a.paperId === p.id);
			const total = p.questions.reduce((s, q) => s + q.marks, 0);
			const best = att.map((a) => a.results.reduce((s, r) => s + r.marks, 0));
			return `- ${p.title} (id ${p.id}, ${p.mode}, ${p.questions.length} questions, ${total} marks, ${p.durationMinutes} min, made ${p.createdAt.slice(0, 10)})${att.length ? ` — attempts: ${best.map((b) => `${b}/${total}`).join(", ")}` : " — not attempted yet"}`;
		}).join("\n")}`);
	}
	return out.join("\n\n");
}
