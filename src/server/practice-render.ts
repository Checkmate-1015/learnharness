import katex from "katex";
import { fromMarkdown } from "mdast-util-from-markdown";
import { math } from "micromark-extension-math";
import { mathFromMarkdown } from "mdast-util-math";
import type { Attempt, Paper } from "../core/practice.ts";

/**
 * LOCAL PATCH (practice-orchestrator): printable HTML for papers, answer
 * keys and marked scans (printed to PDF by the app's own browser). Math is
 * KaTeX MathML (no web fonts needed); Markdown via mdast.
 */

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function tex(src: string, display: boolean): string {
	try { return katex.renderToString(src, { displayMode: display, output: "mathml", throwOnError: false, strict: false, trust: false }); }
	catch { return `<code>${esc(src)}</code>`; }
}

type Node = { type: string; value?: string; depth?: number; ordered?: boolean; start?: number | null; url?: string; children?: Node[] };

function render(node: Node): string {
	const kids = () => (node.children ?? []).map(render).join("");
	switch (node.type) {
		case "root": return kids();
		case "paragraph": return `<p>${kids()}</p>`;
		case "text": return esc(node.value ?? "");
		case "emphasis": return `<em>${kids()}</em>`;
		case "strong": return `<strong>${kids()}</strong>`;
		case "delete": return `<s>${kids()}</s>`;
		case "inlineCode": return `<code>${esc(node.value ?? "")}</code>`;
		case "code": return `<pre><code>${esc(node.value ?? "")}</code></pre>`;
		case "inlineMath": return tex(node.value ?? "", false);
		case "math": return `<div class="display-math">${tex(node.value ?? "", true)}</div>`;
		case "heading": return `<h${Math.min(6, (node.depth ?? 3) + 1)}>${kids()}</h${Math.min(6, (node.depth ?? 3) + 1)}>`;
		case "list": return node.ordered ? `<ol${node.start && node.start !== 1 ? ` start="${node.start}"` : ""}>${kids()}</ol>` : `<ul>${kids()}</ul>`;
		case "listItem": return `<li>${kids()}</li>`;
		case "blockquote": return `<blockquote>${kids()}</blockquote>`;
		case "break": return "<br>";
		case "thematicBreak": return "<hr>";
		case "link": return `<span class="link">${kids()}</span>`;
		case "html": return esc(node.value ?? "");
		default: return node.children ? kids() : esc(node.value ?? "");
	}
}

/** Markdown + $…$ / $$…$$ LaTeX → HTML. Also accepts \( \) and \[ \]. */
export function mdToHtml(md: string): string {
	const normalized = md
		.replace(/\\\[([\s\S]+?)\\\]/g, (_, m: string) => `\n$$\n${m.trim()}\n$$\n`)
		.replace(/\\\(([\s\S]+?)\\\)/g, (_, m: string) => `$${m.trim()}$`);
	const tree = fromMarkdown(normalized, { extensions: [math()], mdastExtensions: [mathFromMarkdown()] }) as unknown as Node;
	return render(tree);
}

const BASE_CSS = `
@page { size: A4; margin: 16mm 14mm 16mm 16mm; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body { font-family: "Charter", "Georgia", "Times New Roman", serif; font-size: 11pt; line-height: 1.45; color: #111; }
math { font-size: 1.08em; }
.display-math { margin: 6px 0; text-align: center; }
p { margin: 0 0 6px; }
ol, ul { margin: 2px 0 6px; padding-left: 22px; }
li { margin: 2px 0; }
pre { font-size: 9pt; background: #f4f4f4; padding: 6px; white-space: pre-wrap; }
h1 { font-size: 16pt; margin: 0; }
.muted { color: #555; }
.small { font-size: 9pt; }
`;

function header(paper: Paper, course: string, kind: "paper" | "key"): string {
	const total = paper.questions.reduce((s, q) => s + q.marks, 0);
	return `<header class="head">
	<div class="title">
		<div class="small muted">${esc(course)} · ${kind === "key" ? "ANSWER KEY" : "Practice paper"}</div>
		<h1>${esc(paper.title)}</h1>
		<div class="small muted">${paper.questions.length} questions · ${total} marks · time allowed ${paper.durationMinutes} minutes · made ${paper.createdAt.slice(0, 10)} · paper id ${esc(paper.id)}</div>
	</div>
	${kind === "paper" ? `<div class="boxes">
		<div class="box"><span>Date</span><i></i></div>
		<div class="box"><span>Total time</span><i></i><em>min</em></div>
		<div class="box"><span>Score</span><i></i><em>/ ${total}</em></div>
	</div>` : ""}
</header>`;
}

/** The printable paper: questions, working space, and a "time taken" box
 * in the right margin of every question. */
