import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Chat } from "../components/chat.tsx";
import { KeyboardShortcuts } from "../components/keyboard-shortcuts.tsx";
import { useInteractionLayers, type InteractionLayersController } from "../components/interaction-layers.tsx";
import { isDictationActive } from "../components/dictation-state.ts";
import { citationSourceHref } from "../components/citation-source.ts";
import { sideOpenMessage, splitStore, type SplitMessage } from "../components/split-window.ts";
import { FilePathDropZone } from "../components/file-path-drop-zone.tsx";
import { INSERT_CITATION_EVENT } from "../components/path-input.tsx";
import { readPathInput } from "../components/path-input-dom.ts";
import { serializeCitation, serializePlanNodeComment } from "../src/core/citations.ts";
import { quoteFilePath } from "../src/core/file-paths.ts";
import { kbdEventForAction } from "../src/core/keyboard.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { PluginActionContext, PluginFrontendModule } from "../src/core/plugins.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";
import { plannedQuestion } from "./helpers/split-fixtures.ts";

type Bridge = NonNullable<NonNullable<Window["lh"]>["split"]>;
type BridgeRole = Parameters<Parameters<Bridge["onRole"]>[0]>[0];

// The window's split store is a singleton that keeps the first bridge it
// sees, so the whole file shares one fake bridge and pushes each test's role
// through it before Chat mounts. Production code is untouched.
const sent: SplitMessage[] = [];
let pushRole: ((role: BridgeRole) => void) | undefined;
let deliver: ((message: SplitMessage) => void) | undefined;
const bridge: Bridge = {
	role: () => new Promise<BridgeRole>(() => {}),
	toggle() {},
	send: (message) => { sent.push(message); },
	onRole: (listener) => { pushRole = listener; return () => { pushRole = undefined; }; },
	onMessage: (listener) => { deliver = listener; return () => { deliver = undefined; }; },
};

const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const assistant = (id: string, content: unknown[], stopReason: "stop" | "toolUse"): LhMessage =>
	({ id, role: "assistant", api: "openai-completions", provider: "fixture", model: "fixture", timestamp: 1, stopReason, usage, content }) as LhMessage;
const lesson: LhMessage[] = [assistant("lesson", [{ type: "text", text: "A synthetic passage about roots." }], "stop")];
const questioned: LhMessage[] = [assistant("question", [
	{ type: "text", text: "A synthetic passage about roots." },
	{ type: "toolCall", id: "pending", name: "explain", arguments: { question: "Explain the result", correctAnswer: "Fixture" } },
], "toolUse")];
const toolResult = (toolCallId: string, toolName: string): LhMessage =>
	({ id: `r-${toolCallId}`, role: "toolResult", toolCallId, toolName, content: [{ type: "text", text: "ok" }], isError: false, timestamp: 1 }) as LhMessage;
// A practice session between problems: one posed and concluded, nothing active.
const practicePause: LhMessage[] = [
	assistant("pose", [{ type: "text", text: "Try this one." }, { type: "toolCall", id: "p1", name: "problem", arguments: { statement: "Factor x^2 - 1" } }], "toolUse"),
	toolResult("p1", "problem"),
	assistant("verdict", [{ type: "toolCall", id: "c1", name: "conclude", arguments: { verdict: "solved" } }], "toolUse"),
	toolResult("c1", "conclude"),
	assistant("done", [{ type: "text", text: "Well done." }], "stop"),
];

// A teach-phase check: probe concluded, then a nodeId-tagged check quiz,
// which waits behind its reveal with the reading-thinking field.
const teachCheck: LhMessage[] = [
	assistant("probe", [{ type: "toolCall", id: "pd", name: "probe_done", arguments: { summary: "Knows algebra" } }], "toolUse"),
	toolResult("pd", "probe_done"),
	assistant("teach", [
		{ type: "text", text: "A synthetic passage about roots." },
		{ type: "toolCall", id: "check", name: "quiz", arguments: { type: "check", nodeId: "roots", question: "Which is a root of x^2 - 1?", options: [{ label: "One", value: "one" }, { label: "Two", value: "two" }], correctAnswer: "one", explanation: "Fixture" } },
	], "toolUse"),
];

