/**
 * Pure ink model for the iPad pad: no DOM except the 2D context passed in.
 *
 * Pen feel comes from three pieces:
 *  1. Lag-free smoothing along the line's shape (both-sided Gaussian by
 *     distance), set by the Stabilization slider. Nothing is time-based.
 *  2. Centripetal Catmull–Rom curves through the points, so sparse samples on
 *     a fast curve still draw a round curve instead of corners.
 *  3. perfect-freehand (steveruizok/perfect-freehand, MIT) for the fountain
 *     pen's pressure-varying outline, filled in one pass.
 * The live line always reaches the Pencil tip.
 */
import { getStroke } from "perfect-freehand";

/** Page geometry in page units (A4 portrait proportions). */
export const PAGE_W = 1000;
export const PAGE_H = 1414;

export interface InkPoint { x: number; y: number; p: number }
export type InkColor = "ink" | "blue" | "red" | "green";
export type PenKind = "ballpoint" | "fountain";
export interface InkStroke { id: string; color: InkColor; size: number; pen: PenKind; points: InkPoint[] }

export const SIZE_MIN = 0.5;
export const SIZE_MAX = 10;

/** Screen palettes follow the app theme; exports are always dark ink on white
 *  paper, the most legible form for the teacher to read. */
export const PALETTES = {
	dark: { paper: "#1c1c1c", ink: "#e6e6e6", blue: "#7aa2ff", red: "#ff7b72", green: "#5fd38d" },
	light: { paper: "#ffffff", ink: "#141414", blue: "#1d4ed8", red: "#dc2626", green: "#15803d" },
	export: { paper: "#ffffff", ink: "#111111", blue: "#1d4ed8", red: "#c81e1e", green: "#15803d" },
} as const;
export type Palette = (typeof PALETTES)[keyof typeof PALETTES];

// ── Input smoothing ───────────────────────────────────────────────────────────
//
// Smoothing works on the SHAPE of the line only (distance along it), never on
// time: it cannot lag, and it doesn't depend on how Safari timestamps Pencil
// samples. Each point is averaged with its neighbours on both sides, so the
// ink right under the nib is raw and settles smooth a moment later.

/** Points closer than this (page units, ≈0.1 mm) add no shape, only noise. */
const MIN_STEP = 0.6;
/** Pressure is noisier than position: always smoothed over ≈0.6 mm. */
const PRESSURE_SIGMA = 4;

/** Stabilization slider (0–1) → smoothing width in page units (1 ≈ 0.16 mm).
 *  0 is your raw line with only pixel-rounding fuzz removed (halves the
 *  staircase; rounding under 0.2 mm, too small to see); the curve rises slowly
 *  so low settings stay light; 1 smooths over ≈1 mm. */
export function trailSigma(amount: number): number {
	const s = Math.min(1, Math.max(0, amount));
	return 1 + 5 * Math.pow(s, 1.5);
}

/** Smoothed point i of pts (cumulative lengths s, total length `total`).
 *  The window shrinks symmetrically near the ends, so ends stay exact. */
function smoothedAt(pts: readonly InkPoint[], s: ArrayLike<number>, i: number, total: number, sigma: number): InkPoint {
	const room = Math.min(s[i]!, total - s[i]!);
	const half = Math.min(3 * sigma, room), halfP = Math.min(3 * PRESSURE_SIGMA, room), reach = Math.max(half, halfP);
	const k = 1 / (2 * sigma * sigma), kp = 1 / (2 * PRESSURE_SIGMA * PRESSURE_SIGMA);
	let w = 0, x = 0, y = 0, wp = 0, p = 0;
	const take = (j: number, d: number) => {
		if (d <= half) { const wt = Math.exp(-d * d * k); w += wt; x += wt * pts[j]!.x; y += wt * pts[j]!.y; }
		if (d <= halfP) { const wt = Math.exp(-d * d * kp); wp += wt; p += wt * pts[j]!.p; }
	};
	for (let j = i; j >= 0 && s[i]! - s[j]! <= reach; j--) take(j, s[i]! - s[j]!);
	for (let j = i + 1; j < pts.length && s[j]! - s[i]! <= reach; j++) take(j, s[j]! - s[i]!);
	return { x: x / w, y: y / w, p: p / wp };
}

