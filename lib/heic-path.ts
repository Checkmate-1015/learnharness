/** LOCAL PATCH (heic-attachments): is this attached path an iPhone HEIC/HEIF photo? */
export function isHeicPath(file: string): boolean {
	return /\.(heic|heif)$/i.test(file.trim());
}

/** Swaps each HEIC/HEIF path for its JPEG copy, keeping order. Other paths
 *  pass through untouched. A failed conversion keeps the original path and
 *  is reported through `onError`. */
export async function swapHeicPaths(paths: readonly string[], convert: (file: string) => Promise<string>, onError: (file: string, message: string) => void): Promise<string[]> {
	const out: string[] = [];
	for (const file of paths) {
		if (!isHeicPath(file)) { out.push(file); continue; }
		try { out.push(await convert(file)); }
		catch (error) { onError(file, error instanceof Error ? error.message : String(error)); out.push(file); }
	}
	return out;
}

/** Browser side: asks the app's server for the JPEG copy. */
export async function requestJpegForHeic(file: string): Promise<string> {
	const res = await fetch("/api/heic-to-jpeg", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: file }) });
	const body = await res.json().catch(() => ({})) as { path?: string; error?: string };
	if (!res.ok || !body.path) throw new Error(body.error ?? "Could not convert the photo.");
	return body.path;
}