// Dictation's first real step is asking for the microphone. "deny" ends the
// run at once; "grant" hands over a fake stream and then never finishes the
// audio graph, so the run stays live (recording, no indicator needed).
let microphone: "deny" | "grant" = "deny";
let microphoneAsks = 0;
let trackStops = 0;
let microphoneAsked: Promise<void> = Promise.resolve();
let markAsked = () => {};
const fakeMicrophone = {
	getUserMedia: async () => {
		microphoneAsks += 1;
		markAsked();
		if (microphone === "deny") throw new DOMException("fixture", "NotAllowedError");
		return { getTracks: () => [{ stop: () => { trackStops += 1; } }] };
	},
};

// The turn's first applied event: an assistant message starts streaming.
const messageStart = { type: "message_start", message: { role: "assistant", api: "openai-completions", provider: "fixture", model: "fixture", timestamp: 2, stopReason: "stop", usage, content: [] } };

async function mountChat(role: BridgeRole, messages: LhMessage[], { kind, initiallyInFlight, stream, dropZone, plugin = { activate() {} }, plugins, shortcuts = false }: {
	kind?: "teach" | "practice";
	initiallyInFlight?: boolean;
	/** The running turn's stream body (initiallyInFlight). */
	stream?: ReadableStream<Uint8Array>;
	/** Inside the app's file drop zone, as AppShell renders a lesson. */
	dropZone?: boolean;
	/** The installed plugin (id "fixture"), and more by id. */
	plugin?: PluginFrontendModule;
	plugins?: Record<string, PluginFrontendModule>;
	/** With the app's keyboard dispatcher (KeyboardShortcuts), as AppShell mounts it. */
	shortcuts?: boolean;
} = {}) {
	const savedObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
	const savedNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
	const savedRect = Object.getOwnPropertyDescriptor(globalThis, "DOMRect");
	const restoreGlobals = () => {
		if (savedObserver) Object.defineProperty(globalThis, "ResizeObserver", savedObserver); else Reflect.deleteProperty(globalThis, "ResizeObserver");
		if (savedNavigator) Object.defineProperty(globalThis, "navigator", savedNavigator); else Reflect.deleteProperty(globalThis, "navigator");
		if (savedRect) Object.defineProperty(globalThis, "DOMRect", savedRect); else Reflect.deleteProperty(globalThis, "DOMRect");
	};
	Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	// The side-thread popover's fallback anchor when no composer is mounted.
	Object.defineProperty(globalThis, "DOMRect", { configurable: true, value: class { constructor(public x = 0, public y = 0, public width = 0, public height = 0) {} get left() { return this.x; } get top() { return this.y; } get right() { return this.x + this.width; } get bottom() { return this.y + this.height; } } });
	Object.defineProperty(globalThis, "navigator", { configurable: true, value: { ...globalThis.navigator, mediaDevices: fakeMicrophone } });
	microphone = "deny";
	microphoneAsks = 0;
	trackStops = 0;
	microphoneAsked = new Promise((resolve) => { markAsked = resolve; });
	const requests: { url: string; method: string }[] = [];
	const filePaths = new Map<File, string>();
	let controller: InteractionLayersController | undefined;
	function Keyboard() { controller = useInteractionLayers(); return <KeyboardShortcuts />; }
	const lessonView = <Chat chatId="one" title="Split lesson" kind={kind} initialMessages={messages} initiallyInFlight={initiallyInFlight} />;
	const chat = shortcuts ? <><Keyboard />{lessonView}</> : lessonView;
	const fixture = await mountPluginChrome(plugin, dropZone ? <FilePathDropZone>{chat}</FilePathDropZone> : chat, {
		pathname: "/chat/one",
		plugins,
		prepareDom(dom) {
			const prototype = dom.window.HTMLElement.prototype;
			const saved = [
				[dom.window, "location"], [dom.window, "localStorage"], [dom.window, "lh"], [prototype, "getAnimations"], [prototype, "animate"], [prototype, "offsetWidth"],
			].map(([object, key]) => ({ object: object as object, key: key as string, descriptor: Object.getOwnPropertyDescriptor(object, key as string) }));
			const values = new Map<string, string>();
			Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/chat/one") });
			Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) } });
			Object.defineProperty(dom.window, "lh", { configurable: true, value: { split: bridge, getPathForFile: (file: File) => filePaths.get(file) ?? "" } });
			Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
			// The dock's fold/reveal morphs: an already-finished animation.
			Object.defineProperty(prototype, "animate", { configurable: true, value: () => ({ playState: "finished", currentTime: null, effect: null, finished: Promise.resolve(), cancel() {}, finish() {} }) });
			Object.defineProperty(prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
			splitStore();
			assert.ok(pushRole, "the store listens to the bridge");
			pushRole(role);
			assert.equal(splitStore().role(), role);
			return () => { for (const { object, key, descriptor } of saved) { if (descriptor) Object.defineProperty(object, key, descriptor); else Reflect.deleteProperty(object, key); } };
		},
		fetch: async (input, init) => {
			const url = String(input);
			requests.push({ url, method: init?.method ?? "GET" });
			if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
			if (url === "/api/settings") return Response.json({ settings: null, dictationEngine: "deepgram" });
			if (url === "/api/stt/token") return Response.json({ token: "fixture-token" });
			if (url === "/api/chats/one") return Response.json({ id: "one", messages });
			if (url === "/api/chats/one/side-chats") return Response.json({ threads: [] });
			if (url === "/api/jobs?chatId=one") return Response.json({ jobs: [], turnInFlight: false });
			if (url === "/api/chats/one/stream" && stream) return new Response(stream);
			assert.fail(`Unexpected fixture request: ${url}`);
		},
	}).catch((error: unknown) => { restoreGlobals(); throw error; });
	return {
		...fixture,
		// Booleans, not elements: a failing assertion must not inspect a linkedom node.
		has: (testid: string) => fixture.document.querySelector(`[data-testid="${testid}"]`) !== null,
		/** Mounted, but inside a subtree that is hidden, inert and out of the accessibility tree. */
		hiddenInert: (testid: string) => fixture.document.querySelector(`[data-testid="${testid}"]`)?.closest('[hidden][inert][aria-hidden="true"]') != null,
		/** Inside any hidden, inert or aria-hidden ancestor at all. */
		concealed: (testid: string) => fixture.document.querySelector(`[data-testid="${testid}"]`)?.closest('[hidden], [inert], [aria-hidden="true"]') != null,
		field: (testid: string) => fixture.document.querySelector<HTMLElement>(`[data-testid="${testid}"] [data-file-path-input]`),
		async type(testid: string, value: string) {
			const editor = fixture.document.querySelector<HTMLElement>(`[data-testid="${testid}"] [data-file-path-input]`);
			assert.ok(editor, `${testid} is mounted`);
			await act(async () => { editor.textContent = value; editor.dispatchEvent(new window.Event("input", { bubbles: true })); });
		},
		spacerHeight: () => fixture.document.querySelector<HTMLElement>('[data-testid="dock-spacer"]')?.style.height,
		async message(message: SplitMessage) {
			assert.ok(deliver, "the store relays the bridge's messages");
			await act(async () => { deliver!(message); });
		},
		composerValue: () => { const field = fixture.document.querySelector<HTMLElement>('[data-testid="composer"] [data-file-path-input]'); return field ? readPathInput(field) : null; },
		composerLabels: () => Array.from(fixture.document.querySelectorAll<HTMLElement>('[data-testid="composer"] button[aria-label]'), (button) => button.getAttribute("aria-label")!),
		/** Drop local files (name and backing path) on the lesson, as the OS does. */
		async drop(files: Array<[name: string, path: string]>) {
			const list = files.map(([name, path]) => { const file = new File(["synthetic"], name); filePaths.set(file, path); return file; });
			const dataTransfer = {
				types: ["Files"], dropEffect: "none",
				files: Object.assign([...list], { item: (index: number) => list[index] ?? null }),
				items: list.map((file) => ({ kind: "file", type: "", getAsFile: () => file, webkitGetAsEntry: () => ({ isDirectory: false, isFile: true }) })),
			};
			const target = fixture.document.querySelector("[data-session-surface]");
			assert.ok(target, "the lesson is inside the drop zone");
			await act(async () => { target.dispatchEvent(Object.assign(new window.Event("drop", { bubbles: true, cancelable: true }), { dataTransfer })); });
		},
		sideButtons: () => Array.from(fixture.document.querySelectorAll<HTMLElement>('[data-testid="side-conversation-button"]')),
		posts: () => requests.filter((request) => request.method === "POST").map((request) => request.url),
		async shortcut(action: Parameters<typeof kbdEventForAction>[0] | "abort-turn" | "cycle-fields") {
			const name = action === "abort-turn" || action === "cycle-fields" ? `lh:kbd-${action}` : kbdEventForAction(action);
			await act(async () => { window.dispatchEvent(new window.CustomEvent(name)); });
		},
		/** A mod+shift chord on the page, as a key press reaches the keyboard dispatcher. */
		async chord(letter: string) {
			assert.ok(controller, "mounted with shortcuts");
			await act(async () => {
				const key = new window.Event("keydown", { bubbles: true, cancelable: true });
				Object.assign(key, { key: letter, code: `Key${letter.toUpperCase()}`, metaKey: true, shiftKey: true });
				controller!.captureKeyDown(key as KeyboardEvent);
				fixture.document.body.dispatchEvent(key);
			});
		},
		async enterOnBody() {
			await act(async () => {
				const key = new window.Event("keydown", { bubbles: true, cancelable: true });
				Object.assign(key, { key: "Enter" });
				fixture.document.body.dispatchEvent(key);
			});
		},
		async close() {
			await fixture.close();
			restoreGlobals();
		},
	};
}

