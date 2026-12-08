/**
 * Scribble to erase (as in GoodNotes): scrub back and forth over ink and the
 * ink under the scribble is erased, along with the scribble itself.
 *
 * A stroke counts as a scribble when it is a run of back-and-forth passes:
 *  - its motion runs mostly along one axis (the passes' direction),
 *  - along that axis it turns back at least MIN_TURNS times, each pass
 *    covering a good share of the scribble's height, and
 *  - consecutive passes point (nearly) opposite ways.
 * That keeps ordinary writing out: W, M and N turn too few times or at too
 * wide an angle, and wavy or looped letters don't reverse along one axis.
 *
 * What it erases: strokes lying mostly inside the scribbled area that the
 * scribble runs over at least twice, plus, alongside those, strokes in the
 * area it touched once or that sit wholly inside it (the dot of an i). A long
 * line the scribble merely crosses survives. Writing that happens to clip a
 * mark once erases nothing. With nothing under it, a scribble is just ink.
 */
import { widthAt, type InkPoint, type InkStroke } from "./ink.ts";

interface P { x: number; y: number }

const STEP = 2; // resampling step, page units (1 unit ≈ 0.16 mm)
const MIN_TURNS = 4; // five passes or more
const MIN_HEIGHT = 12; // the passes must be at least ~2 mm long
const MIN_AXIS_SHARE = 0.5; // how much of the motion runs along the pass axis
const OPPOSITE_COS = -0.5; // consecutive passes at least 120° apart
const OPPOSITE_SHARE = 0.8;
const MIN_INSIDE = 0.5; // share of a stroke inside the scribbled area
const WHOLLY_INSIDE = 0.9;
const MIN_PASSES_OVER = 2; // a stroke the scribble runs over this often is being scrubbed

/** Points every `step` units along the line (the ends included). */
export function resample(points: readonly P[], step: number): P[] {
	if (!points.length) return [];
	const out: P[] = [{ x: points[0]!.x, y: points[0]!.y }];
	let carry = 0;
	for (let i = 1; i < points.length; i++) {
		const a = points[i - 1]!, b = points[i]!;
		const seg = Math.hypot(b.x - a.x, b.y - a.y);
		let at = 0;
		while (seg > 0 && carry + seg - at >= step) {
			at += step - carry; carry = 0;
			const f = at / seg;
			out.push({ x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f });
		}
		carry += seg - at;
	}
	const last = points[points.length - 1]!;
	if (carry > step * 0.25) out.push({ x: last.x, y: last.y });
	return out;
}

/** Indices (into `r`) where the scribble turns back, or null when it isn't one. */
export function scribbleTurns(points: readonly P[]): number[] | null {
	const r = resample(points, STEP);
	if (r.length < 12) return null;
	// The axis the motion runs along: the principal direction of the steps.
	let sxx = 0, sxy = 0, syy = 0;
	for (let i = 1; i < r.length; i++) {
		const dx = r[i]!.x - r[i - 1]!.x, dy = r[i]!.y - r[i - 1]!.y;
		sxx += dx * dx; sxy += dx * dy; syy += dy * dy;
	}
	const spread = Math.hypot(sxx - syy, 2 * sxy), total = sxx + syy;
	if (total === 0 || spread / total < MIN_AXIS_SHARE) return null;
	const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
	const ux = Math.cos(angle), uy = Math.sin(angle);
	const s = r.map((p) => p.x * ux + p.y * uy);
	const range = Math.max(...s) - Math.min(...s);
	if (range < MIN_HEIGHT) return null;
	// Turning points along the axis, with hysteresis so wobble isn't a turn.
	const h = Math.max(6, 0.35 * range);
	const turns: number[] = [];
	let dir = 0, ext = 0;
	for (let i = 1; i < s.length; i++) {
		const v = s[i]!;
		if (dir === 0) {
			if (v - s[0]! >= h) { dir = 1; ext = i; } else if (s[0]! - v >= h) { dir = -1; ext = i; }
		} else if (dir === 1) {
			if (v >= s[ext]!) ext = i;
			else if (s[ext]! - v >= h) { turns.push(ext); dir = -1; ext = i; }
		} else {
			if (v <= s[ext]!) ext = i;
			else if (v - s[ext]! >= h) { turns.push(ext); dir = 1; ext = i; }
		}
	}
	if (turns.length < MIN_TURNS) return null;
	// Consecutive passes must run (nearly) opposite ways. A short lead-in or
	// tail (lifting mid-pass) isn't a pass.
	const anchors = [0, ...turns, r.length - 1];
	const passes: P[] = [];
	for (let k = 1; k < anchors.length; k++) {
		const a = r[anchors[k - 1]!]!, b = r[anchors[k]!]!;
		if (Math.abs(s[anchors[k]!]! - s[anchors[k - 1]!]!) >= h) passes.push({ x: b.x - a.x, y: b.y - a.y });
	}
	let opposite = 0;
	for (let k = 1; k < passes.length; k++) {
		const a = passes[k - 1]!, b = passes[k]!;
		if ((a.x * b.x + a.y * b.y) / (Math.hypot(a.x, a.y) * Math.hypot(b.x, b.y)) < OPPOSITE_COS) opposite++;
	}
	return passes.length > 1 && opposite / (passes.length - 1) >= OPPOSITE_SHARE ? turns : null;
}

