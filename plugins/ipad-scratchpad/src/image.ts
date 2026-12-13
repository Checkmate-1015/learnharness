import { MAX_IMAGE_BASE64, type ImageMimeType } from "./shared.ts";

export interface DetectedImage {
	mimeType: ImageMimeType;
	width: number;
	height: number;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const CANONICAL_BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const SOF_MARKERS = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

function readPng(bytes: Buffer): DetectedImage | null {
	if (bytes.length < 24 || PNG_SIGNATURE.some((byte, i) => bytes[i] !== byte) || bytes.toString("ascii", 12, 16) !== "IHDR") return null;
	const width = bytes.readUInt32BE(16);
	const height = bytes.readUInt32BE(20);
	return width >= 1 && height >= 1 ? { mimeType: "image/png", width, height } : null;
}

function readJpeg(bytes: Buffer): DetectedImage | null {
	if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
	let pos = 2;
	while (pos < bytes.length) {
		if (bytes[pos] !== 0xff) return null;
		while (pos < bytes.length && bytes[pos] === 0xff) pos++;
		if (pos >= bytes.length) return null;
		const marker = bytes[pos++]!;
		if (marker === 0xd9 || marker === 0xda) return null;
		if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
		if (pos + 2 > bytes.length) return null;
		const length = bytes.readUInt16BE(pos);
		if (length < 2 || pos + length > bytes.length) return null;
		if (SOF_MARKERS.has(marker)) {
			if (length < 7) return null;
			const height = bytes.readUInt16BE(pos + 3);
			const width = bytes.readUInt16BE(pos + 5);
			return width >= 1 && height >= 1 ? { mimeType: "image/jpeg", width, height } : null;
		}
		pos += length;
	}
	return null;
}

/** Sniff real PNG or JPEG magic bytes and pixel dimensions from canonical base64. */
export function detectImage(base64: string): DetectedImage | null {
	if (typeof base64 !== "string" || !base64 || base64.length > MAX_IMAGE_BASE64 || !CANONICAL_BASE64.test(base64)) return null;
	const bytes = Buffer.from(base64, "base64");
	if (!bytes.length || bytes.toString("base64") !== base64) return null;
	return readPng(bytes) ?? readJpeg(bytes);
}
