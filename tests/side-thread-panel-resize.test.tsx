import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { parseHTML } from "linkedom";
import { SideThreadPanel } from "../components/side-thread.tsx";
import { SIDE_PANEL_WIDTH_KEY } from "../components/side-thread-float.ts";

let dispose: (() => Promise<void>) | undefined;
afterEach(async () => { await dispose?.(); dispose = undefined; });

async function fixture({ saved, innerWidth = 1400 }: { saved?: string; innerWidth?: number } = {}) {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const storage = new Map<string, string>();
	if (saved !== undefined) storage.set(SIDE_PANEL_WIDTH_KEY, saved);
	const localStorage = {
		getItem: (key: string) => storage.get(key) ?? null,
		setItem: (key: string, value: string) => { storage.set(key, value); },
		removeItem: (key: string) => { storage.delete(key); },
	};
	Object.defineProperty(dom.window, "innerWidth", { configurable: true, writable: true, value: innerWidth });
	Object.defineProperty(dom.window, "localStorage", { configurable: true, value: localStorage });
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({ React, window: dom.window, document: dom.document, localStorage,
		navigator: { userAgent: "", platform: "" }, IS_REACT_ACT_ENVIRONMENT: true })) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(dom.document.getElementById("root")!);
	dispose = async () => {
		await act(async () => root.unmount());
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete (globalThis as Record<string, unknown>)[key];
		}
	};
	await act(async () => root.render(<SideThreadPanel><p>thread</p></SideThreadPanel>));
	const panel = dom.document.querySelector<HTMLElement>('[data-testid="side-thread-panel"]')!;
	const handle = dom.document.querySelector<HTMLElement>('[data-testid="side-thread-panel-resize"]')!;
	// Linkedom has no pointer capture; the handle only needs the calls to exist.
	Object.assign(handle, { setPointerCapture: () => {}, releasePointerCapture: () => {} });
	const pointer = (type: string, clientX: number, button = 0) => {
		const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
		Object.assign(event, { clientX, clientY: 0, button, pointerId: 1 });
		return event;
	};
	const drag = async (from: number, to: number, button = 0) => {
		await act(async () => { handle.dispatchEvent(pointer("pointerdown", from, button)); });
		await act(async () => { handle.dispatchEvent(pointer("pointermove", to)); });
		await act(async () => { handle.dispatchEvent(pointer("pointerup", to)); });
	};
	return { dom, panel, handle, storage, drag, width: () => panel.style.width };
}

test("the pinned column starts at 352px with nothing saved", async () => {
	const f = await fixture();
	assert.equal(f.width(), "352px");
	assert.ok(f.handle, "the left border has a resize handle");
	assert.equal(f.handle.getAttribute("aria-hidden"), "true");
	assert.equal(f.panel.textContent, "thread");
});

test("dragging the border left widens the column and saves the width", async () => {
	const f = await fixture();
	await f.drag(1048, 948);
	assert.equal(f.width(), "452px");
	assert.equal(f.storage.get(SIDE_PANEL_WIDTH_KEY), "452");
});

test("dragging the border right narrows the column, no further than 280px", async () => {
	const f = await fixture();
	await f.drag(1048, 1078);
	assert.equal(f.width(), "322px");
	await f.drag(1078, 1400);
	assert.equal(f.width(), "280px");
	assert.equal(f.storage.get(SIDE_PANEL_WIDTH_KEY), "280");
});

test("the column never takes more than half the window", async () => {
	const f = await fixture();
	await f.drag(1048, 0);
	assert.equal(f.width(), "700px");
	assert.equal(f.storage.get(SIDE_PANEL_WIDTH_KEY), "700");
});

test("a saved width is used when the column opens", async () => {
	const f = await fixture({ saved: "520" });
	assert.equal(f.width(), "520px");
});

test("a small window shows the column at half its width and keeps the saved width", async () => {
	const f = await fixture({ saved: "520", innerWidth: 800 });
	assert.equal(f.width(), "400px");
	assert.equal(f.storage.get(SIDE_PANEL_WIDTH_KEY), "520");
	f.dom.window.innerWidth = 1400;
	await act(async () => { f.dom.window.dispatchEvent(new f.dom.window.Event("resize")); });
	assert.equal(f.width(), "520px");
});

test("double-clicking the border returns to 352px and forgets the saved width", async () => {
	const f = await fixture({ saved: "520" });
	await act(async () => { f.handle.dispatchEvent(new f.dom.window.Event("dblclick", { bubbles: true })); });
	assert.equal(f.width(), "352px");
	assert.equal(f.storage.has(SIDE_PANEL_WIDTH_KEY), false);
});

test("only the main mouse button drags the border", async () => {
	const f = await fixture();
	await f.drag(1048, 948, 2);
	assert.equal(f.width(), "352px");
	assert.equal(f.storage.has(SIDE_PANEL_WIDTH_KEY), false);
});
