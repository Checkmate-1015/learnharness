import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-practice-panel-"));
import { it } from "node:test";

// LOCAL PATCH (practice-orchestrator): exam countdown, ticking plan items,
// hand-in notices, textbook answer keys.

it("finds the exam start from the profile time or the notes", async () => {
	const { examStart } = await import("../src/core/practice.ts");
	assert.equal(examStart(undefined), null);
	assert.deepEqual(examStart({ date: "2026-12-14", time: "16:30" }), new Date(2026, 11, 14, 16, 30));
	assert.deepEqual(examStart({ date: "2026-12-14", notes: "Final Mon, 16:30–19:30 (3h)" }), new Date(2026, 11, 14, 16, 30));
	assert.deepEqual(examStart({ date: "2026-12-14" }), new Date(2026, 11, 14, 9, 0));
});

it("ticks a plan item through the practice API", async () => {
	const { practiceStore } = await import("../src/store/practice.ts");
	practiceStore.update("folder_t", (s) => { s.plan = [{ date: "2026-12-05", items: [{ id: "item_1", kind: "drill", title: "Defs", topicIds: [], minutes: 30, status: "todo" }] }]; });
	const { PATCH } = await import("../app/api/practice/[folder]/route.ts");
	const call = (body: unknown) => PATCH(new Request("http://x", { method: "PATCH", body: JSON.stringify(body) }), { params: Promise.resolve({ folder: "folder_t" }) });
	const ok = await call({ itemId: "item_1", status: "done" });
	assert.equal(ok.status, 200);
	assert.equal(practiceStore.read("folder_t").plan[0]!.items[0]!.status, "done");
	assert.equal((await call({ itemId: "nope", status: "done" })).status, 400);
	assert.equal((await call({ itemId: "item_1", status: "eaten" })).status, 400);
});

it("announces an iPad hand-in once, and not after it is marked", async () => {
	const { practiceStore, PRACTICE_DIR, paperDir } = await import("../src/store/practice.ts");
	const { orchestrationStore } = await import("../src/store/orchestration.ts");
	const { pendingHandIn } = await import("../src/server/practice-handin-watch.ts");
	const F = "folder_h", P = "paper_h";
	practiceStore.update(F, (s) => { s.papers = [{ id: P, title: "Paper 2", mode: "ipad", durationMinutes: 100, createdAt: "x", questions: [{ n: 1, text: "Q", marks: 10, solution: "S", topicIds: [] }, { n: 2, text: "Q", marks: 10, solution: "S", topicIds: [] }] } as never]; });
	const st = orchestrationStore.read();
	st.folders[F] = { orchestratorChatId: "chat_orch", role: "practice" } as never;
	orchestrationStore.write(st);
	assert.equal(pendingHandIn(), null, "no active paper");
	fs.mkdirSync(path.join(paperDir(F, P), "ipad"), { recursive: true });
	fs.writeFileSync(path.join(paperDir(F, P), "ipad", "timeline.json"), JSON.stringify({ version: 1, startedAt: Date.parse("2026-12-06T09:00:00Z"), submittedAt: 0, events: [], questions: [{ n: 1, seconds: 60, firstStrokeAt: 1, lastStrokeAt: 2, pages: [{ file: "q1-p1.png", pageId: "a", width: 1, height: 1, scale: 1 }], strokes: [] }] }));
	fs.writeFileSync(path.join(PRACTICE_DIR, "ipad-paper.json"), JSON.stringify({ folderId: F, paperId: P, title: "Paper 2", submittedAt: null }));
	assert.equal(pendingHandIn(), null, "not handed in yet");
	fs.writeFileSync(path.join(PRACTICE_DIR, "ipad-paper.json"), JSON.stringify({ folderId: F, paperId: P, title: "Paper 2", submittedAt: "2026-12-06T10:38:00Z" }));
	const due = pendingHandIn();
	assert.equal(due?.chatId, "chat_orch");
	assert.match(due!.text, /Handed in "Paper 2" on the iPad .* after 1:38:00: 1 page of working, 1\/2 questions attempted\. Mark it now .*paper_h/);
	practiceStore.update(F, (s) => { s.attempts.push({ id: "att", paperId: P, mode: "ipad", submittedAt: "2026-12-06T11:00:00Z", results: [], summary: "" }); });
	assert.equal(pendingHandIn(), null, "already marked");
});

it("lays out answer keys like a textbook", async () => {
	const { layoutSolution } = await import("../src/server/practice-latex.ts");
	const out = layoutSolution("(a) For every $x$ we have\n\n\\[ x = 1 \\quad [2] \\]\n\n(b) Hence done. [3]");
	assert.match(out, /\\begin\{solpart\}\{\(a\)\}/);
	assert.match(out, /x = 1\\tag\*\{.*\[2\]\} \\\]/);
	assert.match(out, /\\end\{solpart\}\n\n\\begin\{solpart\}\{\(b\)\}\n\nHence done\.\\solmarks\{3\}/);
});
