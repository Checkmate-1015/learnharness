import { MAX_IMAGE_BASE64, MAX_IMAGE_SIDE } from "../src/shared.ts";

export interface PhotoItem {
	readonly id: string;
	readonly mimeType: "image/jpeg";
	readonly data: string;
	readonly width: number;
	readonly height: number;
	readonly addedAt: number;
}

const DEFAULT_QUALITIES = [0.86, 0.74, 0.62, 0.5] as const;
const ROTATE_QUALITIES = [0.9, 0.78, 0.66, 0.54] as const;

/** Scale dimensions proportionally to fit within `maxSide`, never upscaling. */
export function fitDimensions(width: number, height: number, maxSide = MAX_IMAGE_SIDE): { width: number; height: number } {
	if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
		throw new Error("Invalid photo dimensions.");
	}
	const longest = Math.max(width, height);
	if (longest <= maxSide) return { width: Math.round(width), height: Math.round(height) };
	const scale = maxSide / longest;
	return {
		width: Math.max(1, Math.round(width * scale)),
		height: Math.max(1, Math.round(height * scale)),
	};
}

/** Step JPEG quality down, then shrink dimensions if needed, until base64 fits `maxBase64`. */
export function encodeUnderLimit(
	width: number,
	height: number,
	encode: (w: number, h: number, quality: number) => string,
	maxBase64 = MAX_IMAGE_BASE64,
	qualities: readonly number[] = DEFAULT_QUALITIES,
): { data: string; width: number; height: number } {
	let w = Math.max(1, Math.round(width));
	let h = Math.max(1, Math.round(height));
	for (let round = 0; round < 5; round++) {
		for (const quality of qualities) {
			const data = encode(w, h, quality);
			if (data.length > 0 && data.length <= maxBase64) return { data, width: w, height: h };
		}
		if (Math.min(w, h) < 64) break;
		w = Math.max(1, Math.round(w * 0.75));
		h = Math.max(1, Math.round(h * 0.75));
	}
	throw new Error("This photo is too large to send.");
}

interface DecodedSource {
	source: CanvasImageSource;
	width: number;
	height: number;
	release(): void;
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
	return new Promise((resolve, reject) => {
		const img = new Image();
		img.decoding = "async";
		img.onload = () => resolve(img);
		img.onerror = () => reject(new Error("Could not read that photo."));
		img.src = src;
	});
}

async function decodeBlob(blob: Blob): Promise<DecodedSource> {
	if (typeof createImageBitmap === "function") {
		try {
			const bitmap = await createImageBitmap(blob);
			return { source: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() };
		} catch {
			// Fall back to HTMLImageElement for Safari formats/edge cases.
		}
	}
	const url = URL.createObjectURL(blob);
	try {
		const img = await loadHtmlImage(url);
		return { source: img, width: img.naturalWidth, height: img.naturalHeight, release: () => URL.revokeObjectURL(url) };
	} catch (error) {
		URL.revokeObjectURL(url);
		throw error;
	}
}

function drawJpeg(source: CanvasImageSource, w: number, h: number, quality: number, rotate90: boolean): string {
	const canvas = document.createElement("canvas");
	canvas.width = w;
	canvas.height = h;
	const g = canvas.getContext("2d");
	if (!g) throw new Error("Could not prepare canvas for photo.");
	g.fillStyle = "#ffffff";
	g.fillRect(0, 0, w, h);
	if (rotate90) {
		g.translate(w, 0);
		g.rotate(Math.PI / 2);
		g.drawImage(source, 0, 0, h, w);
	} else {
		g.drawImage(source, 0, 0, w, h);
	}
	const url = canvas.toDataURL("image/jpeg", quality);
	const comma = url.indexOf(",");
	return comma >= 0 ? url.slice(comma + 1) : "";
}

/** Decode, orient, resize (<=2000px), and JPEG-encode a camera or library photo. */
export async function processPhotoFile(file: File, makeId: () => string): Promise<PhotoItem> {
	const decoded = await decodeBlob(file);
	try {
		const fitted = fitDimensions(decoded.width, decoded.height, MAX_IMAGE_SIDE);
		const encoded = encodeUnderLimit(
			fitted.width,
			fitted.height,
			(w, h, q) => drawJpeg(decoded.source, w, h, q, false),
			MAX_IMAGE_BASE64,
			DEFAULT_QUALITIES,
		);
		return { id: makeId(), mimeType: "image/jpeg", ...encoded, addedAt: Date.now() };
	} finally {
		decoded.release();
	}
}