describe("conversation window while split", () => {
	it("keeps the dock mounted but hidden and inert, with no side thread and a 24px tail", async () => {
		const chat = await mountChat("conversation", questioned);
		try {
			assert.ok(chat.document.body.textContent?.includes("A synthetic passage about roots."), "the transcript is shown");
			assert.equal(chat.hiddenInert("question-dock"), true);
			assert.equal(chat.document.activeElement?.closest('[data-testid="question-dock"]') != null, false, "the hidden dock takes no focus");
			assert.equal(chat.has("side-thread-panel"), false);
			assert.equal(chat.has("side-thread-popover"), false);
			assert.equal(chat.spacerHeight(), "24px");
			assert.ok(chat.sideButtons().length > 0, "side-conversation buttons stay");
		} finally { await chat.close(); }
	});

	it("keeps the composer mounted but hidden and inert with nothing pending", async () => {
		const chat = await mountChat("conversation", lesson);
		try {
			assert.equal(chat.hiddenInert("composer"), true);
			assert.equal(chat.spacerHeight(), "24px");
		} finally { await chat.close(); }
	});

	it("a side-conversation button forwards the request instead of opening a thread here", async () => {
		const chat = await mountChat("conversation", lesson);
		try {
			sent.length = 0;
			const [button] = chat.sideButtons();
			assert.ok(button, "the passage has a side-question button");
			await chat.click(button);
			assert.deepEqual(sent, [{ type: "side-open", chatId: "one", sourceMessageId: button.getAttribute("data-side-segment-id") }]);
			assert.equal(chat.has("side-thread-popover"), false);
			assert.equal(chat.has("side-thread-panel"), false);
		} finally { await chat.close(); }
	});

	it("keeps the scroll-down button, shown once the learner leaves the bottom", async () => {
		const chat = await mountChat("conversation", lesson);
		try {
			// The lone button is a direct child of the column; the dock's own
			// button stays inside the hidden dock.
			const shown = () => chat.document.querySelector('[role="log"] > button') !== null;
			assert.equal(shown(), false, "hidden at the bottom");
			const scroller = chat.document.querySelector<HTMLElement>('[role="log"] > div[style*="scrollbar-gutter"]');
			assert.ok(scroller, "the transcript scroller");
			await act(async () => {
				for (const top of [100, 40]) {
					scroller.scrollTop = top;
					scroller.dispatchEvent(new window.Event("scroll"));
					await new Promise((resolve) => setTimeout(resolve, 5));
				}
			});
			assert.equal(shown(), true, "scrolling up shows it");
		} finally { await chat.close(); }
	});

	it("ending the split shows the dock again with the question still pending", async () => {
		const chat = await mountChat("conversation", questioned);
		try {
			assert.equal(chat.hiddenInert("question-dock"), true);
			await act(async () => { pushRole!("none"); });
			assert.equal(chat.has("question-dock"), true);
			assert.equal(chat.concealed("question-dock"), false);
			assert.notEqual(chat.spacerHeight(), "24px");
		} finally { await chat.close(); }
	});

	it("drafts typed before the split are still there when it ends", async () => {
		const chat = await mountChat("none", teachCheck);
		try {
			await chat.click(chat.document.querySelector<HTMLElement>('[data-testid="teach-check-reveal"]')!);
			await chat.type("reading-thinking-field", "reading draft");
			await chat.type("thinking-field", "question draft");
			await act(async () => { pushRole!("conversation"); });
			assert.equal(chat.hiddenInert("reading-thinking-field"), true);
			assert.equal(chat.hiddenInert("thinking-field"), true);
			await act(async () => { pushRole!("none"); });
			assert.equal(chat.concealed("thinking-field"), false);
			assert.equal(chat.field("reading-thinking-field")?.textContent, "reading draft");
			assert.equal(chat.field("thinking-field")?.textContent, "question draft");
		} finally { await chat.close(); }
	});

	it("a thread left open before the split is hidden during it and back after it", async () => {
		const chat = await mountChat("none", questioned);
		try {
			const [button] = chat.sideButtons();
			assert.ok(button, "the passage has a side-question button");
			await chat.click(button);
			assert.equal(chat.has("side-thread-popover"), true);
			await act(async () => { pushRole!("conversation"); });
			assert.equal(chat.has("side-thread-popover"), false);
			await act(async () => { pushRole!("none"); });
			assert.equal(chat.has("side-thread-popover"), true);
		} finally { await chat.close(); }
	});
});

