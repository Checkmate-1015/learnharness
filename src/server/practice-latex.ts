/**
 * LOCAL PATCH (practice-orchestrator): papers and answer keys typeset with
 * real LaTeX (pdflatex). Exam layout: a cover page (instructions, total-time
 * and per-question score/time table), then each question on its own page
 * with ruled working space down to the bottom and a "time taken" box in the
 * right margin. Questions are Markdown + $…$ LaTeX, converted via mdast.
 *
 * Needs a TeX install with pdflatex (MacTeX, BasicTeX or TinyTeX); only the
 * core packages (amsmath, amssymb, geometry, xcolor, lmodern, booktabs) are
 * used so a minimal install works.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { fromMarkdown } from "mdast-util-from-markdown";
import { math } from "micromark-extension-math";
import { mathFromMarkdown } from "mdast-util-math";
import type { Attempt, Paper } from "../core/practice.ts";

type Node = { type: string; value?: string; depth?: number; ordered?: boolean; start?: number | null; children?: Node[] };

// pdflatex reads UTF-8 text but not maths symbols typed as Unicode.
const UNICODE_MATH: Record<string, string> = {
	"≤": "\\le", "≥": "\\ge", "≠": "\\ne", "≈": "\\approx", "≡": "\\equiv", "±": "\\pm", "∓": "\\mp", "×": "\\times", "÷": "\\div", "·": "\\cdot",
	"∞": "\\infty", "∂": "\\partial", "∇": "\\nabla", "∫": "\\int", "∬": "\\iint", "∭": "\\iiint", "∮": "\\oint", "∑": "\\sum", "∏": "\\prod", "√": "\\sqrt",
	"→": "\\to", "←": "\\leftarrow", "↦": "\\mapsto", "⇒": "\\Rightarrow", "⇔": "\\Leftrightarrow", "∈": "\\in", "∉": "\\notin", "⊂": "\\subset", "⊆": "\\subseteq",
	"∪": "\\cup", "∩": "\\cap", "∅": "\\emptyset", "∀": "\\forall", "∃": "\\exists", "ℝ": "\\mathbb{R}", "ℕ": "\\mathbb{N}", "ℤ": "\\mathbb{Z}", "ℚ": "\\mathbb{Q}", "ℂ": "\\mathbb{C}",
	"α": "\\alpha", "β": "\\beta", "γ": "\\gamma", "δ": "\\delta", "ε": "\\varepsilon", "ζ": "\\zeta", "η": "\\eta", "θ": "\\theta", "ι": "\\iota", "κ": "\\kappa",
	"λ": "\\lambda", "μ": "\\mu", "ν": "\\nu", "ξ": "\\xi", "π": "\\pi", "ρ": "\\rho", "σ": "\\sigma", "τ": "\\tau", "φ": "\\varphi", "χ": "\\chi", "ψ": "\\psi", "ω": "\\omega",
	"Γ": "\\Gamma", "Δ": "\\Delta", "Θ": "\\Theta", "Λ": "\\Lambda", "Π": "\\Pi", "Σ": "\\Sigma", "Φ": "\\Phi", "Ψ": "\\Psi", "Ω": "\\Omega",
	"²": "^{2}", "³": "^{3}", "°": "^{\\circ}", "′": "'", "−": "-", "…": "\\ldots", "⋯": "\\cdots",
	// Symbols tutors write in feedback (LOCAL PATCH, marked-paper-questions).
	"↑": "\\uparrow", "↓": "\\downarrow", "↔": "\\leftrightarrow", "⇐": "\\Leftarrow", "⇑": "\\Uparrow", "⇓": "\\Downarrow",
	"✓": "\\checkmark", "✔": "\\checkmark", "✗": "\\times", "✘": "\\times", "□": "\\square", "⬜": "\\square", "■": "\\blacksquare",
	"½": "\\tfrac{1}{2}", "¼": "\\tfrac{1}{4}", "¾": "\\tfrac{3}{4}", "⅓": "\\tfrac{1}{3}", "⅔": "\\tfrac{2}{3}",
	"∝": "\\propto", "∴": "\\therefore", "∵": "\\because", "∼": "\\sim", "≪": "\\ll", "≫": "\\gg", "⊥": "\\perp", "∠": "\\angle", "∘": "\\circ", "≅": "\\cong", "∧": "\\wedge", "∨": "\\vee", "¬": "\\neg",
	"⁰": "^{0}", "¹": "^{1}", "⁴": "^{4}", "⁵": "^{5}", "⁶": "^{6}", "⁷": "^{7}", "⁸": "^{8}", "⁹": "^{9}", "⁺": "^{+}", "⁻": "^{-}", "ⁿ": "^{n}",
	"₀": "_{0}", "₁": "_{1}", "₂": "_{2}", "₃": "_{3}", "₄": "_{4}", "₅": "_{5}", "₆": "_{6}", "₇": "_{7}", "₈": "_{8}", "₉": "_{9}", "₊": "_{+}", "₋": "_{-}",
	"ₜ": "_{t}", "ᵢ": "_{i}", "ⱼ": "_{j}", "ₙ": "_{n}", "ₖ": "_{k}",
};
// In running text a √ has nothing to take as its argument (`$\sqrt$MSE` does not typeset).
const TEXT_MATH: Record<string, string> = { ...UNICODE_MATH, "√": "\\surd" };
const UNICODE_RE = new RegExp(`[${Object.keys(UNICODE_MATH).join("")}]`, "g");
const mathUnicode = (s: string) => s.replace(UNICODE_RE, (c) => `${UNICODE_MATH[c]}\u0001`).replace(/\u0001(?=[}^_])/g, "").replace(/\u0001/g, " ");

/** Plain text → LaTeX text (specials escaped, stray maths symbols set as maths). */
export function texText(s: string): string {
	return s
		.replace(/\\/g, "\u0000")
		.replace(/([#$%&_{}])/g, "\\$1")
		.replace(/~/g, "\\textasciitilde{}").replace(/\^/g, "\\textasciicircum{}")
		.replace(/\u0000/g, "\\textbackslash{}")
		.replace(/[<>|]/g, (c) => `$${c === "|" ? "\\vert" : c}$`)
		.replace(UNICODE_RE, (c) => `$${TEXT_MATH[c]}$`);
}

function toTex(node: Node): string {
	const kids = (sep = "") => (node.children ?? []).map(toTex).join(sep);
	switch (node.type) {
		case "root": return kids("\n\n");
		case "paragraph": return kids();
		case "text": return texText(node.value ?? "");
		case "emphasis": return `\\emph{${kids()}}`;
		case "strong": return `\\textbf{${kids()}}`;
		case "delete": return kids();
		case "inlineCode": return `\\texttt{${texText(node.value ?? "")}}`;
		case "code": return `\\begin{quote}\\ttfamily ${texText(node.value ?? "").replace(/\n/g, "\\\\\n")}\\end{quote}`;
		case "inlineMath": return `$${mathUnicode(node.value ?? "")}$`;
		case "math": {
			const body = mathUnicode((node.value ?? "").trim());
			// An aligned/cases environment the author wrote stays as written.
			return /\\begin\{(align\*?|gather\*?|multline\*?|equation\*?)\}/.test(body) ? body : `\\[\n${body}\n\\]`;
		}
		case "heading": return `\\par\\medskip\\noindent\\textbf{${kids()}}\\par`;
		case "list": return node.ordered
			? `\\begin{enumerate}${node.start && node.start !== 1 ? `\\setcounter{enumi}{${node.start - 1}}` : ""}\n${kids("\n")}\n\\end{enumerate}`
			: `\\begin{itemize}\n${kids("\n")}\n\\end{itemize}`;
		case "listItem": return `\\item ${kids("\n\n")}`;
		case "blockquote": return `\\begin{quote}${kids("\n\n")}\\end{quote}`;
		case "break": return "\\\\\n";
		case "thematicBreak": return "\\par\\medskip\\hrule\\medskip";
		case "link": return kids();
		case "html": return texText(node.value ?? "");
		case "table": return `\\begin{center}\\begin{tabular}{${"l".repeat(node.children?.[0]?.children?.length ?? 1)}}\n${(node.children ?? []).map((row) => (row.children ?? []).map(toTex).join(" & ")).join(" \\\\\n")}\n\\end{tabular}\\end{center}`;
		case "tableCell": return kids();
		default: return node.children ? kids() : texText(node.value ?? "");
	}
}

/** Markdown + $…$ / $$…$$ (or \( \) / \[ \]) → LaTeX body text. */
export function mdToTex(md: string): string {
	const normalized = md
		.replace(/\\\[([\s\S]+?)\\\]/g, (_, m: string) => `\n$$\n${m.trim()}\n$$\n`)
		.replace(/\\\(([\s\S]+?)\\\)/g, (_, m: string) => `$${m.trim()}$`)
		// $$…$$ written inside a line is still display maths.
		.replace(/\$\$([\s\S]+?)\$\$/g, (_, m: string) => `\n$$\n${m.trim()}\n$$\n`)
		// Bare environments the author wrote outside $$ become display maths.
		.replace(/(^|\n)(\\begin\{(align\*?|gather\*?|cases|aligned|pmatrix|bmatrix|vmatrix)\}[\s\S]*?\\end\{\3\})/g, (_, pre: string, env: string) => `${pre}\n$$\n${env}\n$$\n`);
	const tree = fromMarkdown(normalized, { extensions: [math()], mdastExtensions: [mathFromMarkdown()] }) as unknown as Node;
	return toTex(tree);
}

const PREAMBLE = String.raw`\documentclass[11pt,a4paper]{article}
\usepackage[T1]{fontenc}
\usepackage{lmodern}
\usepackage{amsmath,amssymb}
\usepackage{xcolor}
\usepackage{booktabs}
\usepackage{microtype}
\usepackage[a4paper,top=18mm,bottom=20mm,left=20mm,right=50mm,marginparwidth=36mm,marginparsep=6mm,headheight=14pt,headsep=6mm]{geometry}
\definecolor{rule}{gray}{0.78}
\setlength{\parindent}{0pt}
\setlength{\parskip}{6pt plus 2pt}
\allowdisplaybreaks
\makeatletter
% Start a new page unless #1 of space is left (the needspace package's trick).
\newcommand\needspace[1]{\par\penalty-100\begingroup\setlength{\dimen@}{#1}\vskip\z@\@plus\dimen@\penalty-100\vskip\z@\@plus-\dimen@\vskip\dimen@\penalty9999\vskip-\dimen@\vskip\z@skip\endgroup}
\makeatother
% Ruled working space from here down to the bottom of the page.
\newcommand\workingspace{\par\vspace{5mm}\leaders\vbox to 8mm{\vfil\hbox to\linewidth{\color{rule}\leaders\hrule height 0.4pt\hfill}}\vfill\null}
\newcommand\timebox[1]{\marginpar{\vspace*{-1mm}\fbox{\parbox{\dimexpr\marginparwidth-2\fboxsep-2\fboxrule}{\small\textbf{Q#1 time}\\[3mm]
  {\footnotesize started}\\[5mm]\textcolor{gray}{\hrule}\vspace{3mm}{\footnotesize taken}\\[5mm]\mbox{}\hfill{\footnotesize min}\\[-1mm]\textcolor{gray}{\hrule}\vspace{1mm}}}}}
\newcommand\qhead[2]{\noindent{\large\bfseries Question #1}\quad{\color{black!60}[#2]}\par\nobreak\vspace{2pt}}
\newcommand\answerbox[2]{\fbox{\parbox[c][#2][c]{#1}{\mbox{}}}}
% Answer keys: sub-parts with a hanging label, marks in the right margin.
\newenvironment{solpart}[1]{\begin{list}{}{\setlength{\leftmargin}{9mm}\setlength{\labelwidth}{8mm}\setlength{\labelsep}{1mm}\setlength{\itemsep}{0pt}\setlength{\parsep}{6pt plus 2pt}\setlength{\topsep}{4pt}}\item[\textbf{#1}\hfill]}{\end{list}}
\newcommand\solmarks[1]{\unskip\nobreak\hfill\penalty50\hskip1em\null\nobreak\hfill\mbox{\small\color{black!60}[#1]}}
\newcommand\parttotal[1]{\marginpar{\small\textbf{#1 marks}}\ignorespaces}
`;

const marksLabel = (m: number) => `${m} mark${m === 1 ? "" : "s"}`;

/** The printable paper: cover page, then one question per page. */
export function paperTex(paper: Paper, course: string): string {
	const total = paper.questions.reduce((s, q) => s + q.marks, 0);
	const rows = paper.questions.map((q) => `${q.n} & ${q.marks} & \\answerbox{16mm}{6mm} & \\answerbox{16mm}{6mm} \\\\[1mm]`).join("\n");
	const questions = paper.questions.map((q) => {
		// Long answers (or an explicit big working space) get a continuation page.
		const extra = (q.space ?? 0) > 26 || q.marks >= 15;
		return String.raw`\newpage
\timebox{${q.n}}\qhead{${q.n}}{${marksLabel(q.marks)}}
${mdToTex(q.text)}
\workingspace
${extra ? String.raw`\newpage
\noindent{\bfseries Question ${q.n} (continued)}\par
\workingspace` : ""}`;
	}).join("\n");
	return String.raw`${PREAMBLE}
\begin{document}
\thispagestyle{empty}
{\small ${texText(course)}}\par\vspace{2mm}
{\LARGE\bfseries ${texText(paper.title)}\par}\vspace{3mm}
Time allowed: \textbf{${paper.durationMinutes} minutes}\qquad Total: \textbf{${total} marks}\qquad Questions: \textbf{${paper.questions.length}}\par\vspace{6mm}
\begin{tabular}{@{}lll@{}}
Date: \answerbox{38mm}{8mm} & \quad Total time: \answerbox{30mm}{8mm} & \quad Score: \answerbox{24mm}{8mm}\ /${total}
\end{tabular}\par\vspace{8mm}
${paper.instructions ? `\\textbf{Instructions.} ${mdToTex(paper.instructions)}\\par\\vspace{4mm}` : ""}
\textbf{While you work:} each question has its own page. When you start a question, write the clock time in the \emph{started} line of the box in its margin; when you move on, write the minutes you spent in \emph{taken}.\par\vspace{6mm}
\begin{tabular}{@{}cccc@{}}
\toprule
\textbf{Question} & \textbf{Marks} & \textbf{Score} & \textbf{Time (min)} \\
\midrule
${rows}
\bottomrule
\end{tabular}
${questions}
\end{document}
`;
}

/** Textbook layout for a converted solution: "(a)" paragraphs become
 *  indented sub-parts with a hanging label, and "[3]" mark notes move to
 *  the right margin (out of the text and out of displayed maths). */
export function layoutSolution(tex: string): string {
	const MARK = /\s*\[(\d{1,2})(?:\s*(?:marks?|pts?|points?))?\]/g;
	const LABEL = /^(?:\\textbf\{\(([a-h]|i{1,3}|iv|vi{0,3}|ix|x)\)\}|\(([a-h]|i{1,3}|iv|vi{0,3}|ix|x)\))\s*/;
	const out: string[] = [];
	let open = false;
	for (let block of tex.split(/\n{2,}/)) {
		const label = LABEL.exec(block);
		if (label) {
			if (open) out.push("\\end{solpart}");
			out.push(`\\begin{solpart}{(${label[1] ?? label[2]})}`);
			open = true;
			block = block.slice(label[0].length);
			// "(b) [10] …": the part's total goes at the top of the margin.
			const total = /^\[(\d{1,2})(?:\s*(?:marks?|pts?|points?))?\]\s*/.exec(block);
			if (total) block = `\\parttotal{${total[1]}}${block.slice(total[0].length)}`;
		}
		const marks: string[] = [];
		if (/^\\\[|^\\begin\{(?:align|gather|equation)/.test(block)) {
			// Displayed maths: take a trailing "\quad [2]" out of the formula.
			block = block.replace(/(?:\\q?quad|\\,|~|\s)*\[(\d{1,2})(?:\s*(?:marks?|pts?))?\](?=\s*(?:\\\\)?\s*\n?\\(?:\]|end\{))/g, (_, n: string) => { marks.push(n); return ""; });
			// …and show it at the right of the formula's (last) line, like an equation number.
			const tag = marks.length ? `\\tag*{\\small\\color{black!60}[${marks.join("+")}]}` : "";
			out.push(tag ? block.replace(/(\s*)(\\\]|\\end\{(?:align|gather|equation)\*?\})(?![\s\S]*\\(?:\]|end\{(?:align|gather|equation)))/, `${tag}$1$2`) : block);
		} else {
			block = block.replace(MARK, (_, n: string) => { marks.push(n); return ""; });
			const sum = marks.length > 1 ? `${marks.join("+")}` : marks[0];
			out.push(block.trim() ? `${block}${sum ? `\\solmarks{${sum}}` : ""}` : (sum ? `\\solmarks{${sum}}` : ""));
		}
	}
	if (open) out.push("\\end{solpart}");
	return out.filter(Boolean).join("\n\n");
}

/** The answer key: questions in flow, each with its worked solution. */
export function keyTex(paper: Paper, course: string): string {
	const body = paper.questions.map((q) => String.raw`\needspace{0.3\textheight}
\qhead{${q.n}}{${marksLabel(q.marks)}}
{\color{black!70}${mdToTex(q.text)}\par}
\vspace{2mm}\noindent\textbf{Solution.}\par
${layoutSolution(mdToTex(q.solution))}
\par\vspace{4mm}{\color{rule}\hrule}\vspace{4mm}`).join("\n");
	return String.raw`${PREAMBLE}
\begin{document}
{\small ${texText(course)}}\par\vspace{1mm}
{\Large\bfseries ${texText(paper.title)} --- answer key\par}\vspace{1mm}
{\small Don't open this until you've finished the paper.}\par\vspace{6mm}
${body}
\end{document}
`;
}

/** iPad mode: the cover and each question as its own tightly cropped page
 *  (rendered to images for the iPad Scratchpad). */
export function ipadTex(paper: Paper, course: string): string {
	const total = paper.questions.reduce((s, q) => s + q.marks, 0);
	const cover = String.raw`\begin{lhpage}
{\small ${texText(course)}}\par\vspace{2mm}
{\LARGE\bfseries ${texText(paper.title)}\par}\vspace{4mm}
Time allowed: \textbf{${paper.durationMinutes} minutes}\qquad Total: \textbf{${total} marks}\qquad Questions: \textbf{${paper.questions.length}}\par\vspace{4mm}
${paper.instructions ? `\\textbf{Instructions.} ${mdToTex(paper.instructions)}\\par\\vspace{3mm}` : ""}
\end{lhpage}`;
	const questions = paper.questions.map((q) => String.raw`\begin{lhpage}
\qhead{${q.n}}{${marksLabel(q.marks)}}
${mdToTex(q.text)}
\end{lhpage}`).join("\n");
	return String.raw`\documentclass[11pt,border=4mm,multi=lhpage]{standalone}
\newenvironment{lhpage}{\begin{minipage}{150mm}\setlength{\parskip}{6pt plus 2pt}}{\end{minipage}}
\usepackage[T1]{fontenc}
\usepackage{lmodern}
\usepackage{amsmath,amssymb}
\usepackage{xcolor}
\usepackage{microtype}
\setlength{\parindent}{0pt}
\setlength{\parskip}{6pt plus 2pt}
\newcommand\qhead[2]{\noindent{\large\bfseries Question #1}\quad{\color{black!60}[#2]}\par\nobreak\vspace{2pt}}
\begin{document}
${cover}
${questions}
\end{document}
`;
}

// ─── compiling ───────────────────────────────────────────────────────────────

let cachedPdflatex: string | null | undefined;
/** pdflatex from PATH or the usual TeX installs (the app's PATH is minimal). */
export function findPdflatex(): string | null {
	if (cachedPdflatex !== undefined) return cachedPdflatex;
	const home = os.homedir();
	const candidates = [
		process.env.LH_PDFLATEX,
		...(process.env.PATH ?? "").split(path.delimiter).filter(Boolean).map((d) => path.join(d, "pdflatex")),
		"/Library/TeX/texbin/pdflatex", "/usr/local/bin/pdflatex", "/opt/homebrew/bin/pdflatex", "/usr/bin/pdflatex",
		...["universal-darwin", "x86_64-darwin", "aarch64-darwin", "x86_64-linux"].map((a) => path.join(home, "Library", "TinyTeX", "bin", a, "pdflatex")),
		path.join(home, ".TinyTeX", "bin", "x86_64-linux", "pdflatex"),
	];
	cachedPdflatex = candidates.find((c) => !!c && fs.existsSync(c)) ?? null;
	return cachedPdflatex;
}

export class LatexError extends Error {}

/** Compile a LaTeX document to PDF bytes. Errors quote the failing source line. */
/** The marked paper, laid out like the paper itself: a results page, then
 *  each question (typeset as on the paper) with the learner's marked
 *  working directly below it and the feedback after. `images` are file
 *  names passed to compileTex; print scans have no per-question split
 *  (`scans`: whole pages after the results). `groups` (LOCAL PATCH
 *  mc-pages): questions handed in on one MC page, which is shown once,
 *  questions printed on it, before each of their feedback. */
export function markedTex(paper: Paper, course: string, attempt: Pick<Attempt, "results" | "summary">, work: { n: number; images: string[] }[], scans: string[] = [], groups: number[][] = []): string {
	const total = attempt.results.reduce((s, r) => s + r.marks, 0), max = attempt.results.reduce((s, r) => s + r.max, 0);
	const time = (s?: number) => (s === undefined ? "---" : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`);
	const rows = attempt.results.map((r) => `${r.n} & \\textbf{${r.marks}} / ${r.max} & ${time(r.seconds)} & ${r.mistakes.map((m) => `\\textbf{${texText(m.type)}}: ${texText(m.note)}`).join("\\newline ") || "---"} \\\\`).join("\n");
	const img = (f: string) => String.raw`\work{${f}}`;
	const feedbackOf = (n: number) => {
		const r = attempt.results.find((x) => x.n === n);
		return r ? String.raw`\par\vspace{3mm}\noindent\fcolorbox{markred}{markred!4}{\parbox{\dimexpr\linewidth-2\fboxsep-2\fboxrule}{\color{markred!80!black}\textbf{Q${n}: ${r.marks}/${r.max}.} ${r.mistakes.map((m) => `\\textbf{${texText(m.type)}}: ${texText(m.note)}`).join("; ")}${r.mistakes.length ? "\\par" : ""} ${mdToTex(r.feedback)}}}` : "";
	};
	const questions = paper.questions.map((q) => {
		const r = attempt.results.find((x) => x.n === q.n);
		const mine = work.find((w) => w.n === q.n)?.images ?? [];
		const head = r ? `${r.marks} / ${r.max} marks${r.seconds !== undefined ? ` \\textperiodcentered{} ${time(r.seconds)}` : ""}` : marksLabel(q.marks);
		const group = scans.length ? undefined : groups.find((g) => g.includes(q.n));
		if (group && group[0] !== q.n) return "";
		if (group) {
			const got = group.reduce((s, n) => s + (attempt.results.find((x) => x.n === n)?.marks ?? 0), 0);
			const of = group.reduce((s, n) => s + (attempt.results.find((x) => x.n === n)?.max ?? paper.questions.find((x) => x.n === n)?.marks ?? 0), 0);
			return String.raw`\newpage
\noindent{\large\bfseries Questions ${group[0]}${group.length > 1 ? `--${group.at(-1)}` : ""}}\quad{\color{markred}\bfseries ${got} / ${of} marks}\quad{\small\color{black!60}multiple choice, on the page}\par\nobreak\vspace{2mm}
${mine.length ? mine.map(img).join("\n") : "{\\color{black!50}\\itshape No working handed in for these questions.}"}
${group.map(feedbackOf).join("\n")}`;
		}
		const feedback = feedbackOf(q.n);
		// Print: the working is on the scanned pages (the paper itself), so each
		// question gets its text and feedback only.
		if (scans.length) return String.raw`\par\vspace{5mm}
\qhead{${q.n}}{${head}}
${mdToTex(q.text)}
${feedback}`;
		return String.raw`\newpage
\qhead{${q.n}}{${head}}
${mdToTex(q.text)}
\par\vspace{2mm}{\color{rule}\hrule}\vspace{2mm}
${mine.length ? mine.map(img).join("\n") : "{\\color{black!50}\\itshape No working handed in for this question.}"}
${feedback}`;
	}).join("\n");
	return String.raw`\documentclass[11pt,a4paper]{article}
\usepackage[T1]{fontenc}
\usepackage{lmodern}
\usepackage{amsmath,amssymb}
\usepackage{xcolor}
\usepackage{graphicx}
\usepackage{booktabs}
\usepackage{tabularx}
\usepackage{microtype}
\usepackage[a4paper,top=16mm,bottom=16mm,left=16mm,right=16mm]{geometry}
\definecolor{rule}{gray}{0.78}
\definecolor{markred}{RGB}{200,0,0}
\setlength{\parindent}{0pt}
\setlength{\parskip}{6pt plus 2pt}
\allowdisplaybreaks
\newcommand\qhead[2]{\noindent{\large\bfseries Question #1}\quad{\color{markred}\bfseries #2}\par\nobreak\vspace{2pt}}
% A page of working: as large as fits in the room left under the question
% (a fresh page when that is under a third of a page).
\newlength\lhroom
\newcommand\work[1]{\par\setlength\lhroom{\dimexpr\pagegoal-\pagetotal-2\baselineskip\relax}\ifdim\lhroom<0.33\textheight\newpage\setlength\lhroom{0.95\textheight}\fi\ifdim\lhroom>0.95\textheight\setlength\lhroom{0.95\textheight}\fi\noindent\fcolorbox{rule}{white}{\includegraphics[width=\dimexpr\linewidth-2\fboxsep-2\fboxrule\relax,height=\dimexpr\lhroom-2\fboxsep\relax,keepaspectratio]{#1}}\par}
\begin{document}
\thispagestyle{empty}
{\small ${texText(course)} \textperiodcentered{} marked attempt}\par\vspace{2mm}
{\LARGE\bfseries ${texText(paper.title)}\par}\vspace{3mm}
{\Huge\color{markred}\bfseries ${total} / ${max}}\par\vspace{4mm}
${mdToTex(attempt.summary)}\par\vspace{4mm}
{\small\begin{tabularx}{\linewidth}{@{}l l l X@{}}
\toprule
\textbf{Q} & \textbf{Marks} & \textbf{Time} & \textbf{Mistakes} \\
\midrule
${rows}
\bottomrule
\end{tabularx}}
${scans.length ? `${scans.map((f) => String.raw`\newpage\begin{center}\includegraphics[width=\linewidth,height=0.97\textheight,keepaspectratio]{${f}}\end{center}`).join("\n")}
\newpage
{\Large\bfseries Feedback by question}\par
${questions}` : questions}
\end{document}
`;
}

/** Typeset `source`; `files` (images) are written next to it first. */
export async function compileTex(source: string, files: Record<string, Buffer> = {}): Promise<Buffer> {
	const pdflatex = findPdflatex();
	if (!pdflatex) throw new LatexError("No LaTeX found (pdflatex). Install MacTeX, BasicTeX or TinyTeX.");
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-paper-"));
	try {
		fs.writeFileSync(path.join(dir, "paper.tex"), source);
		for (const [name, bytes] of Object.entries(files)) fs.writeFileSync(path.join(dir, path.basename(name)), bytes);
		const bin = path.dirname(fs.realpathSync(pdflatex));
		const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH ?? "/usr/bin:/bin"}`, openin_any: "p", openout_any: "p", shell_escape: "f" };
		const run = () => new Promise<void>((resolve, reject) => {
			execFile(pdflatex, ["-interaction=nonstopmode", "-halt-on-error", "-no-shell-escape", "paper.tex"], { cwd: dir, env, timeout: 90_000, maxBuffer: 8 * 1024 * 1024 }, (error) => error ? reject(error) : resolve());
		});
		try { await run(); }
		catch {
			const log = fs.existsSync(path.join(dir, "paper.log")) ? fs.readFileSync(path.join(dir, "paper.log"), "latin1") : "";
			const bang = log.split("\n").findIndex((l) => l.startsWith("!"));
			const lines = source.split("\n");
			const at = /l\.(\d+)/.exec(log.slice(log.indexOf("\n!")))?.[1];
			const context = at ? lines.slice(Math.max(0, Number(at) - 2), Number(at) + 1).join("\n") : "";
			throw new LatexError(`LaTeX could not typeset the paper: ${bang >= 0 ? log.split("\n").slice(bang, bang + 3).join(" ").trim() : "unknown error"}${context ? `\nAround:\n${context}` : ""}\nFix the LaTeX in that question (standard amsmath only; no custom packages) and try again.`);
		}
		return fs.readFileSync(path.join(dir, "paper.pdf"));
	} finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