function lengths(pts: readonly InkPoint[]): number[] {
	const s = [0];
	for (let i = 1; i < pts.length; i++) s.push(s[i - 1]! + Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y));
	return s;
}

/** Smooth a whole line (both-sided Gaussian along its length). */
export function smoothTrail(pts: readonly InkPoint[], sigma: number): InkPoint[] {
	if (pts.length < 3) return pts.map((p) => ({ ...p }));
	const s = lengths(pts), total = s.at(-1)!;
	return pts.map((_, i) => smoothedAt(pts, s, i, total, sigma));
}

/** One stroke being written: raw samples, smoothed for drawing. Points far
 *  enough behind the nib can no longer change and are cached, so long strokes
 *  stay cheap to redraw on every sample. */
export class InkInput {
	readonly points: InkPoint[] = [];
	private readonly arc: number[] = [];
	private readonly settled: InkPoint[] = [];
	private readonly sigma: number;
	private readonly reach: number;
	private tip: InkPoint | undefined;
	constructor(amount: number) {
		this.sigma = trailSigma(amount);
		this.reach = 3 * Math.max(this.sigma, PRESSURE_SIGMA);
	}
	add(raw: InkPoint): void {
		this.tip = { ...raw };
		const last = this.points.at(-1);
		if (!last) { this.points.push({ ...raw }); this.arc.push(0); return; }
		const d = Math.hypot(raw.x - last.x, raw.y - last.y);
		if (d < MIN_STEP) return;
		this.points.push({ ...raw }); this.arc.push(this.arc.at(-1)! + d);
	}
	private build(end: InkPoint | undefined): InkPoint[] {
		const pts = this.points, arc = this.arc, last = pts.at(-1);
		if (!last) return [];
		const known = arc.at(-1)!;
		while (this.settled.length < pts.length && known - arc[this.settled.length]! >= this.reach)
			this.settled.push(smoothedAt(pts, arc, this.settled.length, known, this.sigma));
		let all: readonly InkPoint[] = pts, s: readonly number[] = arc;
		const gap = end ? Math.hypot(end.x - last.x, end.y - last.y) : 0;
		if (end && gap >= MIN_STEP) { all = [...pts, { ...end, p: last.p }]; s = [...arc, known + gap]; }
		const total = s.at(-1)!, out = this.settled.slice();
		for (let i = out.length; i < all.length; i++) out.push(smoothedAt(all, s, i, total, this.sigma));
		return out;
	}
	/** What to draw while the pen is down: reaches the Pencil tip. */
	live(): InkPoint[] { return this.build(this.tip); }
	/** Final geometry when the pen lifts: ends where the Pencil left. */
	finish(lift?: InkPoint): InkPoint[] { return this.build(lift ?? this.tip); }
}

// ── Geometry ──────────────────────────────────────────────────────────────────

/** Ballpoint keeps an even line; fountain swells with pencil pressure
 *  (the same radius rule perfect-freehand uses at FOUNTAIN_THINNING). */
const FOUNTAIN_THINNING = 0.6;
export function widthAt(stroke: Pick<InkStroke, "size" | "pen">, pressure: number): number {
	if (stroke.pen === "ballpoint") return stroke.size;
	const p = Math.min(1, Math.max(0, pressure));
	return 2 * stroke.size * (0.5 - FOUNTAIN_THINNING * (0.5 - p));
}

