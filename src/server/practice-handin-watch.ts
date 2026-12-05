/**
 * LOCAL PATCH (practice-orchestrator): the moment the learner taps "Hand in
 * paper" on the iPad, tell the Exam Practice orchestrator. The iPad plugin
 * marks data/practice/ipad-paper.json submitted after writing the hand-in;
 * this watcher sees that, and sends a turn into the folder's orchestrator
 * chat (shown in the chat, and the orchestrator starts marking).
 *
 * A hand-in is announced once: its key is kept in ipad-notified.json, and a
 * hand-in already followed by a recorded attempt is never announced.
 */
import fs from "node:fs";
import path from "node:path";
import { practiceStore, PRACTICE_DIR } from "../store/practice.ts";
import { orchestrationStore } from "../store/orchestration.ts";
import { IPAD_PAPER_FILE, readIpadHandIn } from "./practice-ipad.ts";

const NOTIFIED_FILE = () => path.join(/* turbopackIgnore: true */ PRACTICE_DIR, "ipad-notified.json");
const POLL_MS = 3000;

type Active = { folderId?: string; paperId?: string; title?: string; submittedAt?: string | null };

function readJson<T>(file: string): T | null {
	try { return JSON.parse(fs.readFileSync(file, "utf8")) as T; } catch { return null; }
}

function notified(): string[] { return readJson<string[]>(NOTIFIED_FILE()) ?? []; }
function remember(key: string): void {
	const keys = [...notified().filter((k) => k !== key), key].slice(-50);
	fs.mkdirSync(PRACTICE_DIR, { recursive: true });
	const tmp = `${NOTIFIED_FILE()}.${process.pid}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify(keys));
	fs.renameSync(tmp, NOTIFIED_FILE());
}

const clock = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); const h = Math.floor(s / 3600); return `${h ? `${h}:` : ""}${String(Math.floor((s % 3600) / 60)).padStart(h ? 2 : 1, "0")}:${String(s % 60).padStart(2, "0")}`; };

/** The hand-in to announce now, if any: { chatId, key, text }. */
export function pendingHandIn(): { chatId: string; key: string; text: string } | null {
	const active = readJson<Active>(IPAD_PAPER_FILE());
	if (!active?.folderId || !active.paperId || !active.submittedAt) return null;
	const key = `${active.paperId}@${active.submittedAt}`;
	if (notified().includes(key)) return null;
	const submitted = Date.parse(active.submittedAt);
	let state;
	try { state = practiceStore.read(active.folderId); } catch { return null; }
	if (state.attempts.some((a) => a.paperId === active.paperId && Date.parse(a.submittedAt) >= submitted)) return null;
	const chatId = orchestrationStore.read().folders[active.folderId]?.orchestratorChatId;
	if (!chatId) return null;
	const handIn = readIpadHandIn(active.folderId, active.paperId);
	if (!handIn) return null;
	const paper = state.papers.find((p) => p.id === active.paperId);
	const title = paper?.title ?? active.title ?? active.paperId;
	const pages = handIn.timeline.questions.reduce((s, q) => s + q.pages.length, 0);
	const answered = handIn.timeline.questions.filter((q) => q.pages.length || q.firstStrokeAt).length;
	const took = handIn.timeline.startedAt ? ` after ${clock(submitted - handIn.timeline.startedAt)}` : "";
	const at = new Date(submitted).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
	return {
		chatId, key,
		text: `📄 Handed in "${title}" on the iPad at ${at}${took}: ${pages} page${pages === 1 ? "" : "s"} of working, ${answered}/${paper?.questions.length ?? answered} questions attempted. Mark it now (view_scan and record_paper_attempt with paper_id ${active.paperId}).`,
	};
}

let started = false;
let busy = false;

/** Start polling (once per server). */
export function startHandInWatcher(): void {
	if (started) return;
	started = true;
	const tick = async () => {
		if (busy) return;
		busy = true;
		try {
			const due = pendingHandIn();
			if (!due) return;
			const { handleChatInput } = await import("./chat-handler.ts");
			const { isTurnRunning } = await import("./turn-liveness.ts");
			if (isTurnRunning(due.chatId)) return; // try again on the next tick
			remember(due.key);
			const res = await handleChatInput(due.chatId, { type: "text", text: due.text });
			if (!res.ok) console.error(`[practice] hand-in notice for ${due.chatId} refused: ${res.status}`);
			await res.arrayBuffer().catch(() => undefined);
		} catch (error) {
			console.error("[practice] hand-in watcher:", error);
		} finally { busy = false; }
	};
	setInterval(() => void tick(), POLL_MS).unref?.();
}
