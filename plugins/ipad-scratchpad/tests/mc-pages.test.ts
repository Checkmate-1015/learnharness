import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { paperUnits, questionAt, sheetOf, tintPrint, unitLabel } from "../pad/mc-sheet.ts";
import { ACTIVE_PAPER_FILE, paperImagePath, parseActivePaper, parseHandIn, parseSheets, writeHandIn } from "../src/paper.ts";

// LOCAL PATCH (mc-pages) tests: MC questions printed several to a page.

const png = (w: number, h: number) => {
	const b = Buffer.alloc(33);
	Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
	b.writeUInt32BE(13, 8); b.write("IHDR", 12, "ascii"); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
	return b.toString("base64");
};
const sheet = { id: "mc1", slots: [{ n: 1, top: 0, bottom: 400 }, { n: 2, top: 400, bottom: 900 }, { n: 3, top: 900, bottom: 1414 }] };
const handoff = {
	version: 1, folderId: "folder_a1", paperId: "paper_x9", title: "Mock", images: true,
	questions: [1, 2, 3, 4].map((n) => ({ n, text: `Q${n}`, marks: 2 })),
	sheets: [sheet],
};

describe("MC pages: the hand-off", () => {
	it("keeps valid MC pages and serves their images", () => {
		const paper = parseActivePaper(handoff)!;
		assert.deepEqual(paper.sheets, [sheet]);
		assert.match(paperImagePath("/d", paper, "mc1")!, /ipad-pages\/mc1\.png$/);
		assert.equal(paperImagePath("/d", paper, "mc2"), null);
		assert.equal(paperImagePath("/d", paper, "../x"), null);
	});
	it("drops malformed pages, and pages without LaTeX images", () => {
		const known = new Set([1, 2, 3, 4]);
		assert.deepEqual(parseSheets([{ id: "mc1", slots: [{ n: 9, top: 0, bottom: 10 }] }], known), [], "unknown question");
		assert.deepEqual(parseSheets([{ id: "x/1", slots: sheet.slots }], known), [], "bad id");
		assert.deepEqual(parseSheets([{ id: "mc1", slots: [{ n: 1, top: 0, bottom: 300 }, { n: 2, top: 350, bottom: 900 }] }], known), [], "gap between bands");
		assert.equal(parseSheets([sheet, { id: "mc2", slots: [{ n: 3, top: 0, bottom: 1414 }] }], known).length, 1, "a question on two pages");
		assert.equal(parseActivePaper({ ...handoff, images: false })!.sheets, undefined);
	});
	it("keeps the MC page tag on handed-in pages", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lhpad-mc-"));
		fs.writeFileSync(path.join(dir, "settings.json"), "{}");
		fs.mkdirSync(path.join(dir, "practice", "folder_a1", "papers", "paper_x9"), { recursive: true });
		fs.writeFileSync(path.join(dir, ACTIVE_PAPER_FILE), JSON.stringify(handoff));
		const paper = parseActivePaper(handoff)!;
		const handIn = parseHandIn({ key: paper.key, questions: [
			{ n: 1, pages: [{ data: png(1414, 2000), scale: 1.414, pageId: "pg1", sheet: "mc1" }, { data: png(1600, 400), scale: 1.6, pageId: "pg2", sheet: "nope" }],
				strokes: [{ page: "pg1", t0: 1, t1: 2, x0: 0, x1: 9, y0: 10, y1: 20 }] },
			{ n: 2, pages: [], strokes: [{ page: "pg1", t0: 3, t1: 4, x0: 0, x1: 9, y0: 500, y1: 520 }] },
		] }, paper);
		assert.equal(handIn.questions[0]!.pages[0]!.sheet, "mc1");
		assert.equal(handIn.questions[0]!.pages[1]!.sheet, undefined, "only the paper's own MC pages");
		writeHandIn(dir, paper, handIn);
		const timeline = JSON.parse(fs.readFileSync(path.join(dir, "practice", "folder_a1", "papers", "paper_x9", "ipad", "timeline.json"), "utf8"));
		assert.equal(timeline.questions[0].pages[0].sheet, "mc1");
		assert.equal(timeline.questions[1].strokes[0].page, "pg1");
	});
});

describe("MC pages: on the pad", () => {
	it("gives an MC page one tab, opened through its first question", () => {
		const units = paperUnits([1, 2, 3, 4].map((n) => ({ n })), [sheet]);
		assert.deepEqual(units, [{ index: 0, ns: [1, 2, 3] }, { index: 3, ns: [4] }]);
		assert.deepEqual(units.map((u) => unitLabel(u.ns)), ["Q1–3", "Q4"]);
		assert.equal(sheetOf([sheet], 2)?.id, "mc1");
		assert.equal(sheetOf([sheet], 4), undefined);
		assert.deepEqual(paperUnits([{ n: 1 }, { n: 2 }], undefined), [{ index: 0, ns: [1] }, { index: 1, ns: [2] }]);
	});
	it("counts writing toward the question beside it", () => {
		assert.equal(questionAt(sheet, 10), 1);
		assert.equal(questionAt(sheet, 399), 1);
		assert.equal(questionAt(sheet, 400), 2);
		assert.equal(questionAt(sheet, 1413), 3);
		assert.equal(questionAt(sheet, 1500), 3, "below the page");
		assert.equal(questionAt(sheet, -5), 1, "above the page");
	});
	it("recolors the print for dark mode: white to paper, black to ink", () => {
		const px = new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255]);
		tintPrint(px, "#1c1c1c", "#e6e6e6");
		assert.deepEqual([...px], [0x1c, 0x1c, 0x1c, 255, 0xe6, 0xe6, 0xe6, 255]);
	});
});
