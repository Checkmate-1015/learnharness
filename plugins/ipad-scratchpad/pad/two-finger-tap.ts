/**
 * Two-finger tap (LOCAL PATCH, Issac's copy): a quick tap with two fingers
 * switches between pen and eraser. The Apple Pencil's own double-tap and
 * squeeze never reach a web page, so this stands in for them.
 *
 * It counts only when exactly two fingers land close together in time, barely
 * move, and both lift soon after the first one landed. On a fast tap the first
 * finger may already be up when the second lands; that still counts. A third
 * finger, a scroll (movement or a cancelled pointer) or a slow press is not a
 * tap.
 */
export const TAP_MAX_MS = 350;
export const TAP_MAX_MOVE = 12;
export const TAP_START_GAP_MS = 150;

interface Finger { x: number; y: number }

export class TwoFingerTap {
	private fingers = new Map<number, Finger>();
	private lifted = 0;
	private startedAt = 0;
	private secondAt = 0;
	private valid = false;

	/** A finger touched down. */
	down(id: number, x: number, y: number, t: number): void {
		// A new tap, unless one finger was just here (a fast tap whose fingers
		// never overlapped).
		if (this.fingers.size === 0 && (this.lifted === 0 || t - this.startedAt > TAP_START_GAP_MS)) {
			this.reset();
			this.startedAt = t; this.valid = true;
		}
		this.fingers.set(id, { x, y });
		const count = this.fingers.size + this.lifted;
		if (count === 2) {
			this.secondAt = t;
			if (t - this.startedAt > TAP_START_GAP_MS) this.valid = false;
		}
		if (count > 2) this.valid = false;
	}

	/** A finger moved. */
	move(id: number, x: number, y: number): void {
		const f = this.fingers.get(id);
		if (f && Math.hypot(x - f.x, y - f.y) > TAP_MAX_MOVE) this.valid = false;
	}

	/** A finger lifted. True when this completes a two-finger tap. */
	up(id: number, t: number): boolean {
		if (!this.fingers.delete(id)) return false;
		this.lifted++;
		if (this.fingers.size > 0) return false;
		// Only one finger so far: wait briefly for a second one.
		if (this.lifted === 1 && this.valid) return false;
		const tapped = this.valid && this.lifted === 2 && this.secondAt > 0 && t - this.startedAt <= TAP_MAX_MS;
		this.reset();
		return tapped;
	}

	/** The browser took the touch (a scroll, a system gesture). */
	cancel(id: number): void {
		if (!this.fingers.delete(id)) return;
		this.valid = false;
		if (this.fingers.size === 0) this.reset();
	}

	private reset(): void {
		this.fingers.clear(); this.lifted = 0; this.valid = false; this.startedAt = 0; this.secondAt = 0;
	}
}