export function paperHtml(paper: Paper, course: string): string {
	const css = `${BASE_CSS}
.head { display: flex; justify-content: space-between; gap: 10mm; border-bottom: 1.5px solid #111; padding-bottom: 4mm; margin-bottom: 5mm; }
.boxes { display: flex; gap: 3mm; }
.box { border: 1.2px solid #111; border-radius: 2mm; width: 24mm; height: 15mm; padding: 1mm 1.5mm; position: relative; font-size: 8pt; }
.box span { color: #444; } .box em { position: absolute; right: 1.5mm; bottom: 1mm; font-style: normal; color: #444; }
.instructions { font-size: 9.5pt; margin-bottom: 4mm; }
.q { display: grid; grid-template-columns: 1fr 26mm; column-gap: 4mm; margin-bottom: 3mm; }
.qbody { border-top: 0.6px solid #bbb; padding-top: 2.5mm; }
.qhead { font-weight: bold; margin-bottom: 1.5mm; }
.qhead .marks { font-weight: normal; color: #444; font-size: 9.5pt; margin-left: 2mm; }
.stem { break-inside: avoid; }
.margin { border-top: 0.6px solid #bbb; padding-top: 2.5mm; }
.timebox { border: 1.4px solid #111; border-radius: 2mm; height: auto; padding: 1mm 1.5mm; font-size: 7.5pt; color: #333; break-inside: avoid; position: sticky; top: 0; }
.timebox b { display: block; font-size: 8.5pt; color: #111; }
.timebox .line { border-bottom: 0.6px solid #999; height: 6.5mm; margin-bottom: 1mm; display: flex; align-items: flex-end; justify-content: flex-end; padding-bottom: 0.3mm; }
.work { margin-top: 3mm; background-image: repeating-linear-gradient(to bottom, transparent 0, transparent 7.6mm, #e3e3e3 7.6mm, #e3e3e3 7.9mm); }
.end { text-align: center; margin-top: 6mm; font-size: 9pt; color: #555; }
`;
	const qs = paper.questions.map((q) => {
		const lines = q.space ?? Math.min(28, Math.max(6, Math.round(q.marks * 2.2)));
		return `<section class="q">
	<div class="qbody">
		<div class="stem"><div class="qhead">Question ${q.n}<span class="marks">[${q.marks} mark${q.marks === 1 ? "" : "s"}]</span></div>${mdToHtml(q.text)}</div>
		<div class="work" style="height:${(lines * 7.9).toFixed(1)}mm"></div>
	</div>
	<div class="margin"><div class="timebox"><b>Q${q.n} time</b>started<div class="line"></div>taken<div class="line">min</div></div></div>
</section>`;
	}).join("\n");
	return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(paper.title)}</title><style>${css}</style></head><body>
${header(paper, course, "paper")}
<div class="instructions">${paper.instructions ? mdToHtml(paper.instructions) : ""}<p class="muted">Write the time you spend on each question in its box in the right margin. Show all working.</p></div>
${qs}
<div class="end">— End of paper —</div>
</body></html>`;
}

/** The answer key: each question with its marks and worked solution. */
export function keyHtml(paper: Paper, course: string): string {
	const css = `${BASE_CSS}
