import { stores } from "./stores.ts";
import { orchestrationStore } from "../store/orchestration.ts";
import { pendingIpadHandIns } from "./practice-ipad.ts";
import { practiceStore } from "../store/practice.ts";
import { chatTitle, listChatIds, readSessionFromChat, renderTranscript, sessionDigest } from "./orchestration-link.ts";
import { folderPath, folderSubtree, newChat, place, resolveFolderRef } from "./orchestration.ts";
import { placementOf } from "../core/source-organization.ts";
import { folderLineage, isCourseFolder, practiceCourseOf, type OrchestrationMessage, type OrchestrationState } from "../core/orchestration.ts";
import {
	localDay, practiceStateText, RATINGS, shortId, slug, PLAN_KINDS, PLAN_STATUSES,
	type PlanDay, type PlanItem, type PracticeState, type Rating, type Topic,
} from "../core/practice.ts";
import { chainsForSelection, formatChainLine } from "../core/chains.ts";
import { newGraphContextMessage, practiceProgressOf, type GraphContextPick } from "../core/native-messages.ts";
import type { ChatRecord } from "../core/contracts/chat.ts";

/**
 * LOCAL PATCH (practice-orchestrator): server side of the Exam Practice
 * Orchestrator. It lives in a practice subfolder of a course (guarded:
 * practiceCourseOf), inherits the course folder's resources through the
 * folder lineage like every chat there, reads the course's sessions, talks
 * to the course orchestrator, and keeps its own state in data/practice.
 */

