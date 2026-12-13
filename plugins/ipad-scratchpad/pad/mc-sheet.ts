/**
 * MC pages (LOCAL PATCH mc-pages, Issac's copy): an exam paper's
 * multiple-choice questions printed several to a page that the learner writes
 * on, circling answers like on a real paper. One tab holds the whole page;
 * writing in a question's band down the page counts toward that question's
 * clock.
 */
import type { PadSheet } from "../src/shared.ts";

/** The MC page a question is printed on, if any. */
export function sheetOf(sheets: readonly PadSheet[] | undefined, n: number): PadSheet | undefined {
	return sheets?.find((s) => s.slots.some((sl) => sl.n === n));
}

/** The paper's tabs: a question on its own, or an MC page's questions. Each
 *  tab is opened through its first question (`index` into `questions`). */
export function paperUnits(questions: readonly { n: number }[], sheets: readonly PadSheet[] | undefined): { index: number; ns: number[] }[] {
	const units: { index: number; ns: number[] }[] = [];
	questions.forEach((q, index) => {
		const sheet = sheetOf(sheets, q.n);
		if (!sheet) units.push({ index, ns: [q.n] });
		else if (sheet.slots[0]!.n === q.n) units.push({ index, ns: sheet.slots.map((sl) => sl.n) });
	});
	return units;
}

/** The question whose band holds page height `y` (bands cover the page). */
export function questionAt(sheet: PadSheet, y: number): number {
	return (sheet.slots.find((sl) => y >= sl.top && y < sl.bottom) ?? (y < sheet.slots[0]!.top ? sheet.slots[0]! : sheet.slots.at(-1)!)).n;
}

/** "Q3" or "Q1–5". */
export function unitLabel(ns: readonly number[]): string {
	return ns.length > 1 ? `Q${ns[0]}–${ns.at(-1)}` : `Q${ns[0]}`;
}

const rgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];

/** Recolor black-on-white print to the pad's colors (white → paper, black →
 *  ink), in place: dark mode shows the questions light on dark. */
export function tintPrint(data: Uint8ClampedArray, paper: string, ink: string): void {
	const p = rgb(paper), k = rgb(ink);
	for (let i = 0; i < data.length; i += 4) {
		const v = (data[i]! + data[i + 1]! + data[i + 2]!) / 765;
		data[i] = k[0] + (p[0] - k[0]) * v;
		data[i + 1] = k[1] + (p[1] - k[1]) * v;
		data[i + 2] = k[2] + (p[2] - k[2]) * v;
	}
}