type Bezier = [c1x: number, c1y: number, c2x: number, c2y: number];
/** Cubic Bézier controls for the centripetal Catmull–Rom piece p1→p2. */
function controls(p0: InkPoint, p1: InkPoint, p2: InkPoint, p3: InkPoint): Bezier {
	const d1 = Math.sqrt(Math.hypot(p1.x - p0.x, p1.y - p0.y)), d2 = Math.sqrt(Math.hypot(p2.x - p1.x, p2.y - p1.y));
	const d3 = Math.sqrt(Math.hypot(p3.x - p2.x, p3.y - p2.y));
	let c1x = p1.x, c1y = p1.y, c2x = p2.x, c2y = p2.y;
	if (d1 > 1e-6 && d2 > 1e-6) {
		const k = 3 * d1 * (d1 + d2), a = d1 * d1, b = d2 * d2, m = 2 * a + 3 * d1 * d2 + b;
		c1x = (a * p2.x - b * p0.x + m * p1.x) / k; c1y = (a * p2.y - b * p0.y + m * p1.y) / k;
	}
	if (d3 > 1e-6 && d2 > 1e-6) {
		const k = 3 * d3 * (d3 + d2), a = d3 * d3, b = d2 * d2, m = 2 * a + 3 * d3 * d2 + b;
		c2x = (a * p1.x - b * p3.x + m * p2.x) / k; c2y = (a * p1.y - b * p3.y + m * p2.y) / k;
	}
	return [c1x, c1y, c2x, c2y];
}
const at = (pts: readonly InkPoint[], i: number) => pts[Math.max(0, Math.min(pts.length - 1, i))]!;

/** Sample the curve through the points every `spacing` page units (pressure
 *  interpolated), for outlines that need dense input. */
export function densify(pts: readonly InkPoint[], spacing: number): InkPoint[] {
	if (pts.length < 3) return pts.map((p) => ({ ...p }));
	const out: InkPoint[] = [{ ...pts[0]! }];
	for (let i = 0; i < pts.length - 1; i++) {
		const p0 = at(pts, i - 1), p1 = pts[i]!, p2 = pts[i + 1]!, p3 = at(pts, i + 2);
		const [c1x, c1y, c2x, c2y] = controls(p0, p1, p2, p3);
		const steps = Math.max(1, Math.ceil(Math.hypot(p2.x - p1.x, p2.y - p1.y) / spacing));
		for (let s = 1; s <= steps; s++) {
			const t = s / steps, u = 1 - t;
			out.push({
				x: u * u * u * p1.x + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * p2.x,
				y: u * u * u * p1.y + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * p2.y,
				p: p1.p + (p2.p - p1.p) * t,
			});
		}
	}
	return out;
}

/** perfect-freehand is tuned for screen-pixel sizes (~16); page-unit pens are
 *  ~1–4, so outlines are computed at this scale and drawn back down. */
const FREEHAND_SCALE = 8;

function traceDot(g: CanvasRenderingContext2D, stroke: InkStroke, p: InkPoint): void {
	g.beginPath(); g.arc(p.x, p.y, Math.max(0.3, widthAt(stroke, Math.max(p.p, 0.35)) / 2), 0, Math.PI * 2); g.fill();
}

/** Draw one stroke from its points. `complete` = the pen has lifted. */
export function drawInk(g: CanvasRenderingContext2D, stroke: InkStroke, points: readonly InkPoint[], palette: Palette, complete: boolean): void {
	if (!points.length) return;
	g.fillStyle = g.strokeStyle = palette[stroke.color];
	if (points.length === 1) { traceDot(g, stroke, points[0]!); return; }
	if (stroke.pen === "ballpoint") {
		g.lineWidth = stroke.size; g.lineCap = "round"; g.lineJoin = "round";
		g.beginPath(); g.moveTo(points[0]!.x, points[0]!.y);
		for (let i = 0; i < points.length - 1; i++) {
			const p2 = points[i + 1]!, [c1x, c1y, c2x, c2y] = controls(at(points, i - 1), points[i]!, p2, at(points, i + 2));
			g.bezierCurveTo(c1x, c1y, c2x, c2y, p2.x, p2.y);
		}
		g.stroke();
		return;
	}
	const dense = densify(points, Math.max(0.5, stroke.size * 0.35));
	const outline = getStroke(dense.map((p) => [p.x * FREEHAND_SCALE, p.y * FREEHAND_SCALE, p.p]), {
		size: stroke.size * FREEHAND_SCALE, thinning: FOUNTAIN_THINNING, smoothing: 0.6, streamline: 0,
		simulatePressure: false, last: complete, start: { cap: true, taper: false }, end: { cap: true, taper: false },
	});
	if (outline.length < 3) { traceDot(g, stroke, points[0]!); return; }
	const k = 1 / FREEHAND_SCALE;
	g.beginPath();
	const first = outline[0]!, second = outline[1]!;
	g.moveTo(((first[0]! + second[0]!) / 2) * k, ((first[1]! + second[1]!) / 2) * k);
	// Quadratic curves through outline midpoints: a smooth closed edge.
	for (let i = 1; i < outline.length; i++) {
		const a = outline[i]!, b = outline[(i + 1) % outline.length]!;
		g.quadraticCurveTo(a[0]! * k, a[1]! * k, ((a[0]! + b[0]!) / 2) * k, ((a[1]! + b[1]!) / 2) * k);
	}
	g.quadraticCurveTo(first[0]! * k, first[1]! * k, ((first[0]! + second[0]!) / 2) * k, ((first[1]! + second[1]!) / 2) * k);
	g.closePath(); g.fill();
}

