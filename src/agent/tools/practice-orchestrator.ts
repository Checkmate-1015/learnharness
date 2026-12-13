import { Type, type TSchema } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute, toToolResult } from "../tool-execute.ts";
import {
	ASK_COURSE_ORCHESTRATOR_TOOL, COURSE_EVIDENCE_TOOL, MESSAGE_COURSE_ORCHESTRATOR_TOOL, READ_COURSE_SESSION_TOOL,
	SAVE_EXAM_PROFILE_TOOL, START_PRACTICE_TOOL, UPDATE_PLAN_TOOL, UPDATE_WEAKNESS_MAP_TOOL,
	SCAN_SOURCES_TOOL, CLASSIFY_SOURCES_TOOL, ADD_QUESTIONS_TOOL, SEARCH_BANK_TOOL, MAKE_PAPER_TOOL, RECORD_ATTEMPT_TOOL, VIEW_SCAN_TOOL,
} from "../../core/practice-prompt.ts";
import { MISTAKE_TYPES, PLAN_KINDS, PLAN_STATUSES, QUESTION_ORIGINS, RATINGS, SOURCE_KINDS } from "../../core/practice.ts";

/** LOCAL PATCH (practice-orchestrator): the Exam Practice Orchestrator's
 * tools. The server closes over the chat id; these only shape the calls. */

export type PracticeHandlers = Record<string, (input: any) => unknown | Promise<unknown>>;

export function wrapTool<S extends TSchema>(name: string, description: string, schema: S, run: ((input: any) => unknown | Promise<unknown>) | undefined): AgentTool<any> | null {
	if (!run) return null;
	return {
		name, label: name, description, parameters: schema,
		execute: serverExecute(name, schema, async (input) => {
			try { return await run(input); }
			catch (error) { return { ok: false, error: (error as Error).message }; }
		}),
	};
}

/** Slow tools (PDF printing, scan rendering) get their own 3-minute limit
 * instead of the 30 s per-call guard. */
export function slowTool<S extends TSchema>(name: string, description: string, schema: S, run: ((input: any) => unknown | Promise<unknown>) | undefined): AgentTool<any> | null {
	if (!run) return null;
	return {
		name, label: name, description, parameters: schema,
		execute: async (_id, input, signal) => {
			let timer: ReturnType<typeof setTimeout> | undefined;
			try {
				const result = await Promise.race([
					Promise.resolve(run(input)),
					new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Timed out after 3 minutes.")), 180_000); signal?.addEventListener("abort", () => reject(new Error("Aborted.")), { once: true }); }),
				]);
				return toToolResult(result);
			} catch (error) { return toToolResult({ ok: false, error: (error as Error).message }); }
			finally { clearTimeout(timer); }
		},
	};
}

const lit = (values: readonly string[]) => Type.Union(values.map((v) => Type.Literal(v)));

