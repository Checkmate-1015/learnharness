/**
 * Lasso selection maths (as in GoodNotes): loop around ink to select it, then
 * move it, or drag a corner to resize it. Resizing scales the ink's
 * thickness with it, so a shrunk derivation still looks handwritten.
 * Pure functions: pad.ts owns the pointer handling and drawing.
 */
import { PAGE_H, PAGE_W, widthAt, type InkStroke } from "./ink.ts";
import { resample } from "./scribble.ts";

interface P { x: number; y: number }
export interface Box { x: number; y: number; w: number; h: number }
export type Corner = "nw" | "ne" | "sw" | "se";
/** p → o + (p − o)·scale + d */
export interface Transform { ox: number; oy: number; scale: number; dx: number; dy: number }
export const IDENTITY: Transform = { ox: 0, oy: 0, scale: 1, dx: 0, dy: 0 };

/** Share of a stroke that must sit inside the loop for it to be selected. */
const MIN_INSIDE = 0.5;
const MIN_SIZE = 0.1, MAX_SIZE = 60;
/** The selection can't shrink below this (page units, ~1.6 mm) or grow past 10×. */
const MIN_SIDE = 10, MAX_SCALE = 10;

/** Even–odd ray cast; the loop closes itself. */
export function pointInPolygon(poly: readonly P[], p: P): boolean {
	let inside = false;
	for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
		const a = poly[i]!, b = poly[j]!;
		if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
	}
	return inside;
}

/** The strokes a lasso loop selects: those lying mostly inside it. */
export function lassoSelect(loop: readonly P[], strokes: readonly InkStroke[]): string[] {
	if (loop.length < 3) return [];
	let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
	for (const p of loop) { minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y); }
	if (maxX - minX < 4 && maxY - minY < 4) return []; // a tap, not a loop
	const picked: string[] = [];
	for (const stroke of strokes) {
		if (!stroke.points.length) continue;
		const samples = stroke.points.length === 1 ? [stroke.points[0]!] : resample(stroke.points, 3);
		let inside = 0;
		for (const p of samples) if (p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY && pointInPolygon(loop, p)) inside++;
		if (inside / samples.length >= MIN_INSIDE) picked.push(stroke.id);
	}
	return picked;
}

/** The ink's extent, line thickness included. */
export function strokesBox(strokes: readonly InkStroke[]): Box | null {
	let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
	for (const stroke of strokes) for (const p of stroke.points) {
		const r = widthAt(stroke, p.p) / 2;
		minX = Math.min(minX, p.x - r); minY = Math.min(minY, p.y - r);
		maxX = Math.max(maxX, p.x + r); maxY = Math.max(maxY, p.y + r);
	}
	return Number.isFinite(minX) ? { x: minX, y: minY, w: maxX - minX, h: maxY - minY } : null;
}

export function mapBox(box: Box, t: Transform): Box {
	return { x: t.ox + (box.x - t.ox) * t.scale + t.dx, y: t.oy + (box.y - t.oy) * t.scale + t.dy, w: box.w * t.scale, h: box.h * t.scale };
}

/** A moved/resized copy of a stroke, under a new id (so "edited since attach" notices). */
export function transformStroke(stroke: InkStroke, t: Transform, id: string): InkStroke {
	return {
		...stroke, id,
		size: Math.min(MAX_SIZE, Math.max(MIN_SIZE, stroke.size * t.scale)),
		points: stroke.points.map((p) => ({ x: t.ox + (p.x - t.ox) * t.scale + t.dx, y: t.oy + (p.y - t.oy) * t.scale + t.dy, p: p.p })),
	};
}

export const OPPOSITE: Record<Corner, Corner> = { nw: "se", ne: "sw", sw: "ne", se: "nw" };

// ── The lasso outline ─────────────────────────────────────────────────────────
// The selection keeps the loop you drew (closed back to its start) as its
// outline: it travels and scales with the ink, and only a touch inside it
// grabs the selection.

/** The drawn loop, evened out and closed (the last point joins the first). */
export function closeLoop(points: readonly P[], step = 3): P[] {
	const loop = resample(points, step);
	return loop.length >= 3 ? loop : [];
}

/** The resize handles: the outline's points nearest its bounding box's corners,
 *  so they sit on the loop itself. */
export function outlineHandles(outline: readonly P[]): Record<Corner, P> | null {
	if (outline.length < 3) return null;
	let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
	for (const p of outline) { minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y); }
	const nearest = (cx: number, cy: number): P => {
		let best = outline[0]!, bestD = Infinity;
		for (const p of outline) { const d = (p.x - cx) ** 2 + (p.y - cy) ** 2; if (d < bestD) { bestD = d; best = p; } }
		return { x: best.x, y: best.y };
	};
	return { nw: nearest(minX, minY), ne: nearest(maxX, minY), sw: nearest(minX, maxY), se: nearest(maxX, maxY) };
}

export const transformPoints = (points: readonly P[], t: Transform): P[] =>
	points.map((p) => ({ x: t.ox + (p.x - t.ox) * t.scale + t.dx, y: t.oy + (p.y - t.oy) * t.scale + t.dy }));

/**
 * Dragging the `handle` toward `to`: a uniform scale about the opposite handle
 * `anchor`, so the anchor stays put and the dragged handle follows the pointer
 * along the line between them. `ink` is the selected ink's extent, which
 * can't shrink below ~1.6 mm or grow past 10×.
 */
export function resizeTransform(anchor: P, handle: P, to: P, ink: Box): Transform {
	const vx = handle.x - anchor.x, vy = handle.y - anchor.y, len2 = vx * vx + vy * vy;
	if (len2 < 1e-9) return IDENTITY;
	let scale = ((to.x - anchor.x) * vx + (to.y - anchor.y) * vy) / len2;
	scale = Math.min(MAX_SCALE, Math.max(MIN_SIDE / Math.max(ink.w, ink.h, 1e-9), scale));
	return { ox: anchor.x, oy: anchor.y, scale, dx: 0, dy: 0 };
}

/** A move by (dx, dy) that keeps the selection's centre on the page. */
export function moveTransform(box: Box, dx: number, dy: number): Transform {
	const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
	return {
		ox: 0, oy: 0, scale: 1,
		dx: Math.min(PAGE_W - cx, Math.max(-cx, dx)),
		dy: Math.min(PAGE_H - cy, Math.max(-cy, dy)),
	};
}

export const isIdentity = (t: Transform) => t.scale === 1 && t.dx === 0 && t.dy === 0;
