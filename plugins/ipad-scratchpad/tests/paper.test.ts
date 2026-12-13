import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { ACTIVE_PAPER_FILE, findDataDir, paperImagePath, parseActivePaper, parseHandIn, publicPaper, readActivePaper, writeHandIn } from "../src/paper.ts";

const png = (w: number, h: number) => {
	const b = Buffer.alloc(33);
	Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
	b.writeUInt32BE(13, 8); b.write("IHDR", 12, "ascii"); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
	return b.toString("base64");
};
const jpeg = (w: number, h: number) => {
	const sof = Buffer.alloc(11);
	sof[0] = 0xff; sof[1] = 0xc0; sof.writeUInt16BE(9, 2);
	sof[4] = 8; sof.writeUInt16BE(h, 5); sof.writeUInt16BE(w, 7); sof[9] = 3; sof[10] = 1;
	return Buffer.concat([Buffer.from([0xff, 0xd8]), sof, Buffer.from([0xff, 0xd9])]).toString("base64");
};
const handoff = { version: 1, folderId: "folder_a1", paperId: "paper_x9", title: "Mock 1", course: "MATH 2024", durationMinutes: 60,
	questions: [{ n: 1, text: "Find $x$.", marks: 4, solution: "SECRET" }, { n: 2, text: "Prove it.", marks: 6 }] };

function sandbox() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lhpad-paper-"));
	fs.writeFileSync(path.join(dir, "settings.json"), "{}"); fs.mkdirSync(path.join(dir, "chats"));
	fs.mkdirSync(path.join(dir, "practice", "folder_a1", "papers", "paper_x9"), { recursive: true });
	fs.writeFileSync(path.join(dir, ACTIVE_PAPER_FILE), JSON.stringify(handoff));
	fs.mkdirSync(path.join(dir, "plugins", "ipad-scratchpad", "data"), { recursive: true });
	return dir;
}

describe("exam paper hand-off", () => {
	it("reads the paper without solutions and refuses bad ids", () => {
		const paper = parseActivePaper(handoff)!;
		assert.equal(paper.key, "folder_a1/paper_x9");
		assert.equal(JSON.stringify(publicPaper(paper)).includes("SECRET"), false);
		assert.equal(parseActivePaper({ ...handoff, folderId: "../etc" }), null);
		assert.equal(parseActivePaper({ ...handoff, questions: [] }), null);
	});
	it("finds the data folder above the plugin's own", () => {
		const dir = sandbox();
		assert.equal(findDataDir(path.join(dir, "plugins", "ipad-scratchpad", "data"), {} as NodeJS.ProcessEnv), dir);
		assert.equal(readActivePaper(dir)?.title, "Mock 1");
	});
	it("validates a hand-in and writes pages, timeline and the submitted mark", () => {
		const dir = sandbox(), paper = readActivePaper(dir)!;
		assert.throws(() => parseHandIn({ key: "other/x", questions: [] }, paper), /no longer/);
		assert.throws(() => parseHandIn({ key: paper.key, questions: [{ n: 7, pages: [] }] }, paper), /not on the paper/);
		assert.throws(() => parseHandIn({ key: paper.key, questions: [{ n: 1, pages: [] }] }, paper), /Write or photograph an answer/);
		const handIn = parseHandIn({ key: paper.key, startedAt: 1000, events: [{ t: 1000, type: "open", n: 1 }], questions: [
			{ n: 1, seconds: 125, firstStrokeAt: 1000, lastStrokeAt: 120000, pages: [{ data: png(1600, 800), scale: 1.6, pageId: "pg1" }],
				strokes: [{ page: "pg1", t0: 1000, t1: 1500, x0: 10, x1: 90, y0: 20, y1: 40, erased: false }] },
			{ n: 2, seconds: 0, firstStrokeAt: null, pages: [], strokes: [] },
		] }, paper);
		const written = writeHandIn(dir, paper, handIn);
		assert.equal(written.pages, 1);
		const out = path.join(dir, "practice", "folder_a1", "papers", "paper_x9", "ipad");
		assert.ok(fs.existsSync(path.join(out, "q1-p1.png")));
		const timeline = JSON.parse(fs.readFileSync(path.join(out, "timeline.json"), "utf8"));
		assert.equal(timeline.questions[0].seconds, 125);
		assert.equal(timeline.questions[0].pages[0].file, "q1-p1.png");
		assert.ok(readActivePaper(dir)!.submittedAt);
		// A second hand-in keeps the first.
		writeHandIn(dir, paper, handIn);
		assert.equal(fs.readdirSync(path.dirname(out)).filter((f) => f.startsWith("ipad-")).length, 1);
	});
	it("accepts JPEG photos alongside PNG ink pages and writes matching file extensions", () => {
		const dir = sandbox(), paper = readActivePaper(dir)!;
		assert.throws(() => parseHandIn({ key: paper.key, questions: [{ n: 1, pages: [{ data: jpeg(2001, 1000), scale: 1, pageId: "big" }] }] }, paper), /not a valid page image/);
		const handIn = parseHandIn({ key: paper.key, startedAt: 1000, events: [{ t: 1000, type: "photo", n: 1 }], questions: [
			{ n: 1, seconds: 40, firstStrokeAt: 1000, lastStrokeAt: 41000, pages: [
				{ data: jpeg(1600, 1200), scale: 1, pageId: "photo1" },
				{ data: png(1200, 900), scale: 1.5, pageId: "pg1" },
			], strokes: [] },
		] }, paper);
		const written = writeHandIn(dir, paper, handIn);
		assert.equal(written.pages, 2);
		const out = path.join(dir, "practice", "folder_a1", "papers", "paper_x9", "ipad");
		assert.ok(fs.existsSync(path.join(out, "q1-p1.jpg")));
		assert.ok(fs.existsSync(path.join(out, "q1-p2.png")));
		const timeline = JSON.parse(fs.readFileSync(path.join(out, "timeline.json"), "utf8"));
		assert.deepEqual(timeline.questions[0].pages.map((p: { file: string }) => p.file), ["q1-p1.jpg", "q1-p2.png"]);
	});
});

it("serves only the open paper's LaTeX pages, and only when it has them", () => {
	const base = { version: 1, folderId: "prac", paperId: "p1", title: "Mock", questions: [{ n: 1, text: "Q", marks: 3 }, { n: 2, text: "R", marks: 4 }] };
	const plain = parseActivePaper(base)!;
	assert.equal(plain.images, false);
	assert.equal(paperImagePath("/data", plain, "cover"), null);
	const typeset = parseActivePaper({ ...base, images: true })!;
	assert.equal(paperImagePath("/data", typeset, "cover"), path.join("/data", "practice", "prac", "papers", "p1", "ipad-pages", "cover.png"));
	assert.equal(paperImagePath("/data", typeset, "2"), path.join("/data", "practice", "prac", "papers", "p1", "ipad-pages", "q2.png"));
	assert.equal(paperImagePath("/data", typeset, "3"), null, "not on the paper");
	assert.equal(paperImagePath("/data", typeset, "../x"), null);
	assert.equal(paperImagePath(null, typeset, "1"), null);
});