const now = () => new Date().toISOString();
const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…` : t);
const alive = (id: string) => Boolean(stores.chatStore.getChat(id));

// ─── scope ───────────────────────────────────────────────────────────────────

export interface PracticeScope {
	/** The practice folder (the orchestrator's own folder). */
	folderId: string;
	folderName: string;
	orchestratorChatId: string;
	/** The course folder above it and its orchestrator. */
	courseFolderId: string;
	courseName: string;
	courseOrchestratorChatId: string;
}

/** The practice scope of an Exam Practice Orchestrator chat, or null. Also
 * null when the guard no longer holds (moved out of its course, course
 * orchestrator removed): the chat then behaves as a plain orchestrator. */
export function practiceScopeOf(chatId: string, state: OrchestrationState = orchestrationStore.read()): PracticeScope | null {
	const entry = Object.entries(state.folders).find(([, c]) => c.orchestratorChatId === chatId && c.role === "practice");
	if (!entry) return null;
	const [folderId] = entry;
	const organization = stores.sourceOrganizationStore.read();
	const courseFolderId = practiceCourseOf(state, organization, folderId, alive);
	if (!courseFolderId) return null;
	const name = (id: string) => organization.folders.find((f) => f.id === id)?.name ?? "folder";
	return {
		folderId, folderName: name(folderId), orchestratorChatId: chatId,
		courseFolderId, courseName: name(courseFolderId), courseOrchestratorChatId: state.folders[courseFolderId]!.orchestratorChatId!,
	};
}

function requireScope(chatId: string): PracticeScope {
	const scope = practiceScopeOf(chatId);
	if (!scope) throw new Error("This chat is not an Exam Practice Orchestrator inside a course (its folder must sit under a course folder that has an orchestrator).");
	return scope;
}

/** Chats placed in a folder's subtree. */
function chatsIn(folderId: string): string[] {
	const organization = stores.sourceOrganizationStore.read();
	const within = new Set(folderSubtree(folderId));
	return listChatIds().filter((id) => within.has(placementOf(organization, id)?.folderId ?? ""));
}

/** The course's teaching sessions: the course subtree minus the practice
 * folder and minus orchestrators. */
function courseSessionIds(scope: PracticeScope): string[] {
	const state = orchestrationStore.read();
	const orchestrators = new Set(Object.values(state.folders).map((c) => c.orchestratorChatId).filter(Boolean));
	const practice = new Set(chatsIn(scope.folderId));
	return chatsIn(scope.courseFolderId).filter((id) => !practice.has(id) && !orchestrators.has(id));
}

// ─── evidence ────────────────────────────────────────────────────────────────

interface NodeStats { title: string; status: string; asked: number; right: number; wrong: number; lowConfidence: number; misses: string[] }

const QUESTION_NAMES = new Set(["quiz", "probe", "explain", "recall"]);

/** Per teaching-map step: how the learner answered the checks on it. */
function nodeEvidence(record: ChatRecord): NodeStats[] {
	const digest = sessionDigest(record.id);
	const nodes = record.tree?.nodes ?? [];
	const byId = new Map<string, NodeStats>();
	nodes.forEach((n, i) => byId.set(n.id, { title: n.title, status: digest?.plan[i]?.status ?? "upcoming", asked: 0, right: 0, wrong: 0, lowConfidence: 0, misses: [] }));
	const calls = new Map<string, { nodeId?: string; question: string }>();
	for (const m of record.messages) {
		if (m.role === "assistant") {
			for (const b of m.content) {
				if (b.type !== "toolCall" || !QUESTION_NAMES.has(b.name)) continue;
				const a = (b.arguments ?? {}) as { nodeId?: unknown; question?: unknown };
				calls.set(b.id, { nodeId: typeof a.nodeId === "string" ? a.nodeId : undefined, question: typeof a.question === "string" ? a.question : "" });
				const s = typeof a.nodeId === "string" ? byId.get(a.nodeId) : undefined;
				if (s) s.asked++;
			}
		} else if (m.role === "toolResult" && QUESTION_NAMES.has(m.toolName)) {
			const call = calls.get(m.toolCallId);
			const s = call?.nodeId ? byId.get(call.nodeId) : undefined;
			if (!s) continue;
			const text = (m.content.find((c) => c.type === "text") as { text: string } | undefined)?.text ?? "";
			try {
				const r = JSON.parse(text) as { correct?: unknown; confidence?: unknown };
				if (r.correct === true) s.right++;
				else if (r.correct === false) { s.wrong++; if (s.misses.length < 3) s.misses.push(clip(call!.question.replace(/\s+/g, " "), 140)); }
				if (typeof r.confidence === "number" && r.confidence <= 2) s.lowConfidence++;
			} catch { /* free-text answer: no verdict */ }
		}
	}
	return [...byId.values()];
}

interface PracticeOutcome { session: string; targets: string[]; outcome: string; missClass?: string; verdict: string }

/** Outcomes of practice-kind sessions' problems (target propositions). */
function practiceOutcomes(ids: string[]): PracticeOutcome[] {
	const out: PracticeOutcome[] = [];
	for (const id of ids) {
		const record = stores.chatStore.getChat(id);
		if (!record || record.kind !== "practice") continue;
		let targets: string[] = [];
		for (const m of record.messages) {
			if (m.role !== "assistant") continue;
			for (const b of m.content) {
				if (b.type !== "toolCall") continue;
				const a = (b.arguments ?? {}) as Record<string, unknown>;
				if (b.name === "problem") targets = Array.isArray(a.target) ? a.target.filter((t): t is string => typeof t === "string") : [];
				else if (b.name === "conclude") {
					out.push({ session: record.title, targets, outcome: String(a.outcome ?? "?"), ...(typeof a.missClass === "string" ? { missClass: a.missClass } : {}), verdict: clip(String(a.verdict ?? ""), 200) });
					targets = [];
				}
			}
		}
	}
	return out;
}

function propositionsBornIn(ids: Set<string>): Map<string, { id: string; name: string; statement: string }[]> {
	const out = new Map<string, { id: string; name: string; statement: string }[]>();
	let nodes: ReturnType<typeof stores.graphStore.readNodes> = [];
	try { nodes = stores.graphStore.readNodes(); } catch { return out; }
	for (const n of nodes) {
		const born = n.provenance?.[0]?.chatId;
		if (!born || !ids.has(born)) continue;
		(out.get(born) ?? out.set(born, []).get(born)!).push({ id: n.id, name: n.name, statement: n.statement });
	}
	return out;
}

/** course_evidence: overview of all course sessions, or one session in full
 * (every map step's check record + every proposition with its id). */
export function courseEvidenceFromChat(chatId: string, input: { session?: string }): string {
	const scope = requireScope(chatId);
	const ids = courseSessionIds(scope);
	const practiceIds = chatsIn(scope.folderId).filter((id) => id !== chatId);
	const props = propositionsBornIn(new Set(ids));
	const records = ids.map((id) => stores.chatStore.getChat(id)).filter((r): r is ChatRecord => r !== null)
		.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
	const fmtNode = (n: NodeStats) => `${n.status === "visited" ? "✓" : n.status === "current" ? "▶" : "○"} ${n.title}${n.asked ? ` — checks: ${n.right}/${n.asked} right${n.wrong ? `, ${n.wrong} wrong` : ""}${n.lowConfidence ? `, ${n.lowConfidence} low-confidence` : ""}` : ""}`;
	if (input.session?.trim()) {
		const ref = input.session.trim().toLowerCase();
		const record = records.find((r) => r.id === input.session!.trim()) ?? records.find((r) => r.title.toLowerCase() === ref) ?? records.find((r) => r.title.toLowerCase().includes(ref));
		if (!record) throw new Error(`No course session "${input.session}". Sessions: ${records.map((r) => `${r.title} (${r.id})`).join("; ")}`);
		const nodes = nodeEvidence(record);
		const p = props.get(record.id) ?? [];
		return `Course session "${record.title}" (${record.id}), started ${record.createdAt.slice(0, 10)}.\n\nTeaching map and check record:\n${nodes.length ? nodes.map((n) => `- ${fmtNode(n)}${n.misses.length ? `\n  missed: ${n.misses.join(" | ")}` : ""}`).join("\n") : "(no map)"}\n\nPropositions learned here (${p.length}; use these ids in update_weakness_map and start_practice):\n${p.map((x) => `- ${x.id}: ${x.name} — ${clip(x.statement, 220)}`).join("\n") || "(none extracted)"}`;
	}
	const lines = records.map((r) => {
		const nodes = nodeEvidence(r);
		const asked = nodes.reduce((s, n) => s + n.asked, 0), right = nodes.reduce((s, n) => s + n.right, 0);
		const weak = nodes.filter((n) => n.wrong > 0 || n.lowConfidence > 0).map((n) => `${n.title} (${n.right}/${n.asked}${n.lowConfidence ? `, ${n.lowConfidence} unsure` : ""})`);
		const unreached = nodes.filter((n) => n.status === "upcoming").length;
		return `## ${r.title}  (session id: ${r.id})\n${nodes.length} map steps${unreached ? `, ${unreached} not reached` : ""}; checks ${right}/${asked} right; ${props.get(r.id)?.length ?? 0} propositions.\nMap: ${nodes.map((n) => fmtNode(n).replace(/ — checks: .*/, "")).join("; ") || "(none)"}${weak.length ? `\nShaky steps: ${weak.join("; ")}` : ""}`;
	});
	const outcomes = practiceOutcomes(practiceIds);
	const names = new Map<string, string>();
	try { for (const n of stores.graphStore.readNodes()) names.set(n.id, n.name); } catch { /* no graph */ }
	const state = practiceStore.read(scope.folderId);
	const attempts = state.attempts.slice(-10).map((a) => {
		const paper = state.papers.find((p) => p.id === a.paperId);
		const got = a.results.reduce((s, r) => s + r.marks, 0), max = a.results.reduce((s, r) => s + r.max, 0);
		return `- ${paper?.title ?? a.paperId} (${a.submittedAt.slice(0, 10)}, ${a.mode}): ${got}/${max}. ${clip(a.summary, 300)}`;
	});
	return `Course "${scope.courseName}": ${records.length} teaching sessions (oldest first). ✓ taught, ▶ current, ○ not reached. Call again with session=<id> for that session's full check record and its proposition ids.\n\n${lines.join("\n\n") || "No teaching sessions found in the course folder."}${outcomes.length ? `\n\n# Practice drill outcomes (${outcomes.length} problems)\n${outcomes.slice(-60).map((o) => `- ${o.session}: ${o.outcome}${o.missClass ? ` (${o.missClass})` : ""} on ${o.targets.map((t) => names.get(t) ?? t).join(", ") || "untargeted"} — ${o.verdict}`).join("\n")}` : ""}${attempts.length ? `\n\n# Paper attempts\n${attempts.join("\n")}` : ""}`;
}