// Decision 19: a plugin that feeds an answer (a registered submission
// interceptor, as Drawing Pad's Draw) sends it from the dock window, so its
// button leaves the conversation window while split. Others stay (as Split
// Screen's "End split").
describe("conversation window: plugin top-bar buttons", () => {
	const placed = (id: string, name: string, feedsAnswers: boolean): PluginFrontendModule => ({ activate(ctx) {
		ctx.registerAction({ id, name, run() {} });
		ctx.placeAction({ id, actionId: id, location: "top-bar", sessions: ["teaching"] });
		if (feedsAnswers) ctx.registerSubmissionInterceptor({ id: "drawing", intercept() {} });
	} });
	const plugins = { plugin: placed("draw", "Draw", true), plugins: { plain: placed("end", "End split", false) } };
	const shown = (chat: Awaited<ReturnType<typeof mountChat>>, key: string) => chat.document.querySelector(`[data-plugin-action="${key}"]`) !== null;

	it("hides the button of a plugin with a submission interceptor and keeps the others (conversation)", async () => {
		const chat = await mountChat("conversation", lesson, plugins);
		try {
			await chat.resize(2400);
			assert.equal(shown(chat, "plain/end"), true, "a plugin with no interceptor keeps its button");
			assert.equal(shown(chat, "fixture/draw"), false, "the answer-feeding plugin's button is hidden");
			assert.equal(chat.document.body.textContent?.includes("Draw"), false, "nor folded into the overflow menu");
			await act(async () => { pushRole!("none"); });
			assert.equal(shown(chat, "fixture/draw"), true, "back when the split ends");
		} finally { await chat.close(); }
	});

	it("shows both buttons unsplit (none)", async () => {
		const chat = await mountChat("none", lesson, plugins);
		try {
			await chat.resize(2400);
			assert.equal(shown(chat, "fixture/draw"), true);
			assert.equal(shown(chat, "plain/end"), true);
		} finally { await chat.close(); }
	});
});