const evidenceSchema = Type.Object({
	session: Type.Optional(Type.String({ description: "A course session id or title. Omit for the overview of every course session; give one for its full check record and its proposition ids." })),
});
const readSchema = Type.Object({
	session: Type.String({ description: "A course teaching session: its id or title." }),
	page: Type.Optional(Type.Integer({ minimum: 1 })),
	query: Type.Optional(Type.String({ description: "Words to search for instead of a page." })),
});
const askSchema = Type.Object({ question: Type.String() });
const noteSchema = Type.Object({ message: Type.String({ description: "Self-contained note for the course orchestrator." }) });
const examSchema = Type.Object({
	name: Type.Optional(Type.String({ description: "e.g. \"MATH 2024 Final\"." })),
	date: Type.Optional(Type.String({ description: "Exam date, YYYY-MM-DD." })),
	time: Type.Optional(Type.String({ description: "Exam start time, HH:MM (24h, local). Drives the countdown in the learner's task panel." })),
	daily_minutes: Type.Optional(Type.Number({ description: "Practice minutes per day." })),
	notes: Type.Optional(Type.String({ description: "Days off, constraints, what the exam covers, format (e.g. 3 hours, 6 questions)." })),
	self_ratings: Type.Optional(Type.Array(Type.Object({ topic: Type.String(), rating: lit(RATINGS) }), { description: "The learner's own ratings, replaces the list." })),
});
const mapSchema = Type.Object({
	topics: Type.Optional(Type.Array(Type.Object({
		id: Type.Optional(Type.String({ description: "Existing topic id to update; for a new topic omit it (made from the title)." })),
		title: Type.Optional(Type.String()),
		score: Type.Optional(Type.Number({ minimum: 0, maximum: 100, description: "Mastery 0–100." })),
		why: Type.Optional(Type.String({ description: "Why the score changed (kept in the topic's history)." })),
		evidence: Type.Optional(Type.String({ description: "One or two lines: what the score rests on now." })),
		self_rating: Type.Optional(lit(RATINGS)),
		proposition_ids: Type.Optional(Type.Array(Type.String(), { description: "Knowledge-graph proposition ids (from course_evidence session=…). Replaces the list." })),
		sessions: Type.Optional(Type.Array(Type.String(), { description: "Course session ids that taught it." })),
		related: Type.Optional(Type.Array(Type.String(), { description: "Topic ids it combines with in exam questions." })),
	}))),
	remove: Type.Optional(Type.Array(Type.String(), { description: "Topic ids to delete." })),
});
const itemSchema = Type.Object({
	id: Type.Optional(Type.String({ description: "Existing item id to keep (status/session links carry over)." })),
	kind: Type.Optional(lit(PLAN_KINDS)),
	title: Type.Optional(Type.String({ description: "Keywords first, then details: \"Paper 1 corrections: redo Q3, Q6 cold\". The task panel shows the part before \":\" or \" — \" as the name (2–4 words) and the rest as small grey text." })),
	topic_ids: Type.Optional(Type.Array(Type.String())),
	minutes: Type.Optional(Type.Number()),
	status: Type.Optional(lit(PLAN_STATUSES)),
	note: Type.Optional(Type.String()),
	paper_id: Type.Optional(Type.String()),
});
const planSchema = Type.Object({
	days: Type.Optional(Type.Array(Type.Object({ date: Type.String({ description: "YYYY-MM-DD" }), note: Type.Optional(Type.String()), items: Type.Array(itemSchema) }), { description: "Days to write; each given day's items REPLACE that day's items." })),
	status: Type.Optional(Type.Array(Type.Object({ id: Type.String(), status: lit(PLAN_STATUSES), note: Type.Optional(Type.String()) }), { description: "Mark existing items started/done/skipped." })),
	clear_from: Type.Optional(Type.String({ description: "YYYY-MM-DD: delete every planned day from this date on before writing `days` (for a full re-plan)." })),
});
const startSchema = Type.Object({
	title: Type.String({ description: "The topic in a few words, e.g. \"Jacobians + polar\". The session is named \"D<n> · <date> — <topic>\" automatically." }),
	problems: Type.Optional(Type.Integer({ minimum: 1, maximum: 30, description: "How many problems make the set (default 6). The learner sees n/total; after the set the drill offers to keep going." })),
	brief: Type.String({ description: "Instructions for the drill's tutor: exam style to aim for, mistakes to target, time per problem, what to avoid." }),
	topic_ids: Type.Optional(Type.Array(Type.String(), { description: "Weakness-map topics; their propositions seed the drill." })),
	proposition_ids: Type.Optional(Type.Array(Type.String(), { description: "Extra proposition ids to seed." })),
	plan_item_id: Type.Optional(Type.String({ description: "The plan item this drill fulfils." })),
	folder: Type.Optional(Type.String({ description: "A subfolder of your practice folder (name or path). Omit for your folder." })),
	autostart: Type.Optional(Type.Boolean({ description: "Default true: the drill poses its first problem right away." })),
});

