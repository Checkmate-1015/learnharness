import { detectImage } from "./image.ts";

/** Decode a base64 PNG's IHDR dimensions; null unless it really is a PNG. */
export function pngSize(base64: string): { width: number; height: number } | null {
	const info = detectImage(base64);
	return info?.mimeType === "image/png" ? { width: info.width, height: info.height } : null;
}
