import { MAX_IMAGE_BASE64 } from "./shared.ts";

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Decode a base64 PNG's IHDR dimensions; null unless it really is a PNG. */
export function pngSize(base64: string): { width: number; height: number } | null {
	if (typeof base64 !== "string" || !base64 || base64.length > MAX_IMAGE_BASE64 || !/^[A-Za-z0-9+/]+=*$/.test(base64)) return null;
	const head = Buffer.from(base64.slice(0, 64), "base64");
	if (head.length < 24 || PNG_SIGNATURE.some((byte, i) => head[i] !== byte) || head.toString("ascii", 12, 16) !== "IHDR") return null;
	return { width: head.readUInt32BE(16), height: head.readUInt32BE(20) };
}
