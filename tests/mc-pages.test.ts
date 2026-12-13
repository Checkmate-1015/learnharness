import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isMultipleChoice, SHEET_H, SHEET_W, type Attempt, type Paper } from "../src/core/practice.ts";
import { ipadPages, type IpadTimeline } from "../src/server/practice-ipad.ts";
import { compileTex, findPdflatex, markedTex } from "../src/server/practice-latex.ts";
import { composeSheet, planSheets, pngDimensions, SHEET_MAX_QUESTIONS, SHEET_MIN_SPACE } from "../src/server/practice-mc-sheets.ts";
import { markedHtml, type ScanPage } from "../src/server/practice-render.ts";

// LOCAL PATCH (mc-pages) tests: on the iPad, MC questions are printed several
// to a page that the learner writes on.

describe("which questions are MC", () => {
	it("goes by the tutor's tag, else by the options in the text", () => {
		assert.equal(isMultipleChoice({ text: "What happens?\n\n(A) Both rise\n\n(B) CPI rises\n\n(C) Neither\n\n(D) Both fall" }), true);
		assert.equal(isMultipleChoice({ text: "Which? (A) I only (B) I and III (C) II and IV (D) all" }), true);
		assert.equal(isMultipleChoice({ text: "Pick one.\nA. red\nB. green\nC. blue" }), true);
		assert.equal(isMultipleChoice({ text: "Explain what happens to (1) money supply, (2) bond prices." }), false);
		assert.equal(isMultipleChoice({ text: "(a) Find Y_n. (b) Find u. (c) Find G." }), false, "lettered parts are not options");
		assert.equal(isMultipleChoice({ text: "(A) x (B) y (C) z", mc: false }), false, "the tag wins");
		assert.equal(isMultipleChoice({ text: "Choose the best answer.", mc: true }), true);
	});
});