const scanSchema = Type.Object({
	kind: Type.Optional(lit(SOURCE_KINDS)),
	only_new: Type.Optional(Type.Boolean({ description: "Only files not read yet." })),
});
const classifySchema = Type.Object({
	files: Type.Array(Type.Object({ path: Type.String(), kind: Type.Optional(lit(SOURCE_KINDS)), status: Type.Optional(lit(["new", "read", "skipped"])), note: Type.Optional(Type.String({ description: "What it is (e.g. \"2023 final, no solutions\")." })) })),
});
const addSchema = Type.Object({
	questions: Type.Array(Type.Object({
		origin: lit(QUESTION_ORIGINS),
		text: Type.String({ description: "The full question, Markdown + LaTeX ($…$, $$…$$), all parts." }),
		topic_ids: Type.Optional(Type.Array(Type.String())),
		marks: Type.Optional(Type.Number()),
		solution: Type.Optional(Type.String({ description: "Worked solution / marking scheme, Markdown + LaTeX." })),
		difficulty: Type.Optional(Type.Number({ minimum: 1, maximum: 5 })),
		style: Type.Optional(Type.String({ description: "Phrasing and structure: parts, what each demands, the trap." })),
		source_path: Type.Optional(Type.String()),
		source_page: Type.Optional(Type.Number()),
		source_label: Type.Optional(Type.String({ description: "e.g. \"Final 2023 Q4\", \"HW5 Q2\"." })),
		learner_note: Type.Optional(Type.String({ description: "From submitted homework: what the learner got wrong." })),
		modelled_on: Type.Optional(Type.Array(Type.String(), { description: "Bank ids a generated question imitates." })),
	})),
	mark_source_read: Type.Optional(Type.Boolean({ description: "Default true: mark each source file read." })),
});
const searchSchema = Type.Object({
	topic_ids: Type.Optional(Type.Array(Type.String())),
	origin: Type.Optional(Type.Array(lit(QUESTION_ORIGINS))),
	query: Type.Optional(Type.String()),
	limit: Type.Optional(Type.Number()),
	full: Type.Optional(Type.Boolean({ description: "Whole text and solutions." })),
});
const paperSchema = Type.Object({
	title: Type.String({ description: "e.g. \"Mock final 1\" or \"Daily set — 5 Dec\"." }),
	mode: Type.Optional(lit(["print", "ipad"])),
	duration_minutes: Type.Number(),
	instructions: Type.Optional(Type.String({ description: "Rubric at the top, like the real exam's." })),
	questions: Type.Array(Type.Object({
		bank_id: Type.Optional(Type.String({ description: "Use a bank question as is (text/solution taken from the bank unless given)." })),
		text: Type.Optional(Type.String({ description: "Question text, Markdown + LaTeX." })),
		marks: Type.Number(),
		topic_ids: Type.Optional(Type.Array(Type.String())),
		solution: Type.Optional(Type.String({ description: "Your full worked solution with the mark split (answer key)." })),
		space_lines: Type.Optional(Type.Number({ description: "Working-space lines (default ≈ 2.2 × marks)." })),
		multiple_choice: Type.Optional(Type.Boolean({ description: "True for a multiple-choice question (options (A), (B), (C)… in the text). In iPad mode MC questions are printed about five to a page that the learner writes on, circling their answer, like the real exam." })),
	}), { minItems: 1, maxItems: 30 }),
	plan_item_id: Type.Optional(Type.String()),
});
const viewSchema = Type.Object({
	path: Type.Optional(Type.String({ description: "Print mode: the scan, a PDF or a photo (JPG/PNG/HEIC) path." })),
	paper_id: Type.Optional(Type.String({ description: "iPad mode: the paper whose iPad hand-in to show (pages + process timeline). Use instead of path." })),
	pages: Type.Optional(Type.Array(Type.Integer({ minimum: 1 }), { description: "PDF pages, or hand-in page numbers for paper_id (default the first 6)." })),
});
const attemptSchema = Type.Object({
	paper_id: Type.String(),
	mode: Type.Optional(lit(["print", "ipad"])),
	scan: Type.Optional(Type.Array(Type.String(), { description: "Scan file paths in order (PDF or photos)." })),
	summary: Type.String({ description: "Overall feedback for the learner, Markdown." }),
	results: Type.Array(Type.Object({
		n: Type.Integer({ minimum: 1 }),
		marks: Type.Number(),
		max: Type.Optional(Type.Number()),
		minutes: Type.Optional(Type.Number({ description: "Time taken (from the margin box)." })),
		mistakes: Type.Optional(Type.Array(Type.Object({ type: lit(MISTAKE_TYPES), note: Type.String() }))),
		feedback: Type.String(),
	})),
	annotations: Type.Optional(Type.Array(Type.Object({
		file: Type.Optional(Type.Integer({ minimum: 1, description: "Which scan file (1 = first), default 1." })),
		page: Type.Integer({ minimum: 1 }),
		x: Type.Number({ minimum: 0, maximum: 100, description: "Percent across (grid top labels)." }),
		y: Type.Number({ minimum: 0, maximum: 100, description: "Percent down (grid left labels)." }),
		kind: lit(["tick", "cross", "circle", "underline", "note", "score"]),
		text: Type.Optional(Type.String({ description: "Note text, or the score like \"4/6\"." })),
		size: Type.Optional(Type.Number({ description: "circle/underline width, percent of page width." })),
	}))),
});