export function paintStroke(g: CanvasRenderingContext2D, stroke: InkStroke, palette: Palette): void {
	drawInk(g, stroke, stroke.points, palette, true);
}

/** Bounds of some ink in page units (for clearing only what was drawn). */
export function inkBounds(stroke: Pick<InkStroke, "size" | "pen">, points: readonly InkPoint[]): { x: number; y: number; w: number; h: number } | null {
	if (!points.length) return null;
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
	for (const p of points) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
	const pad = widthAt(stroke, 1) + 4; // curves bulge a little past their points
	return { x: x0 - pad, y: y0 - pad, w: x1 - x0 + 2 * pad, h: y1 - y0 + 2 * pad };
}

/** Paint a whole page into a context already scaled to page units. */
/** `background`: printed matter under the ink (LOCAL PATCH mc-pages: an MC
 *  page's questions), drawn over the whole page. */
export function paintPage(g: CanvasRenderingContext2D, strokes: readonly InkStroke[], palette: Palette, width: number, height: number, background?: CanvasImageSource | null): void {
	g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, g.canvas.width, g.canvas.height); g.restore();
	g.fillStyle = palette.paper; g.fillRect(0, 0, width, height);
	if (background) g.drawImage(background, 0, 0, width, height);
	for (const stroke of strokes) paintStroke(g, stroke, palette);
}

function segmentDistance(px: number, py: number, a: InkPoint, b: InkPoint): number {
	const dx = b.x - a.x, dy = b.y - a.y, len = dx * dx + dy * dy;
	const t = len === 0 ? 0 : Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / len));
	return Math.hypot(px - a.x - t * dx, py - a.y - t * dy);
}

/** Whole-stroke eraser (Drawing Pad's behavior): ids of strokes the eraser touches. */
export function strokesHit(strokes: readonly InkStroke[], x: number, y: number, radius: number): string[] {
	const hit: string[] = [];
	for (const stroke of strokes) {
		const pts = stroke.points;
		for (let i = 0; i < pts.length; i++) {
			const a = pts[Math.max(0, i - 1)]!, b = pts[i]!;
			if (segmentDistance(x, y, a, b) <= radius + widthAt(stroke, b.p) / 2) { hit.push(stroke.id); break; }
		}
	}
	return hit;
}

/** The written band of a page (full width, cropped top/bottom), or null when blank. */
export function inkBand(strokes: readonly InkStroke[], padding = 36): { top: number; bottom: number } | null {
	let top = Infinity, bottom = -Infinity;
	for (const stroke of strokes) for (const p of stroke.points) {
		const r = widthAt(stroke, p.p) / 2;
		top = Math.min(top, p.y - r); bottom = Math.max(bottom, p.y + r);
	}
	if (!Number.isFinite(top)) return null;
	return { top: Math.max(0, top - padding), bottom: Math.min(PAGE_H, bottom + padding) };
}

/** Export scale: 1600 px wide for crisp handwriting, shrunk to keep both sides
 *  within the host's 2000-pixel cap. */
export function exportScale(bandHeight: number, maxSide = 2000): number {
	return Math.min(1.6, maxSide / PAGE_W, maxSide / Math.max(1, bandHeight));
}
