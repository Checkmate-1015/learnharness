import type { PluginAction, PluginButtonProps, PluginFrontendContext, PluginSubmission, PluginSubmissionContext, PluginWidgetHandle } from "learnharness-plugin-api";
import qrcode from "qrcode-generator";
import { TABLET } from "./icons.ts";
import type { PadPage } from "./shared.ts";
import { findSubmitControl } from "./submit.ts";
import { createTray } from "./tray.ts";

interface Hello {
	port: number; lan: boolean; listening: boolean; listenError: string | null; pairPath: string;
	tailscale: string[]; localNetwork: string[]; padConnected: boolean; padSeenAt: number;
}
interface Held { count: number; attachId: string | null }
type Image = { type: "image"; data: string; mimeType: string };

const sessionFromPath = (pathname: string): string | null => {
	const match = /^\/chat\/([A-Za-z0-9_%-]+)\/?$/.exec(pathname);
	if (!match || match[1] === "new") return null;
	try { return decodeURIComponent(match[1]!); } catch { return null; }
};

/** Pages ride the learner's existing channel; nothing else is changed. */
export function withPages(input: PluginSubmission, context: Pick<PluginSubmissionContext, "type" | "channels"> & { question?: unknown }, images: readonly Image[]): PluginSubmission {
	switch (input.type) {
		case "text": case "thinking":
			return { ...input, content: { ...input.content, images: [...input.content.images, ...images] } };
		case "answer": {
			// A written-answer question: the pages ARE the answer. Otherwise
			// (choices) they are the justification, i.e. "Your thinking".
			const mode = (context.question as { mode?: unknown } | undefined)?.mode;
			return mode === "text"
				? { ...input, answer: { ...input.answer, images: [...input.answer.images, ...images] } }
				: { ...input, thinking: { ...input.thinking, images: [...input.thinking.images, ...images] } };
		}
		case "plugin-question-answer":
			return (context.channels as readonly string[]).includes("thinking")
				? { ...input, thinking: { ...input.thinking, images: [...input.thinking.images, ...images] } }
				: { ...input, answerImages: [...input.answerImages, ...images] };
		case "plugin-problem-submission":
			return { ...input, thinking: { ...input.thinking, images: [...input.thinking.images, ...images] } };
	}
}

/** Timers, not animation frames: frames pause while the LearnHarness window is
 *  minimised or covered, which is exactly when you are looking at the iPad. */
