/**
 * The attached iPad pages, shown inside the box they will be sent with (like
 * attachments in a chat app): under "Your thinking" / "Your answer" in a
 * question, under "Your thinking" in practice, or above the chat input.
 *
 * LearnHarness has no plugin slot for this, so the strip is placed into the
 * host's own markup by its stable test ids and re-placed whenever the app
 * re-renders. If the markup ever changes and no box is found, nothing breaks:
 * the strip just doesn't show and the top-bar button shows the page count.
 */
import type { PadPage } from "./shared.ts";
import { visible } from "./submit.ts";

/** Same routing as `withPages`: the first visible box here receives the pages. */
const BOXES: readonly { selector: string; inside: boolean }[] = [
	{ selector: '[data-testid="question-dock"] [data-testid="answer-field"]', inside: true },
	{ selector: '[data-testid="question-dock"] [data-testid="thinking-field"]', inside: true },
	{ selector: '[data-testid="plugin-question-dock"] [data-testid="thinking-field"]', inside: true },
	{ selector: '[data-testid="practice-thinking-field"]', inside: true },
	// A folded check: the pages ride with this question's answer, so show them
	// in the box being typed in meanwhile.
	{ selector: '[data-testid="reading-thinking-field"]', inside: true },
	{ selector: 'form[data-testid="composer"]', inside: false },
];

export interface TrayOptions {
	load(sessionId: string): Promise<{ attachId: string | null; pages: PadPage[] }>;
	remove(sessionId: string, attachId: string, index: number): Promise<void>;
	open(page: PadPage, index: number, count: number): void;
	/** Called when the strip appears or disappears (the top-bar label depends on it). */
	onPlacedChange(placed: boolean): void;
}

export interface Tray {
	/** The pages held for the session this window shows. */
	update(sessionId: string | null, held: { count: number; attachId: string | null } | undefined): void;
	readonly placed: boolean;
	dispose(): void;
}

export function createTray(options: TrayOptions): Tray {
	const tray = document.createElement("div");
	tray.className = "ipad-scratchpad-tray";
	tray.setAttribute("role", "group");
	tray.setAttribute("aria-label", "Pages from your iPad, sent with this answer");
	let sessionId: string | null = null, key = "", pages: PadPage[] = [], attachId: string | null = null;
	let placed = false, disposed = false, loadToken = 0;

	function render(): void {
		tray.replaceChildren();
		pages.forEach((page, index) => {
			const item = document.createElement("div"); item.className = "ipad-scratchpad-tray-item";
			const open = document.createElement("button"); open.type = "button"; open.className = "ipad-scratchpad-tray-page";
			open.title = `Page ${index + 1} from your iPad. Click to view.`;
			open.setAttribute("aria-label", `View page ${index + 1} from your iPad`);
			const img = document.createElement("img"); img.alt = ""; img.src = `data:${page.mimeType};base64,${page.data}`;
			open.append(img);
			open.addEventListener("click", () => options.open(page, index, pages.length));
			const remove = document.createElement("button"); remove.type = "button"; remove.className = "ipad-scratchpad-tray-remove";
			remove.textContent = "×"; remove.title = "Remove this page"; remove.setAttribute("aria-label", `Remove page ${index + 1}`);
			remove.addEventListener("click", () => {
				if (!sessionId || !attachId) return;
				remove.disabled = true;
				void options.remove(sessionId, attachId, index).catch(() => { remove.disabled = false; });
			});
			item.append(open, remove);
			tray.append(item);
		});
		const note = document.createElement("span"); note.className = "ipad-scratchpad-tray-note";
		note.textContent = `${pages.length} page${pages.length === 1 ? "" : "s"} from iPad`;
		tray.append(note);
	}

	function target(): { box: Element; inside: boolean } | null {
		let fallback: { box: Element; inside: boolean } | null = null;
		for (const { selector, inside } of BOXES) {
			const box = document.querySelector(selector);
			if (!box) continue;
			if (visible(box)) return { box, inside };
			fallback ??= { box, inside }; // e.g. a folded question: shows once it opens
		}
		return fallback;
	}

	/** Put the strip in the right box (or take it out). Cheap when nothing moved. */
	function place(): void {
		if (disposed) return;
		const want = pages.length > 0 ? target() : null;
		if (!want) { if (tray.isConnected) tray.remove(); }
		else if (want.inside) {
			// After the box's caption ("Your thinking"), before the text input.
			const caption = want.box.firstElementChild;
			const isCaption = caption && caption !== tray && !caption.querySelector("textarea, input, [contenteditable]");
			if (isCaption) { if (tray.previousElementSibling !== caption || tray.parentElement !== want.box) caption.after(tray); }
			else if (want.box.firstElementChild !== tray) want.box.prepend(tray);
		} else if (tray.nextElementSibling !== want.box) want.box.before(tray);
		tray.classList.toggle("is-above", !!want && !want.inside);
		const now = tray.isConnected;
		if (now !== placed) { placed = now; options.onPlacedChange(placed); }
	}

	// The app re-renders constantly (streaming text); re-check placement after
	// each batch of DOM changes. Placement itself is a no-op when unchanged.
	let scheduled = false;
	const observer = new MutationObserver(() => {
		if (scheduled || !pages.length) return;
		scheduled = true;
		queueMicrotask(() => { scheduled = false; place(); });
	});
	observer.observe(document.body, { childList: true, subtree: true });

	return {
		update(nextSession, held) {
			const nextKey = held?.count && held.attachId ? `${nextSession}:${held.attachId}:${held.count}` : "";
			if (nextSession === sessionId && nextKey === key) { place(); return; }
			sessionId = nextSession; key = nextKey;
			const token = ++loadToken;
			if (!nextKey || !nextSession) { pages = []; attachId = null; render(); place(); return; }
			void options.load(nextSession).then((result) => {
				if (disposed || token !== loadToken) return;
				pages = result.pages; attachId = result.attachId;
				render(); place();
			}).catch(() => { /* keep what is shown; the next change retries */ });
		},
		get placed() { return placed; },
		dispose() { disposed = true; observer.disconnect(); tray.remove(); },
	};
}