// Decision 21: the same rule for the keyboard. While split, a plugin that
// feeds an answer keeps its action shortcuts in the dock window.
describe("conversation window: plugin action shortcuts", () => {
	const runs: string[] = [];
	const shortcut = (id: string, letter: string, feedsAnswers: boolean): PluginFrontendModule => ({ activate(ctx) {
		ctx.registerAction({ id, name: id, shortcut: { scope: { sessions: ["teaching"] }, defaultBinding: `mod+shift+${letter}` }, run(context: PluginActionContext) {
			if (context.surface === "session") runs.push(`${id}:${context.placement}:${context.sessionId}`);
		} });
		if (feedsAnswers) ctx.registerSubmissionInterceptor({ id: "drawing", intercept() {} });
	} });
	const plugins = { plugin: shortcut("draw", "d", true), plugins: { plain: shortcut("plain", "l", false) }, shortcuts: true };

	it("an interceptor plugin's shortcut does nothing, another plugin's runs (conversation)", async () => {
		const chat = await mountChat("conversation", lesson, plugins);
		try {
			runs.length = 0;
			await chat.chord("d");
			await chat.chord("l");
			assert.deepEqual(runs, ["plain:keyboard:one"]);
		} finally { await chat.close(); }
	});

	it("both run unsplit (none)", async () => {
		const chat = await mountChat("none", lesson, plugins);
		try {
			runs.length = 0;
			await chat.chord("d");
			await chat.chord("l");
			assert.deepEqual(runs, ["draw:keyboard:one", "plain:keyboard:one"]);
		} finally { await chat.close(); }
	});
});