/** Rotate an existing photo 90 degrees clockwise, returning a new immutable PhotoItem. */
export async function rotatePhoto(photo: PhotoItem, makeId: () => string): Promise<PhotoItem> {
	const img = await loadHtmlImage(`data:${photo.mimeType};base64,${photo.data}`);
	const fitted = fitDimensions(img.naturalHeight || photo.height, img.naturalWidth || photo.width, MAX_IMAGE_SIDE);
	const encoded = encodeUnderLimit(
		fitted.width,
		fitted.height,
		(w, h, q) => drawJpeg(img, w, h, q, true),
		MAX_IMAGE_BASE64,
		ROTATE_QUALITIES,
	);
	return { id: makeId(), mimeType: "image/jpeg", ...encoded, addedAt: photo.addedAt };
}

/** True when Attach / Submit / Hand in can run (not mid-upload, not encoding a photo, Mac online). */
export function canSubmitPad(state: { busy: boolean; photoBusy: boolean; online: boolean }): boolean {
	return !state.busy && !state.photoBusy && state.online;
}

/** True when an Exam Paper question has ink, hydrated photos, or still-hydrating photo IDs. */
export function hasPaperQuestionContent(state: { hasInk: boolean; photoCount: number; pendingPhotoCount: number }): boolean {
	return state.hasInk || state.photoCount > 0 || state.pendingPhotoCount > 0;
}

// ── IndexedDB persistence (survives iPadOS Safari tab reloads) ────────────────
const DB_NAME = "lhpad.photos.v1";
const STORE_NAME = "photos";
let dbPromise: Promise<IDBDatabase | null> | null = null;

/** Reset cached IndexedDB handle (used in unit tests). */
export function resetPhotoDbForTests(): void { dbPromise = null; }

function openDb(): Promise<IDBDatabase | null> {
	if (typeof indexedDB === "undefined") return Promise.resolve(null);
	if (dbPromise) return dbPromise;
	dbPromise = new Promise((resolve) => {
		try {
			const req = indexedDB.open(DB_NAME, 1);
			req.onupgradeneeded = () => {
				const db = req.result;
				if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME, { keyPath: "id" });
			};
			req.onsuccess = () => {
				const db = req.result;
				db.onclose = () => { dbPromise = null; };
				db.onversionchange = () => { db.close(); dbPromise = null; };
				resolve(db);
			};
			req.onblocked = () => { dbPromise = null; resolve(null); };
			req.onerror = () => { dbPromise = null; resolve(null); };
		} catch {
			dbPromise = null;
			resolve(null);
		}
	});
	return dbPromise;
}

export async function putPhoto(photo: PhotoItem): Promise<void> {
	const db = await openDb();
	if (!db) return;
	await new Promise<void>((resolve) => {
		try {
			const tx = db.transaction(STORE_NAME, "readwrite");
			tx.objectStore(STORE_NAME).put(photo);
			tx.oncomplete = () => resolve();
			tx.onerror = () => resolve();
			tx.onabort = () => resolve();
		} catch {
			resolve();
		}
	});
}

export async function getPhotosByIds(ids: readonly string[]): Promise<Map<string, PhotoItem>> {
	const out = new Map<string, PhotoItem>();
	if (!ids.length) return out;
	const db = await openDb();
	if (!db) return out;
	await new Promise<void>((resolve) => {
		try {
			const tx = db.transaction(STORE_NAME, "readonly");
			const store = tx.objectStore(STORE_NAME);
			for (const id of new Set(ids)) {
				const req = store.get(id);
				req.onsuccess = () => {
					const val = req.result as PhotoItem | undefined;
					if (val && typeof val.id === "string" && typeof val.data === "string" && val.mimeType === "image/jpeg") {
						out.set(val.id, val);
					}
				};
			}
			tx.oncomplete = () => resolve();
			tx.onerror = () => resolve();
			tx.onabort = () => resolve();
		} catch {
			resolve();
		}
	});
	return out;
}

export async function prunePhotos(keepIds: ReadonlySet<string>): Promise<void> {
	const db = await openDb();
	if (!db) return;
	await new Promise<void>((resolve) => {
		try {
			const tx = db.transaction(STORE_NAME, "readwrite");
			const store = tx.objectStore(STORE_NAME);
			const req = store.getAllKeys();
			req.onsuccess = () => {
				for (const key of req.result) {
					if (typeof key === "string" && !keepIds.has(key)) store.delete(key);
				}
			};
			tx.oncomplete = () => resolve();
			tx.onerror = () => resolve();
			tx.onabort = () => resolve();
		} catch {
			resolve();
		}
	});
}
