/**
 * LOCAL PATCH (practice-orchestrator): GET the practice state of one
 * practice folder (weakness map, plan, papers) for the dashboard card, and
 * PATCH a plan item's status (ticked off in the task panel).
 */
import { practiceStore } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ folder: string }> }) {
	const { folder } = await params;
	try { return Response.json(practiceStore.read(folder)); }
	catch (error) { return Response.json({ error: (error as Error).message }, { status: 400 }); }
}

const STATUSES = ["todo", "started", "done", "skipped"] as const;

export async function PATCH(request: Request, { params }: { params: Promise<{ folder: string }> }) {
	const { folder } = await params;
	try {
		const body = (await request.json()) as { itemId?: unknown; status?: unknown };
		if (typeof body.itemId !== "string" || !(STATUSES as readonly unknown[]).includes(body.status)) return Response.json({ error: "Give itemId and a status (todo, started, done, skipped)." }, { status: 400 });
		const state = practiceStore.update(folder, (s) => {
			const item = s.plan.flatMap((d) => d.items).find((i) => i.id === body.itemId);
			if (!item) throw new Error(`No plan item ${body.itemId}.`);
			item.status = body.status as (typeof STATUSES)[number];
			return s;
		});
		return Response.json(state);
	} catch (error) { return Response.json({ error: (error as Error).message }, { status: 400 }); }
}
