import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Attempt, Paper } from "../src/core/practice.ts";
import { compileTex, findPdflatex, markedTex, texText } from "../src/server/practice-latex.ts";
import { annotationSvg, markedHtml, type Annotation, type ScanPage } from "../src/server/practice-render.ts";

// LOCAL PATCH (marked-paper-questions) tests: the marked paper keeps the
// questions. The symbols below come from real tutor feedback that made the
// LaTeX version fail and fall back to a version without the questions.

const paper = {
	id: "paper_t", title: "Mock final", mode: "ipad", createdAt: "2026-12-08T00:00:00Z", durationMinutes: 60,
	questions: [
		{ n: 1, marks: 2, text: "Explain why the AD curve slopes **down**: what happens to $i$ when $M/P$ rises?", solution: "", topicIds: [] },
		{ n: 2, marks: 4, text: "A classifier has weights $w_0, w_1, w_2$. Find the decision boundary.", solution: "", topicIds: [] },
	],
	files: [],
} as unknown as Paper;

const attempt: Pick<Attempt, "results" | "summary"> = {
	summary: "4/6. Fix the chain ✓ before 12:30.",
	results: [
		{ n: 1, marks: 1.5, max: 2, seconds: 198, mistakes: [{ type: "incomplete", note: "Left out the I step ✓" }], feedback: "False ✓. It's M/P↑ → i↓ → I↑ → Y↑." },
		{ n: 2, marks: 2.5, max: 4, mistakes: [{ type: "concept", note: "RMSE = √MSE; slope −w₁/w₂, intercept −w₀/w₂ ½ ✗" }], feedback: "Set z = 0 and solve for x₂." },
	],
};

const page = (n?: number): ScanPage => ({ dataUrl: "data:image/png;base64,AAAA", width: 1000, height: 1400, ...(n !== undefined ? { n, keep: 0.5 } : {}) });

describe("LaTeX marked paper", () => {
	it("sets tutor symbols as LaTeX, not raw Unicode", () => {
		const out = texText("False ✓ ✗ i↓ → I↑ x₂ w₁ √MSE ½");
		assert.doesNotMatch(out, /[✓✗↓↑₂₁√½]/);
		assert.match(out, /\\checkmark/);
		assert.match(out, /\$\\surd\$MSE/, "a √ in running text has no argument");
		assert.match(out, /\$_\{2\}\$/);
	});

	it("typesets feedback full of those symbols", { skip: !findPdflatex() && "no pdflatex" }, async () => {
		const pdf = await compileTex(markedTex(paper, "ECON2123", attempt, []));
		assert.equal(pdf.subarray(0, 4).toString(), "%PDF");
	});
});

describe("red marks", () => {
	it("give every shape one stroke-width (resvg rejects a repeat)", async () => {
		const marks: Annotation[] = (["tick", "cross", "circle", "underline", "note", "score"] as const).map((kind, i) => ({ page: 1, x: 20 + i * 10, y: 30, kind, text: "x" }));
		const svg = annotationSvg(marks, 1000, 1400);
		for (const el of svg.match(/<(path|ellipse)[^>]*>/g) ?? []) assert.equal(el.match(/stroke-width=/g)?.length ?? 0, 1, el);
		const { Resvg } = await import("@resvg/resvg-js");
		assert.doesNotThrow(() => new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1400">${svg}</svg>`).render());
	});
});

describe("backup (HTML) marked paper", () => {
	it("puts each question's text above its working, with the feedback after", () => {
		const html = markedHtml(paper, "ECON2123", attempt, [page(1), page(2), page(2)], []);
		for (const q of paper.questions) assert.match(html, new RegExp(`Question ${q.n}`));
		assert.match(html, /Explain why the AD curve slopes <strong>down<\/strong>/);
		assert.match(html, /Find the decision boundary/);
		const q1 = html.indexOf("Question 1"), work1 = html.indexOf('class="work"', q1), fb1 = html.indexOf('class="feedback"', q1), q2 = html.indexOf("Question 2");
		assert.ok(q1 < work1 && work1 < fb1 && fb1 < q2, "question, then working, then feedback");
		assert.equal(html.match(/class="work"/g)?.length, 3);
		assert.doesNotMatch(html, /<th>Feedback<\/th>/, "feedback sits under each question, not in the table");
	});

	it("says so when a question has no working", () => {
		const html = markedHtml(paper, "C", attempt, [page(1)], []);
		assert.match(html.slice(html.indexOf("Question 2")), /No working handed in/);
	});

	it("lists every question after the scans of a printed paper", () => {
		const html = markedHtml(paper, "C", attempt, [page(), page()], []);
		const by = html.indexOf("Feedback by question");
		assert.ok(by > html.lastIndexOf('class="scan"'));
		assert.match(html.slice(by), /Question 1[\s\S]*Explain why[\s\S]*Question 2[\s\S]*decision boundary/);
	});
});
