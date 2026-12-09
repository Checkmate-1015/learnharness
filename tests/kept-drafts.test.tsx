/** LOCAL PATCH (kept-drafts): unsent text in message boxes survives switching
 * chats and restarts (a new SessionModel / remount stands in for both). */
import assert from "node:assert/strict";
import React from "react";
import { afterEach, beforeEach, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { dropKeptDraft, dropKeptDrafts, keepDraft, keptDraftKey, keptTextField, readKeptDraft } from "../lib/kept-drafts.ts";
import { SessionModel } from "../components/session-core.ts";
import { PracticeDock } from "../components/practice-dock.tsx";
import { useSideThread } from "../components/use-side-thread.ts";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { newAnswerResult, type LhMessage } from "../src/core/native-messages.ts";
import { buildAnswer } from "../src/core/question-core.ts";

class MemoryStorage {
	map = new Map<string, string>();
	get length() { return this.map.size; }
	key(i: number) { return [...this.map.keys()][i] ?? null; }
	getItem(k: string) { return this.map.get(k) ?? null; }
	setItem(k: string, v: string) { this.map.set(k, String(v)); }
	removeItem(k: string) { this.map.delete(k); }
	clear() { this.map.clear(); }
}
let store: MemoryStorage;
beforeEach(() => { store = new MemoryStorage(); Object.defineProperty(globalThis, "localStorage", { configurable: true, value: store }); });
afterEach(() => { dropKeptDrafts("lh.draft."); delete (globalThis as { localStorage?: unknown }).localStorage; });
const settle = () => Promise.resolve();

describe("the kept-drafts helper", () => {
	it("saves, reads back, and removes empty or dropped drafts", () => {
		const key = keptDraftKey("chat_a", "side", "t1");
		assert.equal(key, "lh.draft.chat_a.side.t1");
		keepDraft(key, "half a question");
		assert.equal(store.getItem(key), JSON.stringify("half a question"));
		assert.equal(readKeptDraft(key), "half a question");
		keepDraft(key, "   ");
		assert.equal(store.getItem(key), null, "an emptied box leaves nothing behind");
		keepDraft(key, "again"); dropKeptDraft(key);
		assert.equal(store.getItem(key), null);
	});
	it("drops by prefix, keeping what the caller keeps", async () => {
		keepDraft("lh.draft.c.q.one", { readingThinking: "a" });
		keepDraft("lh.draft.c.q.two", { readingThinking: "b" });
		keepDraft("lh.draft.other", "c");
		await settle();
		dropKeptDrafts("lh.draft.c.q.", (k) => k.endsWith(".two"));
		assert.deepEqual([...store.map.keys()].sort(), ["lh.draft.c.q.two", "lh.draft.other"]);
	});
	it("a kept text field starts from the saved text and saves each change", async () => {
		store.setItem("lh.draft.k", JSON.stringify("saved"));
		const draft = keptTextField({ thinking: "" }, "thinking", "lh.draft.k");
		assert.equal(draft.thinking, "saved");
		draft.thinking = "edited";
		await settle();
		assert.equal(store.getItem("lh.draft.k"), JSON.stringify("edited"));
	});
});

const question = {
	id: "question", role: "assistant", stopReason: "stop", timestamp: 0,
	usage: { input: 0, output: 0, total: 0, cacheReads: 0, cacheWrites: 0 },
	content: [{ type: "toolCall", id: "q1", name: "quiz", arguments: { question: "Q?", options: [{ label: "A" }, { label: "B" }], correctAnswer: "A", explanation: "A." } }],
} as unknown as LhMessage;
const offline = async () => { throw new TypeError("offline"); };

describe("question card drafts", () => {
	it("survive a new session model (switching back or restarting), Set selection included", async () => {
		const form = { selection: { selected: new Set([1]), otherSelected: false, dontKnow: false }, thinking: "because B", other: "", text: "", confidenceIndex: 3 };
		const first = new SessionModel({ chatId: "chat_q", initialMessages: [question], fetch: offline });
		first.saveQuestionDraft("q1", { form });
		first.saveQuestionDraft("q1", { readingThinking: "while reading" });
		await settle();
		const again = new SessionModel({ chatId: "chat_q", initialMessages: [question], fetch: offline });
		const restored = again.questionDraft("q1");
		assert.deepEqual(restored, { form, readingThinking: "while reading" });
		assert.ok(restored?.form?.selection.selected instanceof Set);
		assert.equal(new SessionModel({ chatId: "chat_other", initialMessages: [question], fetch: offline }).questionDraft("q1"), undefined, "never leaks into another chat");
	});
	it("are removed once the question is answered", async () => {
		const m = new SessionModel({ chatId: "chat_q", initialMessages: [question], fetch: offline });
		m.saveQuestionDraft("q1", { readingThinking: "while reading" });
		await settle();
		assert.ok(store.getItem("lh.draft.chat_q.q.q1"));
		const answer = buildAnswer({ id: "q1", kind: "quiz", question: "Q?", mode: "single-select", options: [], createdAt: "x" }, { dontKnow: true });
		m.adoptRecord([question, newAnswerResult("q1", "quiz", answer)]);
		await settle();
		assert.equal(store.getItem("lh.draft.chat_q.q.q1"), null);
		assert.equal(new SessionModel({ chatId: "chat_q", initialMessages: [], fetch: offline }).questionDraft("q1"), undefined);
	});
	it("a blank form is not saved", async () => {
		const m = new SessionModel({ chatId: "chat_q", initialMessages: [question], fetch: offline });
		m.saveQuestionDraft("q1", { form: { selection: { selected: new Set(), otherSelected: false, dontKnow: false }, thinking: " ", other: "", text: "", confidenceIndex: 3 } });
		await settle();
		assert.equal(store.getItem("lh.draft.chat_q.q.q1"), null);
	});
});

describe("plugin question and problem thinking", () => {
	it("survives a new session model", async () => {
		const problem = { problemId: "pp1" } as never;
		const m = new SessionModel({ chatId: "chat_p", initialMessages: [], fetch: offline });
		m.pluginProblemDraft(problem).thinking = "my working";
		const occurrence = { messageId: "m", contentIndex: 0, toolCallId: "c", toolName: "plugin_q" };
		const pq = m.pluginQuestionDraft({ occurrence } as never);
		pq.thinking = "why"; pq.readingThinking = "while reading";
		await settle();
		const again = new SessionModel({ chatId: "chat_p", initialMessages: [], fetch: offline });
		assert.equal(again.pluginProblemDraft(problem).thinking, "my working");
		assert.equal(again.pluginQuestionDraft({ occurrence } as never).thinking, "why");
		assert.equal(again.pluginQuestionDraft({ occurrence } as never).readingThinking, "while reading");
	});
});

describe("practice box", () => {
	it("shows the saved working for its own problem only", () => {
		store.setItem(keptDraftKey("practice", "p1"), JSON.stringify("half-done working"));
		const render = (id: string) => renderToStaticMarkup(<PracticeDock problemCallId={id} input={{ statement: "Integrate x" }} expanded onExpand={() => {}} onSubmit={() => {}} />);
		assert.match(render("p1"), /half-done working/);
		assert.doesNotMatch(render("p2"), /half-done working/);
	});
});

describe("side questions", () => {
	it("draftFor returns the saved draft for that chat's thread", () => {
		store.setItem(keptDraftKey("chat_s", "side", "side_t"), JSON.stringify("why is that?"));
		let seen: string[] = [];
		function Probe({ chatId }: { chatId: string }) { const s = useSideThread(chatId, []); seen.push(s.draftFor("side_t")); return null; }
		renderToStaticMarkup(<ServerEventsProvider><Probe chatId="chat_s" /></ServerEventsProvider>);
		renderToStaticMarkup(<ServerEventsProvider><Probe chatId="chat_other" /></ServerEventsProvider>);
		assert.deepEqual(seen, ["why is that?", ""]);
		seen = [];
	});
});