/** Convex hull, counter-clockwise (monotone chain). */
function hull(points: readonly P[]): P[] {
	const pts = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
	if (pts.length < 3) return pts;
	const cross = (o: P, a: P, b: P) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
	const lower: P[] = [], upper: P[] = [];
	for (const p of pts) {
		while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) lower.pop();
		lower.push(p);
	}
	for (let i = pts.length - 1; i >= 0; i--) {
		const p = pts[i]!;
		while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) upper.pop();
		upper.push(p);
	}
	return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** Inside the convex polygon grown by `margin`. */
function inside(poly: readonly P[], p: P, margin: number): boolean {
	for (let i = 0; i < poly.length; i++) {
		const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
		const len = Math.hypot(b.x - a.x, b.y - a.y);
		if (len === 0) continue;
		// Counter-clockwise: the outside is to the right of each edge.
		if (((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / len < -margin) return false;
	}
	return true;
}

/**
 * The ids of the strokes this scribble erases. Empty when the stroke is not a
 * scribble or has no ink under it, in which case it is kept as ink.
 */
export function scribbleTargets(scribble: Pick<InkStroke, "size" | "pen"> & { points: readonly InkPoint[] }, strokes: readonly InkStroke[]): string[] {
	if (!scribbleTurns(scribble.points)) return [];
	const path = resample(scribble.points, STEP);
	const area = hull(path);
	if (area.length < 3) return [];
	const half = widthAt(scribble, 1) / 2;
	let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
	for (const p of area) { minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y); }
	const scrubbed: string[] = [], covered: string[] = [];
	for (const stroke of strokes) {
		if (!stroke.points.length) continue;
		const reach = half + widthAt(stroke, 1) / 2 + 3;
		const samples = stroke.points.length === 1 ? [stroke.points[0]!] : resample(stroke.points, 3);
		if (samples.every((p) => p.x < minX - reach || p.x > maxX + reach || p.y < minY - reach || p.y > maxY + reach)) continue;
		const share = samples.filter((p) => inside(area, p, half + 2)).length / samples.length;
		if (share < MIN_INSIDE) continue;
		// How many separate times the scribble runs over this stroke.
		let passes = 0, over = false;
		for (const q of path) {
			const now = samples.some((p) => Math.hypot(p.x - q.x, p.y - q.y) <= reach + STEP / 2);
			if (now && !over) passes++;
			over = now;
		}
		if (passes >= MIN_PASSES_OVER) scrubbed.push(stroke.id);
		else if (passes > 0 || share >= WHOLLY_INSIDE) covered.push(stroke.id);
	}
	// Only a real scrub erases: something must be run over back and forth.
	// Writing that clips a mark once (or a mark sitting in a word's loop) is
	// never enough on its own.
	return scrubbed.length ? [...scrubbed, ...covered] : [];
}