.head { border-bottom: 1.5px solid #111; padding-bottom: 4mm; margin-bottom: 5mm; }
.q { border-top: 0.6px solid #bbb; padding-top: 3mm; margin-bottom: 4mm; }
.qhead { font-weight: bold; margin-bottom: 1.5mm; }
.qtext { color: #444; font-size: 9.5pt; border-left: 2px solid #ddd; padding-left: 3mm; margin-bottom: 2mm; }
.sol { break-inside: auto; }
.meta { font-size: 8.5pt; color: #666; margin-bottom: 1.5mm; }
`;
	const qs = paper.questions.map((q) => `<section class="q">
	<div class="qhead">Question ${q.n} <span class="muted">[${q.marks} mark${q.marks === 1 ? "" : "s"}]</span></div>
	${q.topicIds.length ? `<div class="meta">Topics: ${esc(q.topicIds.join(", "))}${q.bankId ? ` · bank ${esc(q.bankId)}` : ""}</div>` : ""}
	<div class="qtext">${mdToHtml(q.text)}</div>
	<div class="sol">${mdToHtml(q.solution)}</div>
</section>`).join("\n");
	return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(paper.title)} — answer key</title><style>${css}</style></head><body>
${header(paper, course, "key")}
${qs}
</body></html>`;
}

export interface Annotation {
	page: number;
	/** Percent of the page width/height from the top-left corner (0–100). */
	x: number;
	y: number;
	kind: "tick" | "cross" | "circle" | "underline" | "note" | "score";
	text?: string;
	/** circle/underline size, percent of page width (default 8). */
	size?: number;
}

export interface ScanPage { dataUrl: string; width: number; height: number }

/** The learner's scan with the marks drawn on it, after a summary page. */
export function markedHtml(paper: Paper, course: string, attempt: Pick<Attempt, "results" | "summary">, pages: ScanPage[], annotations: Annotation[]): string {
	const total = attempt.results.reduce((s, r) => s + r.marks, 0), max = attempt.results.reduce((s, r) => s + r.max, 0);
	const fmtTime = (s?: number) => (s === undefined ? "—" : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`);
	const css = `${BASE_CSS}
@page { size: A4; margin: 0; }
.summary { padding: 16mm; page-break-after: always; }
table { border-collapse: collapse; width: 100%; font-size: 9.5pt; margin-top: 4mm; }
td, th { border-bottom: 0.6px solid #ccc; padding: 1.5mm 2mm; vertical-align: top; text-align: left; }
th { font-size: 8.5pt; color: #555; }
.score { font-size: 22pt; color: #c00; font-weight: bold; }
.page { width: 210mm; height: 297mm; display: flex; align-items: center; justify-content: center; page-break-after: always; overflow: hidden; }
.frame { position: relative; }
.frame img { display: block; width: 100%; height: 100%; }
.frame svg { position: absolute; inset: 0; width: 100%; height: 100%; }
`;
	const rows = attempt.results.map((r) => `<tr><td>Q${r.n}</td><td><b>${r.marks}</b> / ${r.max}</td><td>${fmtTime(r.seconds)}</td><td>${r.mistakes.map((m) => `<b>${esc(m.type)}</b>: ${esc(m.note)}`).join("<br>") || "—"}</td><td>${mdToHtml(r.feedback)}</td></tr>`).join("");
	const pagesHtml = pages.map((p, i) => {
		const aspect = p.width / p.height;
		// Fit inside 210 × 297 mm.
		const w = Math.min(210, 297 * aspect), h = w / aspect;
		const vw = 1000, vh = 1000 / aspect;
		const marks = annotationSvg(annotations.filter((a) => a.page === i + 1), vw, vh);
		return `<div class="page"><div class="frame" style="width:${w.toFixed(2)}mm;height:${h.toFixed(2)}mm"><img src="${p.dataUrl}"><svg viewBox="0 0 ${vw} ${vh.toFixed(1)}" preserveAspectRatio="none">${marks}</svg></div></div>`;
	}).join("\n");
	return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(paper.title)} — marked</title><style>${css}</style></head><body>
<div class="summary">
	<div class="small muted">${esc(course)} · marked attempt</div>
	<h1>${esc(paper.title)}</h1>
	<div class="score">${total} / ${max}</div>
	<div>${mdToHtml(attempt.summary)}</div>
	<table><tr><th>Q</th><th>Marks</th><th>Time</th><th>Mistakes</th><th>Feedback</th></tr>${rows}</table>
</div>
${pagesHtml}
</body></html>`;
}

/** The red marks for one page, in a viewBox of vw × vh. */
export function annotationSvg(annotations: Annotation[], vw: number, vh: number): string {
	void vh;
	return annotations.map((a) => {
			const x = (a.x / 100) * vw, y = (a.y / 100) * vh, s = ((a.size ?? 8) / 100) * vw;
			const red = `stroke="#d40000" fill="none" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"`;
			const label = a.text ? `<text x="${x + 26}" y="${y + 10}" font-size="26" fill="#d40000" font-family="Bradley Hand, Comic Sans MS, cursive">${esc(a.text)}</text>` : "";
			switch (a.kind) {
				case "tick": return `<path d="M${x - 18},${y} L${x - 4},${y + 16} L${x + 22},${y - 22}" ${red}/>${label}`;
				case "cross": return `<path d="M${x - 16},${y - 16} L${x + 16},${y + 16} M${x + 16},${y - 16} L${x - 16},${y + 16}" ${red}/>${label}`;
				case "circle": return `<ellipse cx="${x}" cy="${y}" rx="${s / 2}" ry="${s / 3.2}" ${red} stroke-width="4"/>${a.text ? `<text x="${x + s / 2 + 8}" y="${y + 8}" font-size="24" fill="#d40000" font-family="Bradley Hand, Comic Sans MS, cursive">${esc(a.text)}</text>` : ""}`;
				case "underline": return `<path d="M${x},${y} q${s / 4},6 ${s / 2},0 t${s / 2},0" ${red} stroke-width="4"/>${a.text ? `<text x="${x}" y="${y + 30}" font-size="24" fill="#d40000" font-family="Bradley Hand, Comic Sans MS, cursive">${esc(a.text)}</text>` : ""}`;
				case "score": return `<text x="${x}" y="${y}" font-size="40" font-weight="bold" fill="#d40000" font-family="Bradley Hand, Comic Sans MS, cursive">${esc(a.text ?? "")}</text>`;
				case "note": default: {
					const words = (a.text ?? "").split(/\s+/);
					const lines: string[] = [];
					let line = "";
					for (const w2 of words) { if ((line + " " + w2).trim().length > 34) { lines.push(line.trim()); line = w2; } else line += " " + w2; }
					if (line.trim()) lines.push(line.trim());
					const bw = Math.min(460, Math.max(...lines.map((l) => l.length), 4) * 12.5 + 20), bh = lines.length * 28 + 14;
					const bx = Math.min(x, vw - bw - 4);
					return `<rect x="${bx}" y="${y}" width="${bw}" height="${bh}" rx="8" fill="#fff4f4" fill-opacity="0.92" stroke="#d40000" stroke-width="2"/>${lines.map((l, k) => `<text x="${bx + 10}" y="${y + 30 + k * 28}" font-size="23" fill="#c00000" font-family="Bradley Hand, Comic Sans MS, cursive">${esc(l)}</text>`).join("")}`;
				}
			}
	}).join("");
}
