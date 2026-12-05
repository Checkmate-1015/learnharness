"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, FileTextIcon, FolderOpenIcon, GraduationCapIcon } from "lucide-react";
import { useServerEvent } from "@/components/server-events";
import { useOrchestration } from "@/components/folder-orchestration";
import { examStart, localDay, type PlanItem, type PracticeState } from "@/src/core";
import { cn } from "@/lib/utils";

/**
 * LOCAL PATCH (practice-orchestrator): transcript cards for the Exam
 * Practice Orchestrator — open/print buttons for generated papers, answer
 * keys and marked scans, and a live weakness-map card.
 */

type PracticeFiles = { folder: string; paper: string; title: string; mode: "print" | "ipad"; files: { name: string; label: string }[] };
type Bridge = { practiceFile?: (req: { folder: string; paper: string; name: string; reveal?: boolean }) => Promise<{ ok?: boolean; error?: string }> };
const bridge = (): Bridge | undefined => (typeof window === "undefined" ? undefined : (window as unknown as { lh?: Bridge }).lh);

export function PracticeFilesCard({ part }: { part: { output?: unknown; state?: string } }) {
	const files = (part.output as { practiceFiles?: PracticeFiles } | undefined)?.practiceFiles;
	const [failure, setFailure] = useState("");
	if (!files) return part.state === "input-streaming" || part.state === "input-available"
		? <div className="my-2 text-xs text-muted-foreground">Preparing the PDF…</div> : null;
	const url = (name: string) => `/api/practice/file/${encodeURIComponent(files.folder)}/${encodeURIComponent(files.paper)}/${encodeURIComponent(name)}`;
	const open = async (name: string, reveal = false) => {
		setFailure("");
		const b = bridge();
		if (b?.practiceFile) {
			try { const r = await b.practiceFile({ folder: files.folder, paper: files.paper, name, reveal }); if (r?.error) setFailure(r.error); }
			catch (error) { setFailure((error as Error).message); }
			return;
		}
		window.open(url(name), "_blank", "noopener");
	};
	return (
		<div data-testid="practice-files" className="my-3 rounded-xl border border-warning/30 bg-card/60 p-3">
			<div className="flex items-center gap-1.5 text-xs uppercase tracking-wider text-muted-foreground">
				<FileTextIcon aria-hidden="true" className="size-3.5 text-warning" />
				<span className="normal-case tracking-normal text-foreground">{files.title}</span>
				{files.mode === "ipad" && <span className="normal-case tracking-normal text-muted-foreground/70">· iPad paper</span>}
			</div>
			<div className="mt-2 flex flex-wrap items-center gap-1.5">
				{files.files.map((f, i) => (
					<button key={f.name} type="button" onClick={() => void open(f.name)}
						className={cn("rounded-md px-2.5 py-1 text-xs transition-colors", i === 0 ? "bg-warning/15 text-warning hover:bg-warning/25" : "border border-border/60 text-muted-foreground hover:bg-accent hover:text-foreground")}>
						{f.label}
					</button>
				))}
				{bridge()?.practiceFile && (
					<button type="button" onClick={() => void open(files.files[0]!.name, true)} title="Show in Finder"
						className="flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
						<FolderOpenIcon aria-hidden="true" className="size-3.5" />Show in Finder
					</button>
				)}
			</div>
			{failure && <div role="alert" className="mt-2 text-xs text-destructive">{failure}</div>}
		</div>
	);
}

function scoreColor(score: number) {
	return score < 40 ? "bg-error/70" : score < 65 ? "bg-warning/70" : score < 85 ? "bg-success/60" : "bg-success";
}