export function readCourseSessionFromChat(chatId: string, input: { session: string; page?: number; query?: string }): string {
	const scope = requireScope(chatId);
	return readSessionFromChat(scope.courseOrchestratorChatId, input);
}

// ─── the course orchestrator ─────────────────────────────────────────────────

function addNote(note: Omit<OrchestrationMessage, "id" | "createdAt">) {
	const state = orchestrationStore.read();
	state.messages = [...(state.messages ?? []), { id: `note_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`, createdAt: now(), ...note }].slice(-400);
	orchestrationStore.write(state);
}

export function askCourseOrchestratorFromChat(chatId: string, input: { question: string }): string {
	const scope = requireScope(chatId);
	const state = orchestrationStore.read();
	const orch = stores.chatStore.getChat(scope.courseOrchestratorChatId);
	if (!orch) throw new Error("The course orchestrator chat no longer exists.");
	const question = input.question.trim();
	if (question) addNote({ folderId: scope.courseFolderId, from: chatId, to: scope.courseOrchestratorChatId, kind: "question", text: clip(question, 2000) });
	const transcript = renderTranscript(orch.messages, { orchestrator: true });
	const MAX = 60_000;
	const conv = transcript.length > MAX ? `…(earlier part omitted)\n\n${transcript.slice(-MAX)}` : transcript;
	const instructions = state.folders[scope.courseFolderId]?.instructions;
	return `The course orchestrator of "${scope.courseName}" knows what is in its conversation with the learner (below) and the course's folder instructions. Answer "${question}" from it, plus course_evidence. Say so if it isn't there. (The question was also left in its inbox.)${instructions ? `\n\n## Course folder instructions\n${instructions}` : ""}\n\n## The course orchestrator's conversation\n${conv || "(empty)"}`;
}

