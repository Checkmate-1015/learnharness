/**
 * The question card's Markdown: the subset teachers' questions use —
 * paragraphs, **bold**, *italic*, `code`, headings, lists and GFM tables.
 * Math spans are lifted out first (so a `|` or `*` inside `$…$` is never read
 * as Markdown) and put back as plain text for KaTeX's auto-render.
 * Everything is HTML-escaped; no raw HTML from the question gets through.
 */
const MATH = /(\$\$[\s\S]+?\$\$|\$[^$\n]+?\$|\\\([\s\S]+?\\\)|\\\[[\s\S]+?\\\])/g;
const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function markdownToHtml(text: string): string {
	const math: string[] = [];
	const source = text.replace(/\r\n?/g, "\n").replace(MATH, (m) => `\u0000${math.push(m) - 1}\u0000`);
	return blocks(source).replace(/\u0000(\d+)\u0000/g, (_, i: string) => escapeHtml(math[Number(i)]!));
}

function inline(text: string): string {
	const code: string[] = [];
	let out = escapeHtml(text).replace(/`([^`\n]+)`/g, (_, c: string) => `\u0001${code.push(c) - 1}\u0001`);
	out = out
		.replace(/\*\*([^*\n]+?)\*\*/g, "<strong>$1</strong>")
		.replace(/__([^_\n]+?)__/g, "<strong>$1</strong>")
		.replace(/(^|[^*\w])\*([^*\s](?:[^*\n]*?[^*\s])?)\*(?!\*)/g, "$1<em>$2</em>")
		.replace(/(^|[^_\w])_([^_\s](?:[^_\n]*?[^_\s])?)_(?![_\w])/g, "$1<em>$2</em>");
	return out.replace(/\u0001(\d+)\u0001/g, (_, i: string) => `<code>${code[Number(i)]!}</code>`);
}

// ── Tables (GitHub-flavoured) ─────────────────────────────────────────────────
const DELIMITER_CELL = /^\s*:?-+:?\s*$/;
/** Cells of one table row: outer pipes are optional, `\|` is a literal pipe. */
function cells(line: string): string[] {
	let row = line.trim();
	if (row.startsWith("|")) row = row.slice(1);
	if (row.endsWith("|") && !row.endsWith("\\|")) row = row.slice(0, -1);
	return row.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
}
function isDelimiterRow(line: string, columns: number): boolean {
	if (!line.includes("-")) return false;
	const row = cells(line);
	return row.length === columns && row.every((c) => DELIMITER_CELL.test(c));
}
function table(header: string[], delimiter: string, rows: string[]): string {
	const align = cells(delimiter).map((c) => {
		const left = c.startsWith(":"), right = c.endsWith(":");
		return left && right ? "center" : right ? "right" : left ? "left" : "";
	});
	const cell = (tag: "th" | "td", content: string, i: number) =>
		`<${tag}${align[i] ? ` style="text-align:${align[i]}"` : ""}>${inline(content)}</${tag}>`;
	const body = rows.map((line) => {
		const row = cells(line);
		return `<tr>${header.map((_, i) => cell("td", row[i] ?? "", i)).join("")}</tr>`;
	}).join("");
	return `<div class="pad-md-table"><table><thead><tr>${header.map((h, i) => cell("th", h, i)).join("")}</tr></thead>${body ? `<tbody>${body}</tbody>` : ""}</table></div>`;
}

// ── Blocks ────────────────────────────────────────────────────────────────────
const BULLET = /^\s*[-*+]\s+(.*)$/;
const NUMBERED = /^\s*(\d+)[.)]\s+(.*)$/;
const HEADING = /^\s*#{1,6}\s+(.*?)\s*#*\s*$/;

function blocks(source: string): string {
	const lines = source.split("\n");
	const out: string[] = [];
	let paragraph: string[] = [];
	const flush = () => { if (paragraph.length) out.push(`<p>${paragraph.map(inline).join("<br>")}</p>`); paragraph = []; };
	const startsTable = (i: number) => {
		const line = lines[i]!;
		return line.includes("|") && i + 1 < lines.length && isDelimiterRow(lines[i + 1]!, cells(line).length);
	};
	for (let i = 0; i < lines.length;) {
		const line = lines[i]!;
		if (!line.trim()) { flush(); i++; continue; }
		if (startsTable(i)) {
			flush();
			const header = cells(line), delimiter = lines[i + 1]!;
			const rows: string[] = [];
			i += 2;
			// As in GFM: rows run to the next blank line or block (a pipe-less
			// line straight after a table is still a row, as on the Mac).
			while (i < lines.length && lines[i]!.trim() && !HEADING.test(lines[i]!) && !BULLET.test(lines[i]!) && !NUMBERED.test(lines[i]!)) rows.push(lines[i++]!);
			out.push(table(header, delimiter, rows));
			continue;
		}
		const heading = HEADING.exec(line);
		if (heading) { flush(); out.push(`<p class="pad-md-heading">${inline(heading[1]!)}</p>`); i++; continue; }
		const ordered = NUMBERED.test(line);
		if (ordered || BULLET.test(line)) {
			flush();
			const items: string[] = [];
			const first = ordered ? Number(NUMBERED.exec(line)![1]) : 1;
			while (i < lines.length) {
				const current = lines[i]!;
				const match = ordered ? NUMBERED.exec(current) : BULLET.exec(current);
				if (match) { items.push(ordered ? match[2]! : match[1]!); i++; continue; }
				// An indented line continues the item above it.
				if (items.length && /^\s{2,}\S/.test(current)) { items[items.length - 1] += `\n${current.trim()}`; i++; continue; }
				break;
			}
			const tag = ordered ? "ol" : "ul";
			const start = ordered && first !== 1 ? ` start="${first}"` : "";
			out.push(`<${tag}${start}>${items.map((item) => `<li>${item.split("\n").map(inline).join("<br>")}</li>`).join("")}</${tag}>`);
			continue;
		}
		paragraph.push(line);
		i++;
	}
	flush();
	return out.join("");
}