/** The weakness map + the next days of the plan, live from the server. */
export function PracticeMapCard({ chatId }: { chatId: string }) {
	const orchestration = useOrchestration();
	const folder = Object.entries(orchestration.folders).find(([, c]) => c.orchestratorChatId === chatId && c.role === "practice")?.[0];
	const [state, setState] = useState<PracticeState | null>(null);
	const [tick, setTick] = useState(0);
	useServerEvent("sources-changed", () => setTick((t) => t + 1));
	useEffect(() => {
		if (!folder) return;
		let live = true;
		void fetch(`/api/practice/${encodeURIComponent(folder)}`, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((s) => { if (live && s) setState(s as PracticeState); }).catch(() => {});
		return () => { live = false; };
	}, [folder, tick]);
	if (!folder || !state || !state.topics.length) return null;
	const today = localDay();
	const days = state.exam?.date ? Math.round((Date.parse(`${state.exam.date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000) : null;
	const topics = [...state.topics].sort((a, b) => a.score - b.score);
	const plan = state.plan.filter((d) => d.date >= today).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 3);
	return (
		<div data-testid="practice-map" className="my-3 rounded-xl border border-warning/30 bg-card/60 p-3">
			<div className="flex items-center gap-1.5 text-xs uppercase tracking-wider text-muted-foreground">
				<GraduationCapIcon aria-hidden="true" className="size-3.5 text-warning" />
				<span>Weakness map</span>
				{days !== null && <span className="normal-case tracking-normal text-muted-foreground/80">· {days > 0 ? `${days} day${days === 1 ? "" : "s"} to ${state.exam?.name ?? "the exam"}` : days === 0 ? "exam today" : "exam passed"}</span>}
			</div>
			<div className="mt-2 flex flex-col gap-1">
				{topics.map((t) => (
					<div key={t.id} className="flex items-center gap-2 text-xs" title={t.evidence}>
						<span className="w-44 shrink-0 truncate text-foreground">{t.title}</span>
						<div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
							<div className={cn("h-full rounded-full", scoreColor(t.score))} style={{ width: `${Math.max(3, t.score)}%` }} />
						</div>
						<span className="w-7 shrink-0 text-right tabular-nums text-muted-foreground">{Math.round(t.score)}</span>
					</div>
				))}
			</div>
			{plan.length > 0 && (
				<div className="mt-3 border-t border-border/50 pt-2 text-xs">
					{plan.map((d) => (
						<div key={d.date} className="mt-1">
							<div className="text-muted-foreground">{d.date === today ? "Today" : d.date}</div>
							{d.items.map((i) => (
								<div key={i.id} className={cn("ml-2 flex gap-2", i.status === "done" && "text-muted-foreground line-through", i.status === "skipped" && "text-muted-foreground/60 line-through")}>
									<span className="w-12 shrink-0 text-muted-foreground">{i.kind}</span>
									<span className="flex-1 truncate text-foreground">{i.title}</span>
									<span className="shrink-0 tabular-nums text-muted-foreground">{i.minutes}m</span>
								</div>
							))}
						</div>
					))}
				</div>
			)}
		</div>
	);
}

/** The practice folder a chat belongs to: its orchestrator, or a drill in it. */
function usePracticeFolder(chatId: string): string | undefined {
	const orchestration = useOrchestration();
	const own = Object.entries(orchestration.folders).find(([, c]) => c.orchestratorChatId === chatId && c.role === "practice")?.[0];
	if (own) return own;
	const viaThread = orchestration.threads[chatId]?.folderId;
	return viaThread && orchestration.folders[viaThread]?.role === "practice" ? viaThread : undefined;
}

/** Days and a clock: "8d 19:41:36". */
function countdown(ms: number): { days: number; clock: string } {
	const s = Math.max(0, Math.floor(ms / 1000));
	const p = (n: number) => String(n).padStart(2, "0");
	return { days: Math.floor(s / 86_400), clock: `${p(Math.floor((s % 86_400) / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}` };
}

const dayLabel = (date: string, today: string) => {
	if (date === today) return "Today";
	const t = new Date(`${today}T12:00:00`); t.setDate(t.getDate() + 1);
	if (date === localDay(t)) return "Tomorrow";
	return new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
};

/** A plan title split into its keywords and the rest:
 *  "Paper 1 — Diagnostic (100 min, iPad)" → "Paper 1" / "Diagnostic, 100 min, iPad";
 *  "(If time) Definitions: ε–δ, continuity" → "Definitions" / "ε–δ, continuity, if time". Pure. */
export function splitPlanTitle(title: string): { key: string; rest: string } {
	let t = title.trim().replace(/\b(?:paper|att|item)_[a-z0-9]+,?\s*/gi, "");
	const extra: string[] = [];
	const lead = /^\(([^)]{1,40})\)\s*/.exec(t);
	if (lead) { extra.push(lead[1]!.toLowerCase()); t = t.slice(lead[0].length); }
	const cut = /\s+[—–]\s+|\s+-\s+|:\s+/.exec(t);
	let key = cut && cut.index >= 3 ? t.slice(0, cut.index) : t;
	let rest = cut && cut.index >= 3 ? t.slice(cut.index + cut[0].length) : "";
	// Brackets in the keywords are details: "Flux (computed directly) vs Stokes".
	const inner: string[] = [];
	key = key.replace(/\s*\(([^)]*)\)/g, (_, x: string) => { inner.push(x); return ""; }).replace(/\s*\($/, "");
	// Still a sentence: keep the first item of a list.
	if (key.length > 34) { const m = /,\s+|\s+\+\s+/.exec(key); if (m && m.index >= 6) { rest = [key.slice(m.index + m[0].length), rest].filter(Boolean).join("; "); key = key.slice(0, m.index); } }
	rest = [...inner, rest].filter(Boolean).join(", ");
	return { key: key.trim(), rest: [rest.replace(/\s+/g, " ").trim(), ...extra].filter(Boolean).join(", ") };
}

const PANEL_KEY = "lh.practiceTaskPanel.open";
const LABEL = "text-xs uppercase tracking-widest text-muted-foreground/70";

/** The right-hand task list of an exam-practice chat: a live countdown to the
 *  exam, then the plan from today on (plus anything left over from earlier
 *  days), each item ticked off here. Collapses to a slim strip. Styled like
 *  the sidebar: prose names, small grey mono meta, quiet section labels. */
export function PracticeTaskPanel({ chatId }: { chatId: string }) {
	const folder = usePracticeFolder(chatId);
	const [state, setState] = useState<PracticeState | null>(null);
	const [tick, setTick] = useState(0);
	const [open, setOpen] = useState(true);
	const [now, setNow] = useState(() => Date.now());
	const [error, setError] = useState<string | null>(null);
	useEffect(() => { try { setOpen(localStorage.getItem(PANEL_KEY) !== "0"); } catch { /* private mode */ } }, []);
	useServerEvent("sources-changed", () => setTick((t) => t + 1));
	useEffect(() => {
		if (!folder) return;
		let live = true;
		void fetch(`/api/practice/${encodeURIComponent(folder)}`, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((s) => { if (live && s) setState(s as PracticeState); }).catch(() => {});
		return () => { live = false; };
	}, [folder, tick]);
	useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
	const toggle = useCallback(() => setOpen((o) => { try { localStorage.setItem(PANEL_KEY, o ? "0" : "1"); } catch { /* private mode */ } return !o; }), []);
	const setStatus = useCallback(async (item: PlanItem, status: PlanItem["status"]) => {
		if (!folder) return;
		setError(null);
		setState((s) => s && { ...s, plan: s.plan.map((d) => ({ ...d, items: d.items.map((i) => (i.id === item.id ? { ...i, status } : i)) })) });
		try {
			const r = await fetch(`/api/practice/${encodeURIComponent(folder)}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ itemId: item.id, status }) });
			const body = await r.json();
			if (!r.ok) throw new Error(body?.error ?? "Could not save.");
			setState(body as PracticeState);
		} catch (e) { setError((e as Error).message); setTick((t) => t + 1); }
	}, [folder]);
	if (!folder || !state) return null;
	const today = localDay();
	const start = examStart(state.exam);
	const left = start ? start.getTime() - now : null;
	const examName = (state.exam?.name ?? "Exam").replace(/\s*\(.*\)\s*$/, "");
	const days = [...state.plan].sort((a, b) => a.date.localeCompare(b.date));
	const earlier = days.filter((d) => d.date < today).flatMap((d) => d.items.filter((i) => i.status === "todo" || i.status === "started").map((i) => ({ ...i, from: d.date })));
	const upcoming = days.filter((d) => d.date >= today && d.items.length);
	const todayItems = days.find((d) => d.date === today)?.items ?? [];
	const doneToday = todayItems.filter((i) => i.status === "done").length;
	if (!open) return (
		<aside data-testid="practice-task-panel" className="flex w-10 shrink-0 flex-col items-center gap-4 border-l border-border pt-[18px]">
			<button type="button" onClick={toggle} title="Show tasks" aria-label="Show tasks" className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground">
				<ChevronLeftIcon className="size-4" />
			</button>
			{left !== null && left > 0 && <span className="text-xs tabular-nums text-muted-foreground [writing-mode:vertical-rl]">{countdown(left).days}d</span>}
			{todayItems.length > 0 && <span className="text-xs tabular-nums text-muted-foreground/70 [writing-mode:vertical-rl]">{doneToday}/{todayItems.length}</span>}
		</aside>
	);
	const row = (i: PlanItem & { from?: string }) => {
		const done = i.status === "done", skipped = i.status === "skipped", off = done || skipped;
		const { key, rest } = splitPlanTitle(i.title);
		const meta = [rest, i.status === "started" ? "in progress" : "", i.from ? `from ${dayLabel(i.from, today).toLowerCase()}` : "", skipped ? "skipped" : ""].filter(Boolean).join(" · ");
		return (
			<li key={i.id} className="group flex items-start gap-3 rounded-md px-2 py-2 hover:bg-accent/60" title={i.title}>
				<button type="button" role="checkbox" aria-checked={done} aria-label={done ? `Mark "${key}" not done` : `Mark "${key}" done`}
					onClick={() => void setStatus(i, done ? "todo" : "done")}
					className={cn("mt-[3px] flex size-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors",
						done ? "border-transparent bg-muted-foreground/80 text-background" : "border-muted-foreground/40 hover:border-foreground")}>
					{done && <CheckIcon className="size-3" strokeWidth={3} />}
				</button>
				<div className="min-w-0 flex-1">
					<div className="flex items-baseline gap-2">
						<span className={cn("min-w-0 flex-1 truncate font-prose text-[15px] leading-5 text-foreground", off && "text-muted-foreground/70 line-through decoration-muted-foreground/40")}>{key}</span>
						<span className="shrink-0 text-xs tabular-nums text-muted-foreground/60">{i.minutes}m</span>
					</div>
					{meta && <div className={cn("mt-0.5 line-clamp-2 text-xs leading-4 text-muted-foreground/70", off && "text-muted-foreground/50")}>{meta}</div>}
				</div>
				{!done && <button type="button" onClick={() => void setStatus(i, skipped ? "todo" : "skipped")} className="mt-0.5 hidden shrink-0 text-xs text-muted-foreground/70 hover:text-foreground group-hover:block">{skipped ? "undo" : "skip"}</button>}
			</li>
		);
	};
	return (
		<aside data-testid="practice-task-panel" className="flex w-72 shrink-0 flex-col border-l border-border">
			<div className="flex h-15 shrink-0 items-center border-b border-border pl-5 pr-3">
				<span className={cn(LABEL, "flex-1")}>Tasks</span>
				<button type="button" onClick={toggle} title="Hide tasks" aria-label="Hide tasks" className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground">
					<ChevronRightIcon className="size-4" />
				</button>
			</div>
			<div className="min-h-0 flex-1 overflow-y-auto px-3 pb-6">
				{start && left !== null && (() => {
					const c = countdown(left);
					return (
						<div className="px-2 pb-5 pt-5">
							<div className="truncate font-prose text-sm text-muted-foreground" title={state.exam?.name}>{examName}</div>
							{left > 0 ? (
								<div className="mt-1 flex items-baseline gap-2">
									<span className="font-title text-4xl tracking-tight text-foreground">{c.days}<span className="ml-0.5 text-2xl text-muted-foreground">d</span></span>
									<span className="text-sm tabular-nums text-muted-foreground">{c.clock}</span>
								</div>
							) : <div className="mt-1 font-title text-3xl tracking-tight">Today</div>}
							<div className="mt-1 text-xs text-muted-foreground/70">{start.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })} · {start.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false })}</div>
						</div>
					);
				})()}
				{error && <div role="alert" className="px-2 pb-2 text-xs text-destructive">{error}</div>}
				{earlier.length > 0 && (
					<section className="border-t border-border pt-4 pb-2">
						<div className={cn(LABEL, "px-2")}>Left over</div>
						<ul className="mt-2">{earlier.map(row)}</ul>
					</section>
				)}
				{upcoming.map((d) => {
					const done = d.items.filter((i) => i.status === "done").length;
					return (
						<section key={d.date} className="border-t border-border pt-4 pb-2">
							<div className="flex items-baseline px-2">
								<span className={cn(LABEL, "flex-1", d.date === today && "text-foreground")}>{dayLabel(d.date, today)}</span>
								<span className="text-xs tabular-nums text-muted-foreground/60">{done}/{d.items.length}</span>
							</div>
							<ul className="mt-2">{d.items.map((i) => row(i))}</ul>
						</section>
					);
				})}
				{!earlier.length && !upcoming.length && <div className="px-2 pt-6 text-xs text-muted-foreground/70">No plan yet.</div>}
			</div>
		</aside>
	);
}