describe("packing MC questions onto pages", () => {
	const q = (n: number, mc: boolean, height = 300) => ({ n, mc, width: 1431, height });
	it("puts up to five consecutive MC questions on a page; other questions keep their own", () => {
		const plans = planSheets([q(1, true), q(2, true), q(3, true), q(4, true), q(5, true), q(6, true), q(7, true), q(8, false), q(9, true)]);
		assert.deepEqual(plans.map((p) => p.slots.map((s) => s.n)), [[1, 2, 3, 4, 5], [6, 7], [9]]);
		assert.deepEqual(plans.map((p) => p.id), ["mc1", "mc2", "mc3"]);
		assert.ok(plans.every((p) => p.slots.length <= SHEET_MAX_QUESTIONS));
	});
	it("fits fewer long questions on a page, each with rough space under it", () => {
		const plans = planSheets([1, 2, 3, 4].map((n) => q(n, true, 900)));
		assert.ok(plans.length > 1 && plans.every((p) => p.slots.length < 4));
		for (const p of plans) for (let i = 0; i < p.place.length - 1; i++) assert.ok(p.place[i + 1]!.y - (p.place[i]!.y + p.place[i]!.height) >= SHEET_MIN_SPACE - 0.01);
	});
	it("splits the whole page into bands, top to bottom, starting at each question", () => {
		for (const p of planSheets([1, 2, 3].map((n) => q(n, true)))) {
			assert.equal(p.slots[0]!.top, 0);
			assert.equal(p.slots.at(-1)!.bottom, SHEET_H);
			for (let i = 1; i < p.slots.length; i++) {
				assert.equal(p.slots[i]!.top, p.slots[i - 1]!.bottom);
				assert.equal(p.slots[i]!.top, Math.round(p.place[i]!.y));
			}
		}
	});
	it("draws the page the pad's shape", async () => {
		const { Resvg } = await import("@resvg/resvg-js");
		const qpng = Buffer.from(new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" width="1431" height="300"><rect width="1431" height="300" fill="#eee"/></svg>`).render().asPng());
		const plan = planSheets([q(1, true), q(2, true)])[0]!;
		const out = await composeSheet(plan, new Map([1, 2].map((n) => [n, { png: qpng, ...pngDimensions(qpng) }])));
		const size = pngDimensions(out);
		assert.ok(Math.abs(size.height / size.width - SHEET_H / SHEET_W) < 0.01);
	});
});

const paper = {
	id: "paper_t", title: "Mock", mode: "ipad", createdAt: "2026-12-13T00:00:00Z", durationMinutes: 30,
	questions: [
		{ n: 1, marks: 2, text: "Pick: (A) a (B) b (C) c", solution: "", topicIds: [] },
		{ n: 2, marks: 2, text: "Pick again: (A) a (B) b (C) c", solution: "", topicIds: [] },
		{ n: 3, marks: 6, text: "Explain the long answer.", solution: "", topicIds: [] },
	],
	sheets: [{ id: "mc1", slots: [{ n: 1, top: 0, bottom: 700 }, { n: 2, top: 700, bottom: SHEET_H }] }],
} as unknown as Paper;
const attempt: Pick<Attempt, "results" | "summary"> = {
	summary: "Good.",
	results: [
		{ n: 1, marks: 2, max: 2, mistakes: [], feedback: "Right: (B)." },
		{ n: 2, marks: 0, max: 2, mistakes: [{ type: "concept", note: "Circled (A)." }], feedback: "It is (C)." },
		{ n: 3, marks: 4, max: 6, mistakes: [], feedback: "Mostly there." },
	],
};

describe("marking an MC page", () => {
	it("hands the page in once, with every question's writing on it", () => {
		const timeline = { version: 1, key: "k", startedAt: 0, submittedAt: 1, events: [], questions: [
			{ n: 1, seconds: 30, firstStrokeAt: 1, lastStrokeAt: 2, pages: [{ file: "q1-p1.png", pageId: "pg1", width: 1414, height: 2000, scale: 1.414, sheet: "mc1" }], strokes: [{ page: "pg1", t0: 1, t1: 2, x0: 0, x1: 9, y0: 100, y1: 120, erased: false }] },
			{ n: 2, seconds: 20, firstStrokeAt: 3, lastStrokeAt: 4, pages: [], strokes: [{ page: "pg1", t0: 3, t1: 4, x0: 0, x1: 9, y0: 900, y1: 920, erased: false }] },
		] } as IpadTimeline;
		const pages = ipadPages({ dir: "/x", timeline });
		assert.equal(pages.length, 1);
		assert.equal(pages[0]!.page.sheet, "mc1");
		assert.equal(pages[0]!.strokes.length, 2);
	});

	it("shows the MC page once, then each question's feedback (backup layout)", () => {
		const page: ScanPage = { dataUrl: "data:image/png;base64,AAAA", width: 1414, height: 2000, n: 1, keep: 1 };
		const html = markedHtml(paper, "C", attempt, [page, { ...page, n: 3, keep: 0.4 }], [], [[1, 2]]);
		assert.match(html, /Questions 1–2<span class="got">2 \/ 4 marks/);
		assert.doesNotMatch(html, /Question 2</, "Q2 is on Q1's page, not its own");
		assert.doesNotMatch(html, /Pick again/, "the questions are printed on the page");
		const mc = html.slice(html.indexOf("Questions 1–2"), html.indexOf("Question 3"));
		assert.equal(mc.match(/class="work"/g)?.length, 1);
		assert.match(mc, /Q1: 2\/2[\s\S]*Q2: 0\/2/);
		assert.match(html.slice(html.indexOf("Question 3")), /Explain the long answer/);
	});

	it("does the same in the LaTeX layout", { skip: !findPdflatex() && "no pdflatex" }, async () => {
		const tex = markedTex(paper, "C", attempt, [], [], [[1, 2]]);
		assert.match(tex, /Questions 1--2/);
		assert.doesNotMatch(tex, /\\qhead\{2\}/);
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mc-"));
		try { assert.equal((await compileTex(tex)).subarray(0, 4).toString(), "%PDF"); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
	});
});