export function practiceOrchestratorTools(h: PracticeHandlers): AgentTool<any>[] {
	return [
		wrapTool(COURSE_EVIDENCE_TOOL, "The course's evidence: every teaching session's map with how the learner answered the checks on each step, practice-drill outcomes and paper results. With session=… one session in full, including its proposition ids.", evidenceSchema, h.courseEvidence),
		wrapTool(READ_COURSE_SESSION_TOOL, "Read a course teaching session's transcript (page or query).", readSchema, h.readCourseSession),
		wrapTool(ASK_COURSE_ORCHESTRATOR_TOOL, "Ask the course orchestrator: returns its conversation with the learner and the course instructions to answer from; the question is also left in its inbox.", askSchema, h.askCourse),
		wrapTool(MESSAGE_COURSE_ORCHESTRATOR_TOOL, "Leave a note for the course orchestrator (e.g. a topic that needs a reteach session).", noteSchema, h.messageCourse),
		wrapTool(SAVE_EXAM_PROFILE_TOOL, "Save the exam profile: name, date, daily minutes, notes, the learner's self-ratings. Omitted fields keep their value.", examSchema, h.saveExam),
		wrapTool(UPDATE_WEAKNESS_MAP_TOOL, "Create or update weakness-map topics (score, evidence, propositions, related topics) or remove topics.", mapSchema, h.updateMap),
		wrapTool(UPDATE_PLAN_TOOL, "Write planned days (each given day's items replace that day's), mark items done/skipped, or clear from a date to re-plan.", planSchema, h.updatePlan),
		wrapTool(START_PRACTICE_TOOL, "Start a practice drill session in your folder, seeded with the propositions of the topics you pick plus a brief. Starts right away.", startSchema, h.startPractice),
		wrapTool(SCAN_SOURCES_TOOL, "List every readable file in the course's resource folders with its kind (guessed or checked) and whether you've read it. New files are picked up on each scan.", scanSchema, h.scanSources),
		wrapTool(CLASSIFY_SOURCES_TOOL, "Correct a file's kind, mark it read/skipped, or note what it is. The learner's own corrections are never overwritten.", classifySchema, h.classifySources),
		wrapTool(ADD_QUESTIONS_TOOL, "Add questions to the course's question bank (from past papers, homework, mocks, or your own modelled ones).", addSchema, h.addQuestions),
		wrapTool(SEARCH_BANK_TOOL, "Find bank questions by topic, origin or words.", searchSchema, h.searchBank),
		slowTool(MAKE_PAPER_TOOL, "Make a timed paper: printable PDF (time box in the right margin of every question, total-time box, working space) plus a separate answer-key PDF; or an iPad paper. Every question needs your worked solution.", paperSchema, h.makePaper),
		slowTool(VIEW_SCAN_TOOL, "Look at the learner's answers page by page with a percent grid for placing marks: a scan/photo (path), or an iPad hand-in (paper_id) with time stamps, erased ink and a per-question process timeline.", viewSchema, h.viewScan),
		slowTool(RECORD_ATTEMPT_TOOL, "Record a marked attempt at a paper: per-question marks, time, mistakes, feedback. With a scan (print) or for an iPad paper (its hand-in is used; times come from the pen clocks), your annotations are drawn onto the pages as a marked PDF.", attemptSchema, h.recordAttempt),
	].filter((t): t is AgentTool<any> => t !== null);
}