export function messageCourseOrchestratorFromChat(chatId: string, input: { message: string }): string {
	const scope = requireScope(chatId);
	const text = input.message.trim();
	if (!text) throw new Error("The message is empty.");
	addNote({ folderId: scope.courseFolderId, from: chatId, to: scope.courseOrchestratorChatId, kind: "note", text: clip(text, 4000) });
	return `Sent to the course orchestrator of "${scope.courseName}". It sees the note the next time the learner talks to it.`;
}

// ─── exam profile, weakness map, plan ────────────────────────────────────────

export function saveExamProfileFromChat(chatId: string, input: { name?: string; date?: string; time?: string; daily_minutes?: number; notes?: string; self_ratings?: { topic: string; rating: string }[] }): string {
	const scope = requireScope(chatId);
	if (input.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new Error("date must be YYYY-MM-DD.");
	if (input.time !== undefined && !/^\d{1,2}:\d{2}$/.test(input.time)) throw new Error("time must be HH:MM.");
	return practiceStore.update(scope.folderId, (state) => {
		const exam = { ...state.exam };
		if (input.name !== undefined) exam.name = input.name.trim();
		if (input.date !== undefined) exam.date = input.date;
		if (input.time !== undefined) exam.time = input.time.padStart(5, "0");
		if (input.daily_minutes !== undefined) exam.dailyMinutes = Math.max(0, Math.round(input.daily_minutes));
		if (input.notes !== undefined) exam.notes = input.notes.trim();
		if (input.self_ratings !== undefined) {
			exam.selfRatings = input.self_ratings.filter((r) => r.topic?.trim() && (RATINGS as readonly string[]).includes(r.rating)).map((r) => ({ topic: r.topic.trim(), rating: r.rating as Rating }));
		}
		exam.updatedAt = now();
		state.exam = exam;
		return `Saved the exam profile.\n\n${practiceStateText(state, localDay()).split("\n\n")[0]}`;
	});
}

interface TopicInput { id?: string; title?: string; score?: number; evidence?: string; why?: string; self_rating?: string; proposition_ids?: string[]; sessions?: string[]; related?: string[] }

export function updateWeaknessMapFromChat(chatId: string, input: { topics?: TopicInput[]; remove?: string[] }): string {
	const scope = requireScope(chatId);
	let validIds: Set<string> | null = null;
	try { validIds = new Set(stores.graphStore.readNodes().map((n) => n.id)); } catch { /* no graph: accept as given */ }
	const warnings: string[] = [];
	const result = practiceStore.update(scope.folderId, (state) => {
		const changed: string[] = [];
		for (const t of input.topics ?? []) {
			const id = (t.id?.trim() && slug(t.id)) || (t.title ? slug(t.title) : "");
			if (!id) { warnings.push("A topic without id or title was skipped."); continue; }
			let topic = state.topics.find((x) => x.id === id);
			if (!topic) {
				if (!t.title?.trim()) { warnings.push(`New topic "${id}" needs a title; skipped.`); continue; }
				topic = { id, title: t.title.trim(), score: 50, evidence: "", history: [], updatedAt: now() } satisfies Topic;
				state.topics.push(topic);
			}
			if (t.title?.trim()) topic.title = t.title.trim();
			if (t.evidence !== undefined) topic.evidence = clip(t.evidence.trim(), 600);
			if (t.self_rating !== undefined) {
				if ((RATINGS as readonly string[]).includes(t.self_rating)) topic.selfRating = t.self_rating as Rating; else delete topic.selfRating;
			}
			if (t.proposition_ids) {
				const ids = [...new Set(t.proposition_ids.map((x) => x.trim()).filter(Boolean))];
				const unknown = validIds ? ids.filter((x) => !validIds!.has(x)) : [];
				if (unknown.length) warnings.push(`${topic.id}: unknown proposition ids dropped: ${unknown.join(", ")}`);
				topic.propositionIds = ids.filter((x) => !unknown.includes(x));
			}
			if (t.sessions) topic.sessions = [...new Set(t.sessions)];
			if (t.related) topic.related = [...new Set(t.related.map(slug))].filter((x) => x !== topic!.id);
			if (t.score !== undefined) {
				const score = Math.max(0, Math.min(100, Math.round(t.score)));
				if (score !== topic.score || !topic.history.length) topic.history = [...topic.history, { at: now(), score, why: clip((t.why ?? t.evidence ?? "").trim(), 200) }].slice(-20);
				topic.score = score;
			}
			topic.updatedAt = now();
			changed.push(topic.id);
		}
		const removed: string[] = [];
		for (const r of input.remove ?? []) {
			const i = state.topics.findIndex((x) => x.id === slug(r));
			if (i >= 0) { removed.push(state.topics[i]!.id); state.topics.splice(i, 1); }
		}
		return { changed, removed, text: practiceStateText(state, localDay()).split("\n\n").find((s) => s.startsWith("## Weakness map")) ?? "" };
	});
	return `Updated ${result.changed.length} topic(s)${result.removed.length ? `, removed ${result.removed.join(", ")}` : ""}.${warnings.length ? `\nWarnings:\n- ${warnings.join("\n- ")}` : ""}\n\n${result.text}`;
}

interface PlanItemInput { id?: string; kind?: string; title?: string; topic_ids?: string[]; minutes?: number; status?: string; note?: string; session_id?: string; paper_id?: string }

export function updatePlanFromChat(chatId: string, input: { days?: { date: string; note?: string; items: PlanItemInput[] }[]; status?: { id: string; status: string; note?: string }[]; clear_from?: string }): string {
	const scope = requireScope(chatId);
	const warnings: string[] = [];
	const text = practiceStore.update(scope.folderId, (state) => {
		if (input.clear_from) {
			if (!/^\d{4}-\d{2}-\d{2}$/.test(input.clear_from)) throw new Error("clear_from must be YYYY-MM-DD.");
			state.plan = state.plan.filter((d) => d.date < input.clear_from!);
		}
		const topicIds = new Set(state.topics.map((t) => t.id));
		for (const d of input.days ?? []) {
			if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date)) { warnings.push(`Bad date "${d.date}" skipped.`); continue; }
			const old = state.plan.find((x) => x.date === d.date);
			const items: PlanItem[] = d.items.map((i) => {
				const prev = i.id ? old?.items.find((x) => x.id === i.id) ?? state.plan.flatMap((x) => x.items).find((x) => x.id === i.id) : undefined;
				const kind = (PLAN_KINDS as readonly string[]).includes(i.kind ?? "") ? i.kind as PlanItem["kind"] : prev?.kind ?? "drill";
				const status = (PLAN_STATUSES as readonly string[]).includes(i.status ?? "") ? i.status as PlanItem["status"] : prev?.status ?? "todo";
				const topics = (i.topic_ids ?? prev?.topicIds ?? []).map(slug);
				const unknown = topics.filter((t) => !topicIds.has(t));
				if (unknown.length) warnings.push(`${i.title ?? prev?.title}: unknown topic ids ${unknown.join(", ")}`);
				return {
					id: prev?.id ?? i.id ?? shortId("item"), kind, title: (i.title ?? prev?.title ?? "Practice").trim(), topicIds: topics,
					minutes: Math.max(5, Math.round(i.minutes ?? prev?.minutes ?? 30)), status,
					...(i.session_id ?? prev?.sessionId ? { sessionId: i.session_id ?? prev?.sessionId } : {}),
					...(i.paper_id ?? prev?.paperId ? { paperId: i.paper_id ?? prev?.paperId } : {}),
					...(i.note ?? prev?.note ? { note: i.note ?? prev?.note } : {}),
				};
			});
			const day: PlanDay = { date: d.date, items, ...(d.note ? { note: d.note } : {}) };
			state.plan = [...state.plan.filter((x) => x.date !== d.date), day].sort((a, b) => a.date.localeCompare(b.date));
		}
		for (const s of input.status ?? []) {
			const item = state.plan.flatMap((d) => d.items).find((i) => i.id === s.id);
			if (!item) { warnings.push(`No plan item ${s.id}.`); continue; }
			if (!(PLAN_STATUSES as readonly string[]).includes(s.status)) { warnings.push(`Bad status ${s.status}.`); continue; }
			item.status = s.status as PlanItem["status"];
			if (s.note) item.note = s.note;
		}
		return practiceStateText(state, localDay()).split("\n\n").find((x) => x.startsWith("## Plan")) ?? "";
	});
	return `Plan saved.${warnings.length ? `\nWarnings:\n- ${warnings.join("\n- ")}` : ""}\n\n${text}`;
}

