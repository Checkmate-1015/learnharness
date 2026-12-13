/**
 * LOCAL PATCH (heic-attachments): POST { path } of an attached HEIC/HEIF
 * photo → { path } of its JPEG copy under <data>/pasted/<day>/.
 */
import path from "node:path";
import { PATHS } from "@/config";
import { heicToJpeg } from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
	const body = await request.json().catch(() => null) as { path?: unknown } | null;
	if (!body || typeof body.path !== "string" || !body.path) return Response.json({ error: "No photo given." }, { status: 400 });
	try {
		const out = await heicToJpeg(body.path, path.join(/* turbopackIgnore: true */ PATHS.data, "pasted"));
		return Response.json({ path: out });
	} catch (error) {
		return Response.json({ error: error instanceof Error ? error.message : "Could not convert the photo." }, { status: 400 });
	}
}