describe("conversation window: file drops go to the dock window", () => {
	it("one insert-path per dropped file, and nothing lands in the hidden dock", async () => {
		const chat = await mountChat("conversation", lesson, { dropZone: true });
		try {
			sent.length = 0;
			await chat.drop([["notes.pdf", "/Users/me/notes.pdf"], ["slides.pdf", "/Users/me/course slides.pdf"]]);
			assert.deepEqual(sent, [
				{ type: "insert-path", chatId: "one", path: "/Users/me/notes.pdf" },
				{ type: "insert-path", chatId: "one", path: "/Users/me/course slides.pdf" },
			]);
			assert.equal(chat.composerValue(), "");
		} finally { await chat.close(); }
	});
});

// A passage the learner clicked in the dock window ("Show in the lesson", a
// citation chip): shown here, the dock window only asks.
describe("conversation window: show-passage from the dock window", () => {
	const citation = (chatId: string) => ({ version: 1 as const, chatId, messageId: "lesson", text: "roots", start: 26, end: 31, prefix: "passage about ", suffix: "." });
	it("a passage of this lesson is revealed in the transcript", async () => {
		const highlights = new Map<string, unknown>();
		const savedCss = Object.getOwnPropertyDescriptor(globalThis, "CSS");
		const savedHighlight = Object.getOwnPropertyDescriptor(globalThis, "Highlight");
		Object.defineProperty(globalThis, "CSS", { configurable: true, value: { highlights } });
		Object.defineProperty(globalThis, "Highlight", { configurable: true, value: class { constructor(public range: Range) {} } });
		const chat = await mountChat("conversation", lesson);
		// linkedom's Range cannot be positioned: a minimal one that can, and
		// reads its text back, for the reveal's resolved range.
		Object.defineProperty(chat.document, "createRange", { configurable: true, value: () => {
			const range = {
				startContainer: null as Node | null, startOffset: 0, endContainer: null as Node | null, endOffset: 0,
				setStart(node: Node, offset: number) { range.startContainer = node; range.startOffset = offset; },
				setEnd(node: Node, offset: number) { range.endContainer = node; range.endOffset = offset; },
				getBoundingClientRect: () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }),
				getClientRects: () => [],
				toString: () => range.startContainer === range.endContainer ? (range.startContainer?.textContent ?? "").slice(range.startOffset, range.endOffset) : "",
			};
			return range;
		} });
		const prototype = chat.document.defaultView!.HTMLElement.prototype;
		const savedScrollTo = Object.getOwnPropertyDescriptor(prototype, "scrollTo");
		const scrolled: Element[] = [];
		Object.defineProperty(prototype, "scrollTo", { configurable: true, value(this: Element) { scrolled.push(this); } });
		try {
			await chat.message({ type: "show-passage", chatId: "one", link: serializeCitation(citation("one")) });
			// The reveal pulses the cited words (its first step is a 0ms timer).
			await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
			const pulse = highlights.get("lh-citation") as { range: Range } | undefined;
			assert.ok(pulse, "the cited words are highlighted");
			assert.equal(pulse.range.toString(), "roots");
			assert.ok(scrolled.some((element) => element.matches('[role="log"] > div')), "the transcript scrolls to them");
			assert.deepEqual(chat.navigations, []);
		} finally {
			if (savedScrollTo) Object.defineProperty(prototype, "scrollTo", savedScrollTo); else Reflect.deleteProperty(prototype, "scrollTo");
			await chat.close();
			if (savedCss) Object.defineProperty(globalThis, "CSS", savedCss); else Reflect.deleteProperty(globalThis, "CSS");
			if (savedHighlight) Object.defineProperty(globalThis, "Highlight", savedHighlight); else Reflect.deleteProperty(globalThis, "Highlight");
		}
	});

	it("a passage of another lesson opens that lesson at the passage", async () => {
		const chat = await mountChat("conversation", lesson);
		try {
			await chat.message({ type: "show-passage", chatId: "two", link: serializeCitation(citation("two")) });
			assert.deepEqual(chat.navigations, [citationSourceHref(citation("two"))]);
		} finally { await chat.close(); }
	});

	it("a message whose chat id is not its citation's is dropped", async () => {
		const chat = await mountChat("conversation", lesson);
		try {
			await chat.message({ type: "show-passage", chatId: "one", link: serializeCitation(citation("two")) });
			assert.deepEqual(chat.navigations, []);
		} finally { await chat.close(); }
	});
});

