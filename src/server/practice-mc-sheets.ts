/**
 * LOCAL PATCH (mc-pages): iPad mode prints multiple-choice questions several
 * to a page, like a real exam paper, instead of one question over a blank
 * page. Consecutive MC questions share a page (at most five); the room left
 * over is split equally under them as rough space. The page image is the
 * questions' own LaTeX renders (ipad-pages/q<n>.png) stacked on a blank page
 * the size of the pad's pages.
 */
import { SHEET_H, SHEET_W, type McSheet } from "../core/practice.ts";

export const SHEET_MAX_QUESTIONS = 5;
/** Page margins and the least rough space under a question, in page units
 *  (1000 units = an A4 width, so 100 units ≈ 21 mm). */
export const SHEET_TOP = 50, SHEET_BOTTOM = 40, SHEET_SIDE = 100, SHEET_MIN_SPACE = 60;
const CONTENT_W = SHEET_W - 2 * SHEET_SIDE;
const USABLE_H = SHEET_H - SHEET_TOP - SHEET_BOTTOM;

export interface SheetQuestion { n: number; mc: boolean; width: number; height: number }
/** A planned page: its questions with where each image goes (page units). */
export interface SheetPlan extends McSheet { place: { n: number; y: number; height: number }[] }

/** Group consecutive MC questions into pages and lay each page out. Non-MC
 *  questions are left out (they keep a page each). */
export function planSheets(questions: SheetQuestion[]): SheetPlan[] {
	const runs: SheetQuestion[][] = [];
	let run: SheetQuestion[] = [];
	for (const q of questions) {
		if (q.mc) run.push(q);
		else if (run.length) { runs.push(run); run = []; }
	}
	if (run.length) runs.push(run);
	const plans: SheetPlan[] = [];
	for (const group of runs) {
		let i = 0;
		while (i < group.length) {
			const page: { n: number; height: number }[] = [];
			let used = 0;
			while (i < group.length && page.length < SHEET_MAX_QUESTIONS) {
				const q = group[i]!;
				// A question taller than a page with its rough space is shrunk to fit.
				const height = Math.min((q.height * CONTENT_W) / q.width, USABLE_H - SHEET_MIN_SPACE);
				if (page.length && used + height + (page.length + 1) * SHEET_MIN_SPACE > USABLE_H) break;
				page.push({ n: q.n, height }); used += height; i++;
			}
			const space = (USABLE_H - used) / page.length;
			let y = SHEET_TOP;
			const place = page.map((q) => { const at = { n: q.n, y, height: q.height }; y += q.height + space; return at; });
			const slots = place.map((q, k) => ({
				n: q.n,
				top: k === 0 ? 0 : Math.round(q.y),
				bottom: k === place.length - 1 ? SHEET_H : Math.round(place[k + 1]!.y),
			}));
			plans.push({ id: `mc${plans.length + 1}`, slots, place });
		}
	}
	return plans;
}

/** The page image: the questions' PNGs placed on a white page, `pxPerUnit`
 *  pixels per page unit. */
export async function composeSheet(plan: SheetPlan, images: Map<number, { png: Buffer; width: number; height: number }>, pxPerUnit = 1.9): Promise<Buffer> {
	const parts = plan.place.map((q) => {
		const img = images.get(q.n);
		if (!img) throw new Error(`No image for question ${q.n}.`);
		const width = (img.width * q.height) / img.height;
		return `<image x="${(SHEET_SIDE + (CONTENT_W - width) / 2).toFixed(1)}" y="${q.y.toFixed(1)}" width="${width.toFixed(1)}" height="${q.height.toFixed(1)}" href="data:image/png;base64,${img.png.toString("base64")}"/>`;
	}).join("");
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SHEET_W} ${SHEET_H}" width="${SHEET_W}" height="${SHEET_H}"><rect width="${SHEET_W}" height="${SHEET_H}" fill="#ffffff"/>${parts}</svg>`;
	const { Resvg } = await import("@resvg/resvg-js");
	return Buffer.from(new Resvg(svg, { fitTo: { mode: "width", value: Math.round(SHEET_W * pxPerUnit) } }).render().asPng());
}

/** Width and height of a PNG from its header. */
export function pngDimensions(png: Buffer): { width: number; height: number } {
	if (png.length < 24 || png.readUInt32BE(12) !== 0x49484452) throw new Error("Not a PNG.");
	return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}
