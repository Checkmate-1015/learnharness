/**
 * LOCAL PATCH (paste-attachments): ⌘V of a screenshot or a file with no path
 * on disk. The bytes are saved under <data>/pasted/<day>/ and the saved path
 * is returned, so the chat attaches it like a dropped file.
 */
import fs from "node:fs";
import path from "node:path";
import { PATHS } from "@/config";
import { pastedName } from "@/lib/pasted-name";

export const dynamic = "force-dynamic";

const MAX_BYTES = 25 * 1024 * 1024;

export async function POST(request: Request) {
	const declared = Number(request.headers.get("content-length") ?? "0");
	if (declared > MAX_BYTES) return Response.json({ error: "That file is too large to paste (25 MB at most)." }, { status: 413 });
	const bytes = Buffer.from(await request.arrayBuffer());
	if (!bytes.length) return Response.json({ error: "Nothing to paste." }, { status: 400 });
	if (bytes.length > MAX_BYTES) return Response.json({ error: "That file is too large to paste (25 MB at most)." }, { status: 413 });
	const now = new Date();
	const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
	const dir = path.join(/* turbopackIgnore: true */ PATHS.data, "pasted", day);
	fs.mkdirSync(dir, { recursive: true });
	const name = pastedName(request.headers.get("x-file-name"), request.headers.get("content-type"), now);
	let file = path.join(/* turbopackIgnore: true */ dir, name);
	for (let i = 2; fs.existsSync(/* turbopackIgnore: true */ file); i++) file = path.join(/* turbopackIgnore: true */ dir, `${path.parse(name).name} ${i}${path.extname(name)}`);
	fs.writeFileSync(/* turbopackIgnore: true */ file, bytes, { flag: "wx" });
	return Response.json({ path: file });
}