describe("unsplit window", () => {
	it("a dropped file goes into this window's message box and nothing is sent", async () => {
		const chat = await mountChat("none", lesson, { dropZone: true });
		try {
			sent.length = 0;
			await chat.drop([["notes.pdf", "/Users/me/notes.pdf"]]);
			assert.deepEqual(sent, []);
			assert.equal(chat.composerValue(), quoteFilePath("/Users/me/notes.pdf"));
		} finally { await chat.close(); }
	});

	it("chips in the message box keep their edit controls", async () => {
		const chat = await mountChat("none", lesson);
		try {
			const field = chat.field("composer");
			assert.ok(field, "the composer's field");
			for (const link of [
				serializeCitation({ version: 1, chatId: "one", messageId: "lesson", text: "roots", start: 26, end: 31, prefix: "passage about ", suffix: "." }),
				serializePlanNodeComment({ version: 1, kind: "plan-node", chatId: "one", messageId: "lesson", nodeId: "roots", title: "Roots" }),
			]) await act(async () => { field.dispatchEvent(new window.CustomEvent(INSERT_CITATION_EVENT, { detail: { link } })); });
			const labels = chat.composerLabels();
			assert.ok(labels.includes("Add comment to citation"), "the citation chip's pencil");
			assert.ok(labels.includes("Add comment to plan node"), "the plan-step chip's pencil");
			assert.ok(labels.some((label) => label.startsWith("Edit comment on plan node Roots")), "the plan-step chip edits");
		} finally { await chat.close(); }
	});

	it("a streaming reply shows no extra status line here", async () => {
		const encoder = new TextEncoder();
		let controller!: ReadableStreamDefaultController<Uint8Array>;
		const stream = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
		const chat = await mountChat("none", lesson, { initiallyInFlight: true, stream });
		try {
			controller.enqueue(encoder.encode(`data: ${JSON.stringify(messageStart)}\n\n`));
			await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
			assert.equal(chat.document.body.textContent?.includes("THINKING…"), false, "the stream has begun");
			assert.equal(chat.document.body.textContent?.includes("Tutor is replying…"), false);
		} finally { await chat.close(); }
	});

	it("shows the plan diagram beside a pending question", async () => {
		// The dock window leaves it out for this same record (chat-split-dock).
		const chat = await mountChat("none", plannedQuestion);
		try {
			assert.equal(chat.has("question-dock"), true, "the question is pending");
			assert.equal(chat.has("plan-marginalia"), true);
		} finally { await chat.close(); }
	});

	it("keeps today's height cap on the question area", async () => {
		const chat = await mountChat("none", questioned);
		try {
			const area = chat.document.querySelector<HTMLElement>('[data-testid="question-dock"] [data-dock-scroll-area]');
			assert.ok(area, "the question area");
			assert.ok(area.className.includes("max-h-[var(--dock-max-h,55dvh)]"), "the area is capped");
			// The viewport's parent is the width container, whose parent is the block.
			const block = area.closest<HTMLElement>("[data-dock-viewport]")?.parentElement?.parentElement;
			assert.ok(block, "the dock's block");
			assert.equal(/--dock-max-h:\s*none/.test(block.getAttribute("style") ?? ""), false, "the overlay does not lift the cap at rest");
			assert.equal(chat.document.querySelector("[data-dock-layout]"), null, "the overlay layout");
		} finally { await chat.close(); }
	});

	it("keeps the composer in its dock", async () => {
		const chat = await mountChat("none", lesson);
		try {
			assert.equal(chat.has("composer"), true, "the dock is never missing from both windows");
			assert.equal(chat.concealed("composer"), false, "no hidden or inert wrapper unsplit");
		} finally { await chat.close(); }
	});

	it("keeps the pending question in its dock", async () => {
		const chat = await mountChat("none", questioned);
		try {
			assert.equal(chat.has("question-dock"), true);
			assert.equal(chat.concealed("question-dock"), false, "no hidden or inert wrapper unsplit");
		} finally { await chat.close(); }
	});

	it("opens a side thread locally and sends nothing", async () => {
		const chat = await mountChat("none", lesson);
		try {
			sent.length = 0;
			const [button] = chat.sideButtons();
			assert.ok(button, "the passage has a side-question button");
			await chat.click(button);
			assert.deepEqual(sent, []);
			assert.equal(chat.has("side-thread-popover"), true);
		} finally { await chat.close(); }
	});
});