// ─── drills: practice sessions seeded with chosen propositions ──────────────

export function startPracticeFromChat(chatId: string, input: { title: string; brief: string; problems?: number; topic_ids?: string[]; proposition_ids?: string[]; plan_item_id?: string; folder?: string; autostart?: boolean },
	kick?: (chatId: string, prompt: string) => void): string {
	const scope = requireScope(chatId);
	const state = practiceStore.read(scope.folderId);
	const topics = (input.topic_ids ?? []).map((t) => state.topics.find((x) => x.id === slug(t))).filter((t): t is Topic => Boolean(t));
	const wanted = [...new Set([...(input.proposition_ids ?? []), ...topics.flatMap((t) => t.propositionIds ?? [])])];
	const byId = new Map(stores.graphStore.readNodes().map((n) => [n.id, n]));
	const picks: GraphContextPick[] = wanted.map((id) => byId.get(id)).filter((n) => n !== undefined).slice(0, 64).map((n) => ({ id: n.id, name: n.name, statement: n.statement }));
	const missing = wanted.filter((id) => !byId.has(id));
	if (!picks.length && !input.brief.trim()) throw new Error("Give topic ids with propositions, proposition ids, or at least a brief describing the material.");
	const target = input.folder?.trim() ? resolveFolderRef(scope.folderId, input.folder) : scope.folderId;
	// Short numbered names: "D3 · 4 Dec — Line integrals" (numbered per practice folder).
	const orchBefore = orchestrationStore.read();
	const within = new Set(folderSubtree(scope.folderId));
	const n = 1 + Math.max(0, ...Object.values(orchBefore.threads).filter((t) => t.drill && within.has(t.folderId)).map((t) => t.drill!.n));
	const setSize = Math.max(1, Math.min(30, Math.round(input.problems ?? 6)));
	const topic = drillTopic(input.title) || topics[0]?.title || "Practice";
	const title = `D${n} · ${new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short" })} — ${topic}`;
	const id = newChat(title, "practice");
	if (picks.length) {
		const nodes = picks.map((p) => byId.get(p.id)!);
		const chains = chainsForSelection(nodes, stores.graphStore.readChains()).map((c) => formatChainLine(c, Object.fromEntries(byId)));
		stores.chatStore.saveMessages(id, [newGraphContextMessage(picks, chains)]);
	}
	place(id, target, false);
	const orch = orchestrationStore.read();
	const topicLine = topics.length ? `\n\nWeakness-map topics this drill targets: ${topics.map((t) => `${t.title} (score ${t.score}/100: ${t.evidence})`).join("; ")}.` : "";
	orch.threads[id] = { folderId: target, drill: { n, target: setSize }, brief: `${input.brief.trim()}${topicLine}\n\nThis drill is a set of ${setSize} problems, posed one at a time (problem, then conclude each before the next); the learner sees a ${setSize}-problem progress counter. After the ${setSize}th, give a short recap and ask whether they want to keep going; if they do, carry on with more problems in the same way. This drill was started by the course's Exam Practice Orchestrator. When you finish (or the learner stops), send it a one-paragraph summary with message_orchestrator: what was solved cleanly, what needed hints, which mistakes recurred.`, createdAt: now() };
	orchestrationStore.write(orch);
	if (input.plan_item_id) {
		practiceStore.update(scope.folderId, (s) => {
			const item = s.plan.flatMap((d) => d.items).find((i) => i.id === input.plan_item_id);
			if (item) { item.sessionId = id; if (item.status === "todo") item.status = "started"; }
		});
	}
	const started = Boolean(kick && input.autostart !== false);
	if (started) kick!(id, `Let's start this drill: ${topic} (${setSize} problems).`);
	return `Started the practice drill "${chatTitle(id) ?? title}" (session id ${id}) in "${folderPath(scope.folderId, target)}", seeded with ${picks.length} proposition${picks.length === 1 ? "" : "s"}${missing.length ? ` (unknown ids skipped: ${missing.join(", ")})` : ""}. ${started ? "Its first problem is being prepared now, so it's ready when the learner opens it." : "The learner opens it from the sidebar to begin."}`;
}