const settle = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function activate(ctx: PluginFrontendContext): Promise<() => void> {
	let disposed = false;
	const cleanups: (() => void)[] = [];
	const held = new Map<string, Held>();
	let reported: string | null | undefined;
	let padConnected = false;
	let panel: { refresh(): void; close(): void } | undefined;

	const currentSession = () => sessionFromPath(ctx.app.pathname());
	// Attached pages show inside the answer box, like chat attachments.
	const tray = createTray({
		load: (sessionId) => ctx.call<{ attachId: string | null; pages: PadPage[] }>("get-pages", { sessionId }),
		remove: (sessionId, attachId, index) => ctx.call("remove-page", { sessionId, attachId, index }).then(() => {}),
		open: (page, index, count) => openPage(page, index, count),
		onPlacedChange: () => { if (!disposed) ctx.refreshActions(); },
	});
	cleanups.push(() => tray.dispose());
	const changed = () => {
		if (disposed) return;
		const sessionId = currentSession();
		tray.update(sessionId, sessionId ? held.get(sessionId) : undefined);
		ctx.refreshActions(); ctx.refreshSubmissions(); panel?.refresh();
	};
	const report = async (force: boolean) => {
		const sessionId = currentSession();
		if (!force && sessionId === reported) return;
		reported = sessionId;
		try {
			const result = await ctx.call<Held & { padConnected: boolean }>("set-active", { sessionId });
			if (disposed) return;
			padConnected = result.padConnected;
			if (sessionId) held.set(sessionId, { count: result.count, attachId: result.attachId });
			changed();
		} catch (error) { if (!disposed) console.error("[ipad-scratchpad] could not reach the plugin backend", error); }
	};
	// The iPad follows whichever session this window shows. A light poll: the
	// public API exposes the pathname but no navigation event.
	const navigation = window.setInterval(() => void report(false), 700);
	const heartbeat = window.setInterval(() => void report(true), 5000);
	cleanups.push(() => { clearInterval(navigation); clearInterval(heartbeat); });
	void report(true);

	// ── Submit requests from the iPad ───────────────────────────────────────
	async function submitFromPad(sessionId: string, requestId: string): Promise<void> {
		const result = async (ok: boolean, message: string) => { await ctx.call("submit-result", { requestId, ok, message }).catch(() => {}); };
		if (currentSession() !== sessionId) return result(false, "The laptop switched sessions. Your pages are attached to the session you were on.");
		// Let the host re-render with the new pages counted as pending input.
		await settle(150);
		let control = findSubmitControl();
		if ("reason" in control) { await settle(400); control = findSubmitControl(); }
		if ("reason" in control) return result(false, control.reason);
		control.button.click();
		return result(true, "Submitted on your Mac.");
	}

	cleanups.push(ctx.onNotification((event) => {
		if (event.pluginId !== ctx.manifest.id) return;
		const data = (event.data ?? {}) as Record<string, unknown>;
		if (event.topic === "pages-changed" && typeof data.sessionId === "string") {
			held.set(data.sessionId, { count: Number(data.count) || 0, attachId: typeof data.attachId === "string" ? data.attachId : null });
			changed();
		} else if (event.topic === "submit-request" && typeof data.sessionId === "string" && typeof data.requestId === "string") {
			void submitFromPad(data.sessionId, data.requestId);
		} else if (event.topic === "pad-connection") {
			padConnected = data.connected === true;
			panel?.refresh();
		}
	}));
	cleanups.push(ctx.onResync(() => void report(true)));

	// ── Attach pages to the next learner submission ─────────────────────────
	cleanups.push(ctx.registerSubmissionInterceptor({
		id: "ipad-pages", priority: 10,
		hasPendingInput(target) {
			if (!held.get(target.sessionId)?.count) return false;
			return target.type === "text" || target.type === "thinking" || (target.type === "answer" && target.question.mode === "text");
		},
		async intercept(input, context) {
			if (!held.get(context.sessionId)?.count) return;
			const { attachId, pages } = await ctx.call<{ attachId: string | null; pages: PadPage[] }>("get-pages", { sessionId: context.sessionId });
			context.signal.throwIfAborted();
			if (!attachId || !pages.length) return;
			const images: Image[] = pages.map((page) => ({ type: "image", data: page.data, mimeType: page.mimeType }));
			// Clear only on acknowledged acceptance: a refused or failed send keeps them.
			context.onAccepted(() => ctx.call("consume-pages", { sessionId: context.sessionId, attachId }).then(() => {}));
			return withPages(input, context, images);
		},
	}));

	// ── The top-bar button and its panel ────────────────────────────────────
	const action: PluginAction = {
		id: "ipad", icon: TABLET,
		get name() {
			// The count shows here only when the pages can't be shown in the answer box.
			const id = currentSession(), count = id ? held.get(id)?.count ?? 0 : 0;
			return count && !tray.placed ? `iPad · ${count} page${count === 1 ? "" : "s"} attached` : "iPad";
		},
		run(context) { if (context.surface === "session") openPanel(context.sessionId); },
	};
	cleanups.push(ctx.registerAction(action));
	cleanups.push(ctx.placeAction({ id: "session-ipad", actionId: "ipad", location: "top-bar", sessions: ["teaching", "practice"] }));

	function openPage(page: PadPage, index: number, count: number): void {
		const controller = new AbortController();
		let handle: PluginWidgetHandle<unknown> | undefined;
		const close = () => { controller.abort(); handle?.dispose(); };
		handle = ctx.ui.openDialog({
			title: `iPad page ${index + 1} of ${count}`,
			content(container) {
				const viewer = document.createElement("div"); viewer.className = "ipad-scratchpad-viewer";
				const img = document.createElement("img"); img.alt = `Page ${index + 1} from your iPad`; img.src = `data:${page.mimeType};base64,${page.data}`;
				viewer.append(img); container.append(viewer);
				return () => viewer.remove();
			},
			onClose: close,
		}, { signal: controller.signal }) as PluginWidgetHandle<unknown>;
	}

	function openPanel(sessionId: string): void {
		panel?.close();
		const controller = new AbortController();
		let handle: PluginWidgetHandle<unknown> | undefined;
		const close = () => { controller.abort(); handle?.dispose(); if (panel === mine) panel = undefined; };
		let rerender: () => void = () => {};
		const mine = { refresh: () => rerender(), close };
		panel = mine;
		handle = ctx.ui.openDialog({
			title: "iPad Scratchpad",
			content(container, signal) {
				const root = document.createElement("div");
				root.className = "ipad-scratchpad-panel";
				container.append(root);
				const buttons: PluginWidgetHandle<PluginButtonProps>[] = [];
				let hello: Hello | undefined, error: string | undefined, thumbs: PadPage[] = [], thumbsFor = "";
				const button = (parent: HTMLElement, props: PluginButtonProps) => {
					const slot = document.createElement("span"); parent.append(slot);
					const b = ctx.ui.mountButton(slot, props, { signal }); buttons.push(b); return b;
				};
				const text = (tag: string, className: string, value: string) => {
					const el = document.createElement(tag); el.className = className; el.textContent = value; return el;
				};
				const load = async (operation = "hello", input?: unknown) => {
					try { hello = await ctx.call<Hello>(operation, input); error = undefined; }
					catch (e) { error = e instanceof Error ? e.message : String(e); }
					const count = held.get(sessionId)?.count ?? 0, key = `${held.get(sessionId)?.attachId}`;
					if (count && key !== thumbsFor) {
						thumbsFor = key;
						thumbs = (await ctx.call<{ pages: PadPage[] }>("get-pages", { sessionId }).catch(() => ({ pages: [] as PadPage[] }))).pages;
					} else if (!count) { thumbs = []; thumbsFor = ""; }
					if (!signal.aborted) render();
				};
				const render = () => {
					for (const b of buttons.splice(0)) b.dispose();
					root.replaceChildren();
					root.append(text("h2", "ipad-scratchpad-title", "iPad Scratchpad"));
					if (error) { root.append(text("p", "ipad-scratchpad-error", `Could not reach the plugin: ${error}`)); return; }
					if (!hello) { root.append(text("p", "ipad-scratchpad-muted", "Loading…")); return; }
					const status = document.createElement("p"); status.className = "ipad-scratchpad-status";
					const dot = document.createElement("span"); dot.className = `ipad-scratchpad-dot${padConnected || hello.padConnected ? " is-on" : ""}`;
					status.append(dot, document.createTextNode(padConnected || hello.padConnected ? "iPad connected" : "iPad not connected"));
					root.append(status);
					if (hello.listenError) root.append(text("p", "ipad-scratchpad-error", hello.listenError));
					const host = hello.tailscale.find((a) => !a.includes(":")) ?? hello.tailscale[0] ?? (hello.lan ? hello.localNetwork[0] : undefined);
					if (host) {
						const url = `http://${host.includes(":") ? `[${host}]` : host}:${hello.port}${hello.pairPath}`;
						const qr = qrcode(0, "M"); qr.addData(url); qr.make();
						const code = document.createElement("div"); code.className = "ipad-scratchpad-qr";
						code.innerHTML = qr.createSvgTag({ cellSize: 5, margin: 4, scalable: true });
						root.append(code,
							text("p", "ipad-scratchpad-muted", "Scan with the iPad's Camera and open the link. Then in Safari: Share → Add to Home Screen, so it opens like an app."),
							text("p", "ipad-scratchpad-muted", hello.tailscale.length ? `Connected through Tailscale (${host}).` : `Pairing over this Wi-Fi (${host}). If the iPad can't open the link, this network blocks it; use Tailscale there.`));
					} else {
						// No Tailscale and Wi-Fi pairing off: offer the simple path first.
						root.append(text("p", "ipad-scratchpad-muted", "Put the iPad on the same Wi-Fi as this Mac, then allow pairing over this Wi-Fi:"));
						const first = document.createElement("div"); first.className = "ipad-scratchpad-row"; root.append(first);
						button(first, { label: "Pair over this Wi-Fi", variant: "default", size: "sm",
							title: "Accept your paired iPad over this Wi-Fi network (fine at home; avoid on public networks).",
							onClick: () => load("set-lan", { lan: true }) });
						const steps = document.createElement("ol"); steps.className = "ipad-scratchpad-steps";
						for (const step of [
							"Install Tailscale (free) on this Mac and on the iPad, signed in to the same account.",
							"Come back here: the pairing QR code appears once Tailscale is connected.",
						]) steps.append(text("li", "", step));
						root.append(text("p", "ipad-scratchpad-muted", "Some networks (often school or public Wi-Fi) stop devices reaching each other. There, use Tailscale instead:"), steps);
					}
					const count = held.get(sessionId)?.count ?? 0;
					root.append(text("h3", "ipad-scratchpad-subtitle", count ? `${count} page${count === 1 ? "" : "s"} attached to your next answer` : "No pages attached"));
					if (thumbs.length) {
						const grid = document.createElement("div"); grid.className = "ipad-scratchpad-thumbs";
						for (const pageImage of thumbs) {
							const img = document.createElement("img"); img.alt = "Attached iPad page"; img.src = `data:${pageImage.mimeType};base64,${pageImage.data}`;
							grid.append(img);
						}
						root.append(grid);
					}
					const row = document.createElement("div"); row.className = "ipad-scratchpad-row"; root.append(row);
					if (count) button(row, { label: "Remove pages", variant: "outline", size: "sm", onClick: async () => { await ctx.call("remove-pages", { sessionId }); await load(); } });
					button(row, { label: hello.lan ? "Local Wi-Fi: allowed" : "Local Wi-Fi: off", variant: "outline", size: "sm",
						title: "Also accept the iPad over this Wi-Fi network without Tailscale (fine at home; avoid on shared networks).",
						onClick: () => load("set-lan", { lan: !hello!.lan }) });
					button(row, { label: "Re-pair", variant: "outline", size: "sm", title: "Make a new code. Previously paired iPads must scan again.",
						onClick: () => load("repair") });
				};
				rerender = () => void load();
				render();
				void load();
				const refreshTimer = window.setInterval(() => void load(), 4000);
				return () => { clearInterval(refreshTimer); for (const b of buttons) b.dispose(); root.remove(); };
			},
			onClose: close,
		}, { signal: controller.signal }) as PluginWidgetHandle<unknown>;
	}

	const dispose = () => {
		if (disposed) return;
		disposed = true;
		panel?.close();
		for (const cleanup of cleanups.splice(0)) cleanup();
	};
	ctx.cleanup(dispose);
	return dispose;
}