// Design call: "Shortcuts that focus or act on the dock do nothing in the
// conversation window while split." Each case also runs unsplit, where the
// shortcut must keep working exactly as before.
describe("dock shortcuts", () => {
	const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

	for (const [role, live] of [["conversation", false], ["none", true]] as const) {
		it(`mod+D ${live ? "starts" : "does not start"} dictation (${role})`, async () => {
			const chat = await mountChat(role, lesson);
			try {
				// A run claims the window's capture synchronously, before its
				// first await: read the claim in the same tick as the shortcut.
				let claimed = false;
				await act(async () => {
					window.dispatchEvent(new window.CustomEvent(kbdEventForAction("toggle-dictation")));
					claimed = isDictationActive();
				});
				assert.equal(claimed, live);
				if (live) await microphoneAsked;
				assert.equal(microphoneAsks, live ? 1 : 0);
			} finally { await chat.close(); }
		});

		it(`mod+J ${live ? "opens" : "does nothing with"} the question's side thread (${role})`, async () => {
			const chat = await mountChat(role, questioned);
			try {
				sent.length = 0;
				await chat.shortcut("toggle-question-thread");
				assert.deepEqual(sent, []);
				assert.equal(chat.has("side-thread-popover"), live);
			} finally { await chat.close(); }
		});

		it(`Esc ${live ? "opens" : "opens no"} discard confirm for the pending question (${role})`, async () => {
			const chat = await mountChat(role, questioned);
			try {
				await chat.shortcut("abort-turn");
				assert.equal(chat.has("abort-turn-dialog"), live);
			} finally { await chat.close(); }
		});

		it(`Enter during a practice pause ${live ? "sends" : "does not send"} the next-problem signal (${role})`, async () => {
			const chat = await mountChat(role, practicePause, { kind: "practice" });
			try {
				await chat.enterOnBody();
				await settle();
				assert.equal(chat.posts().includes("/api/chat"), live);
			} finally { await chat.close(); }
		});

		it(`Tab ${live ? "focuses the question's field" : "finds no dock field to focus"} (${role})`, async () => {
			const chat = await mountChat(role, questioned);
			try {
				await chat.shortcut("cycle-fields");
				const focused = chat.document.activeElement;
				assert.equal(focused?.closest('[data-testid="question-dock"]') != null, live);
			} finally { await chat.close(); }
		});
	}
});

describe("dictation when the split starts", () => {
	it("a live run is finished, releasing the microphone", async () => {
		const savedAudio = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
		// The capture graph never finishes loading, so the run stays live.
		Object.defineProperty(globalThis, "AudioContext", { configurable: true, value: class { state = "running"; audioWorklet = { addModule: () => new Promise(() => {}) }; } });
		const chat = await mountChat("none", lesson);
		try {
			microphone = "grant";
			await chat.shortcut("toggle-dictation");
			await microphoneAsked;
			await act(async () => {});
			assert.equal(isDictationActive(), true, "recording");
			await act(async () => { pushRole!("conversation"); });
			assert.equal(trackStops, 1, "the microphone is released");
			assert.equal(isDictationActive(), false);
			assert.equal(chat.document.activeElement?.closest('[data-testid="composer"]') != null, false, "the hidden composer takes no focus at the run's end");
		} finally {
			await chat.close();
			if (savedAudio) Object.defineProperty(globalThis, "AudioContext", savedAudio); else Reflect.deleteProperty(globalThis, "AudioContext");
		}
	});
});

describe("sideOpenMessage", () => {
	it("sideOpenMessage keeps the passage and source and drops the anchor", () => {
		const passage = { text: "the roots", sourceMessageId: "m1", selector: { start: 2, end: 11, prefix: "a ", suffix: "." } };
		const message = sideOpenMessage("c1", { anchor: { kind: "composer" }, sourceMessageId: "m1", questionCallId: "call_1", passage });
		assert.deepEqual(message, { type: "side-open", chatId: "c1", sourceMessageId: "m1", questionCallId: "call_1", passage });
		assert.equal("anchor" in message, false);
		assert.deepEqual(sideOpenMessage("c1", { anchor: { kind: "composer" } }), { type: "side-open", chatId: "c1" });
	});
});