/** "Drill — Line integrals → conservative fields" → "Line integrals". */
function drillTopic(raw: string): string {
	const t = raw.trim().replace(/^(drill|practice|d\d+)\s*[—–:·-]\s*/i, "").split(/\s*(?:→|->|:|—|–|\(|;)\s*/)[0]!.trim();
	return t.length > 34 ? `${t.slice(0, 33).trimEnd()}…` : t;
}

/** LOCAL PATCH (practice-orchestrator): for a drill session itself: the set,
 *  the difficulty scale, and the learner's open "more like this" asks. */
export function drillSectionsFor(chatId: string, messages: Parameters<typeof practiceProgressOf>[0]): string[] {
	const drill = orchestrationStore.read().threads[chatId]?.drill;
	if (!drill) return [];
	const p = practiceProgressOf(messages);
	const lines = [`# This drill (D${drill.n})\n\nSet: ${drill.target} problems. Posed so far: ${p.posed}; concluded: ${p.done}. The learner sees "Problem k of ${drill.target}".`,
		"Difficulty: give every problem a `difficulty`: 1 = easier (one idea, direct), 2 = standard exam level, 3 = harder (several steps, a trap, or a less familiar setting). The learner sees it as ●○○ / ●●○ / ●●●. Adapt as you go: after a quick, clean solve step up one level; after a miss or a heavy hint step down one; otherwise stay. The learner can ask for \"easier\" or \"harder\" (or press the buttons), which overrides this for the problems they asked for."];
	const open = (drill.asks ?? []).filter((a) => p.posed < a.after + a.count);
	if (open.length) lines.push(`Learner requests (pose these next, one at a time, after concluding the current problem):\n${open.map((a) => {
		const left = Math.max(0, a.after + a.count - Math.max(p.posed, a.after));
		const how = a.kind === "more" ? "at the same difficulty" : a.kind === "easier" ? "one difficulty step easier" : "one difficulty step harder";
		return `- ${a.count} more like problem ${a.like} (same kind of question, same skills, fresh numbers and setting), ${how}. ${left} of them still to pose.`;
	}).join("\n")}`);
	lines.push(`If the learner asks for more of something ("more like this", "harder ones", "two easier ones"), call extend_drill: it adds the problems to the set and the counter. Use it also when they ask to keep going after the last problem.`);
	return [lines.join("\n\n")];
}

// ─── per-turn prompt sections ────────────────────────────────────────────────

/** Sections for an Exam Practice Orchestrator's turn (empty otherwise). */
export function practiceSectionsFor(chatId: string): { sections: string[]; scope: PracticeScope | null } {
	try {
		const state = orchestrationStore.read();
		const scope = practiceScopeOf(chatId, state);
		if (!scope) return { sections: [], scope: null };
		const practice = practiceStore.read(scope.folderId);
		const today = localDay();
		const sections = [`# Your course\n\nYou are the Exam Practice Orchestrator in "${folderPath(scope.courseFolderId, scope.folderId)}". The course is "${scope.courseName}"; its orchestrator is the chat "${chatTitle(scope.courseOrchestratorChatId) ?? scope.courseOrchestratorChatId}". Today is ${today}. Course teaching sessions: ${courseSessionIds(scope).length} (course_evidence lists them).`,
			`# Practice state (refreshed every turn)\n\n${practiceStateText(practice, today)}`];
		const pending = pendingIpadHandIns(scope.folderId, practice);
		if (pending.length) sections.push(`# iPad hand-ins waiting to be marked\n\n${pending.map((p) => `- "${p.paper.title}" (paper id ${p.paper.id}), handed in ${new Date(p.submittedAt).toLocaleString()}`).join("\n")}\nMark with view_scan(paper_id) then record_paper_attempt(paper_id).`);
		const inbound = (state.messages ?? []).filter((m) => m.to === chatId && m.folderId !== scope.folderId).slice(-10);
		if (inbound.length) sections.push(`# Notes from the course orchestrator\n\n${inbound.map((n) => `- ${n.createdAt.slice(0, 10)}: ${n.text}`).join("\n")}`);
		return { sections, scope };
	} catch (error) {
		console.error("[practice] context unavailable:", error);
		return { sections: [], scope: null };
	}
}

/** For a course orchestrator: the exam-practice folders inside its course. */
export function courseSideSectionsFor(chatId: string): string[] {
	try {
		const state = orchestrationStore.read();
		const own = Object.entries(state.folders).find(([, c]) => c.orchestratorChatId === chatId && c.role !== "practice");
		if (!own) return [];
		const organization = stores.sourceOrganizationStore.read();
		const [courseId, config] = own;
		const name = organization.folders.find((f) => f.id === courseId)?.name ?? "";
		if (!isCourseFolder(config, name)) return [];
		const within = new Set(folderSubtree(courseId));
		const practice = Object.entries(state.folders).filter(([id, c]) => c.role === "practice" && c.orchestratorChatId && within.has(id) && folderLineage(organization, id).includes(courseId));
		if (!practice.length) return [];
		const today = localDay();
		const rows = practice.map(([id, c]) => {
			const s = practiceStore.read(id);
			const weakest = [...s.topics].sort((a, b) => a.score - b.score).slice(0, 5).map((t) => `${t.title} ${t.score}`).join(", ");
			return `- "${folderPath(courseId, id)}": Exam Practice Orchestrator chat "${chatTitle(c.orchestratorChatId!) ?? ""}" (session id ${c.orchestratorChatId})${s.exam?.date ? `; exam ${s.exam.date}` : ""}${weakest ? `; weakest topics: ${weakest}` : ""}`;
		});
		return [`# Exam practice in this course\n\nThe learner prepares for the exam with an Exam Practice Orchestrator (today ${today}):\n${rows.join("\n")}\nIt can ask you questions and send you notes (they appear in your notes inbox). Reply or hand it information with message_session (session = its id); it sees your notes from its next reply. When it reports a weak topic, consider proposing a reteach session.`];
	} catch (error) {
		console.error("[practice] course section unavailable:", error);
		return [];
	}
}
