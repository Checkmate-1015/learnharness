"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2Icon, MicIcon } from "lucide-react";
import { useSettingsDialog } from "@/components/settings/settings-dialog";
import { Hint } from "@/components/ui/hint";
import { DICTATION_SAMPLE_RATE } from "@/src/core";
import { useDictationLanguage } from "@/components/dictation-preference";
import { setDictationActive } from "@/components/dictation-state";
import { dispatchFocusedPluginShortcut } from "@/components/plugin-input-focus";
import { DICTATION_KEYLESS, DictationSetupError, DictationTransportError, startDictationSession, warmDeepgram, type DictationSession } from "@/components/dictation-engines";
export { isDictationActive } from "@/components/dictation-state";
export { DICTATION_KEYLESS, WARM_TOKEN_TTL_MS, createWarmMinter, type WarmMinter } from "@/components/dictation-engines";

/** Shared recorder: one mic, a fixed destination, meter-only feedback, and
 * one deferred append. Engine sessions own transport and transcription, never
 * the input. The generation guard retires every pending await on cancellation.
 * Preserve the warmed audio graph and the owner's meter tuning. */
const METER_FLOOR_DB = -50;
const METER_CEILING_DB = -10;
export const METER_TICK_MS = 60;
export const METER_CELLS = 48;
export const DEEPGRAM_KEY_ID = "DEEPGRAM_API_KEY";
export const DICTATION_ACTIVE_ELSEWHERE = "Dictation is active elsewhere";

let recordingOwner: symbol | null = null;
let recordingTarget: ((text: string) => unknown) | null = null;
const controllers = new Map<symbol, { primary: boolean; toggle: () => void; cancel: () => void; finish: () => Promise<void> }>();
function toggleGlobalDictation() {
	if (dispatchFocusedPluginShortcut("toggle-dictation")) return;
	for (const controller of controllers.values()) {
		if (controller.primary) { controller.toggle(); return; }
	}
}
function cancelGlobalDictation() {
	if (recordingOwner) controllers.get(recordingOwner)?.cancel();
}
/** Finish the window's live run, whichever controller owns it: its text
 *  lands in that run's own destination (the split screen hands the dock to
 *  another window, and no run may keep recording without its indicator). */
export function finishActiveDictation(): Promise<void> {
	return (recordingOwner && controllers.get(recordingOwner)?.finish()) || Promise.resolve();
}
function registerController(id: symbol, controller: { primary: boolean; toggle: () => void; cancel: () => void; finish: () => Promise<void> }) {
	if (controllers.size === 0) {
		window.addEventListener("lh:kbd-toggle-dictation", toggleGlobalDictation);
		window.addEventListener("lh:kbd-cancel-dictation", cancelGlobalDictation);
	}
	controllers.set(id, controller);
	return () => {
		controllers.delete(id);
		if (controllers.size === 0) {
			window.removeEventListener("lh:kbd-toggle-dictation", toggleGlobalDictation);
			window.removeEventListener("lh:kbd-cancel-dictation", cancelGlobalDictation);
		}
	};
}

// ─── Wispr Flow engine (local Intel-build patch) ──────────────────────────
// When the desktop shell reports Wispr Flow installed, a run toggles Wispr
// Flow's hands-free mode (wispr-flow://start|stop-hands-free) instead of
// streaming to Deepgram. Wispr Flow types into whatever field has keyboard
// focus, so a run pins focus (caret at the end) on its destination field
// and stays "stopping" until Wispr's insertion lands there (or times out).
export type DictationEngine = "deepgram" | "wispr";
// The same engine also drives Handy (free local Whisper/Parakeet): the shell's
// available() names the app it will use ("Handy" or "Wispr Flow"), and Handy
// pastes the whole transcript once it finishes transcribing on the CPU, which
// on an Intel Mac takes seconds, hence the longer settle wait.
const WISPR_SETTLE_MS = 6000; // longest wait for Wispr's transcript after stop
const HANDY_SETTLE_MS = 20000; // Handy transcribes locally after stop
const WISPR_QUIET_MS = 400; // after the first insertion, end once input goes quiet
let wisprProbe: Promise<boolean> | null = null;
let externalName = "Wispr Flow";
type ExternalBridge = { engines?: () => Promise<string[]>; use?: (name: string) => Promise<string | false> };
/** The installed apps the Dictate bar can switch between (local patch). */
function useExternalEngines(enabled: boolean) {
	const [name, setName] = useState(externalName);
	const [engines, setEngines] = useState<string[]>([]);
	useEffect(() => {
		if (!enabled) return;
		let live = true;
		setName(externalName);
		const bridge = window.lh?.wispr as ExternalBridge | undefined;
		void bridge?.engines?.().then((list) => { if (live && Array.isArray(list)) setEngines(list); }, () => {});
		return () => { live = false; };
	}, [enabled]);
	const switchTo = useCallback(async (next: string) => {
		const bridge = window.lh?.wispr as ExternalBridge | undefined;
		const now = await bridge?.use?.(next).catch(() => false);
		if (typeof now === "string" && now) {
			externalName = now;
			wisprProbe = Promise.resolve(true);
			setName(now);
		}
	}, []);
	return { name, engines, switchTo };
}
function wisprAvailable(): Promise<boolean> {
	const bridge = typeof window === "undefined" ? undefined : window.lh?.wispr;
	if (!bridge) return Promise.resolve(false);
	wisprProbe ??= bridge.available().then((name) => {
		if (typeof name === "string" && name) externalName = name;
		return Boolean(name);
	}, () => false);
	return wisprProbe;
}
function editableField(el: Element | null): HTMLElement | null {
	if (!(el instanceof HTMLElement)) return null;
	const marked = el.closest<HTMLElement>("[data-file-path-input]");
	if (marked) return marked;
	if (el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && (el.type === "text" || el.type === "search"))) return el;
	return el.isContentEditable ? el : null;
}
/** The field Wispr Flow should type into: the focused one, else (core runs)
 *  the pending question's field, else the page's default composer. */
function wisprField(fallback: boolean): HTMLElement | null {
	const focused = editableField(document.activeElement);
	if (focused || !fallback) return focused;
	const question = questionTarget
		? document.querySelector<HTMLElement>('[data-testid="question-dock"] [data-file-path-input], [data-testid="practice-dock"] [data-file-path-input], [data-testid="plugin-question-dock"] [data-file-path-input]')
		: null;
	return question ?? document.querySelector<HTMLElement>("[data-file-path-default]") ?? document.querySelector<HTMLElement>("[data-file-path-input]");
}
function focusAtEnd(el: HTMLElement) {
	if (!el.isConnected || document.activeElement === el) return; // keep a live caret
	el.focus();
	if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
		el.setSelectionRange(el.value.length, el.value.length);
		return;
	}
	const selection = window.getSelection();
	if (!selection) return;
	const range = document.createRange();
	range.selectNodeContents(el);
	range.collapse(false);
	selection.removeAllRanges();
	selection.addRange(range);
}
let sharedCtx: AudioContext | null = null;
let workletModule: Promise<void> | null = null;
function ensureAudioGraph(): { ctx: AudioContext; module: Promise<void> } {
	if (!sharedCtx) sharedCtx = new AudioContext({ sampleRate: DICTATION_SAMPLE_RATE });
	if (!workletModule) {
		workletModule = sharedCtx.audioWorklet.addModule("/worklets/pcm-capture.js").catch((error: unknown) => {
			workletModule = null;
			throw error;
		});
	}
	return { ctx: sharedCtx, module: workletModule };
}

export function rmsToMeter(rms: number): number {
	if (rms <= 0) return 0;
	const db = 20 * Math.log10(rms);
	return Math.max(0, Math.min(1, (db - METER_FLOOR_DB) / (METER_CEILING_DB - METER_FLOOR_DB)));
}

let questionTarget: ((text: string) => void | Promise<void>) | null = null;
let composerTarget: ((text: string) => void) | null = null;

/** File references use the same default destination as dictation. */
export function appendToPrimaryInput(text: string): boolean {
	const target = questionTarget ?? composerTarget;
	if (!target) return false;
	target(text);
	return true;
}
let dictationFinisher: (() => Promise<void>) | null = null;
export function finishDictation(): Promise<void> {
	return dictationFinisher ? dictationFinisher() : Promise.resolve();
}
export function joinDictation(current: string, final: string): string {
	return current ? current.replace(/\s+$/, "") + " " + final : final;
}
export function usePluginQuestionDictationTarget(append: (text: string) => void | Promise<void>, claimed: boolean) {
	useEffect(() => {
		if (!claimed) return;
		questionTarget = append;
		return () => {
			if (questionTarget === append) {
				if (recordingTarget === append) cancelGlobalDictation();
				questionTarget = null;
			}
		};
	}, [append, claimed]);
}
export function useDictationTarget(append: (text: string) => void, claimed: boolean) {
	useEffect(() => {
		if (!claimed) return;
		questionTarget = append;
		return () => { if (questionTarget === append) questionTarget = null; };
	}, [append, claimed]);
}

export type DictationPhase = "idle" | "connecting" | "recording" | "stopping";
export interface DictationDestination { id: string; append: (text: string) => void | Promise<void> }
export type Dictation = {
	phase: DictationPhase;
	/** Which engine a run uses: Deepgram streaming, or Wispr Flow hands-free. */
	engine?: DictationEngine;
	/** One shared recorder; an explicit side destination never claims the main input. */
	destinationId: string;
	blocked?: boolean;
	toggleFor: (destination: DictationDestination) => void;
	finishFor: (destinationId: string) => Promise<void>;
	error: string | null;
	/** Settings destination for missing setup, not a transport failure. */
	setupRow?: string | null;
	levelRef: { current: number };
	active: boolean;
	toggle: () => void;
	stop: () => void;
	/** Wait for the final transcript to reach its original destination. */
	finish: () => Promise<void>;
	cancel: () => void;
	clearError: () => void;
};

export function useDictation({ append, destination = "primary", disabled = false }: {
	append: (text: string) => void;
	destination?: "primary" | "explicit";
	disabled?: boolean;
}): Dictation {
	const primary = destination === "primary";
	const owner = useRef(Symbol("dictation")).current;
	const { confirmRecordingConfig, selectedEngine } = useDictationLanguage();
	const [phase, setPhaseState] = useState<DictationPhase>("idle");
	const phaseRef = useRef<DictationPhase>("idle");
	const setPhase = useCallback((next: DictationPhase) => { phaseRef.current = next; setPhaseState(next); }, []);
	const [destinationId, setDestinationId] = useState("main");
	const destinationRef = useRef<DictationDestination | null>(null);
	const disabledRef = useRef(disabled);
	disabledRef.current = disabled;
	const [error, setError] = useState<string | null>(null);
	const [setupRow, setSetupRow] = useState<string | null>(null);
	const levelRef = useRef(0);
	const appendRef = useRef(append);
	appendRef.current = append;
	useEffect(() => {
		if (!primary) return;
		const target = (text: string) => appendRef.current(text);
		composerTarget = target;
		return () => { if (composerTarget === target) composerTarget = null; };
	}, [primary]);

	const controllerRef = useRef<AbortController | null>(null);
	const sessionRef = useRef<DictationSession | null>(null);
	const streamRef = useRef<MediaStream | null>(null);
	const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
	const workletRef = useRef<AudioWorkletNode | null>(null);
	const flushRef = useRef<(() => void) | null>(null);
	const genRef = useRef(0);
	const waitersRef = useRef<Array<{ resolve: () => void; reject: (error: unknown) => void }>>([]);
	const appendFailureRef = useRef<{ error: unknown } | null>(null);
	const appendPendingRef = useRef(false);
	/** Wispr Flow engine (local patch): probed once per window; a live run
	 *  remembers its field and how to detach its insertion listeners. */
	const [engine, setEngine] = useState<DictationEngine>("deepgram");
	useEffect(() => {
		let live = true;
		void wisprAvailable().then((ok) => { if (live && ok) setEngine("wispr"); });
		return () => { live = false; };
	}, []);
	const wisprRunRef = useRef<{ field: HTMLElement | null; detach?: () => void } | null>(null);
	const wisprSafetyRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	const selectedRef = useRef(selectedEngine);
	selectedRef.current = selectedEngine;
	// Warm only the selected streaming engine, not every mounted input.
	useEffect(() => { if (selectedEngine === "deepgram") warmDeepgram(); }, [selectedEngine]);
	useEffect(() => { if (phaseRef.current === "idle") { setError(null); setSetupRow(null); } }, [selectedEngine]);

	const stopMic = useCallback(() => {
		for (const track of streamRef.current?.getTracks() ?? []) track.stop();
		streamRef.current = null;
		sourceRef.current?.disconnect();
		sourceRef.current = null;
	}, []);

	/** Tear down once; preserve finalized streaming words even on failure. */
	const cleanup = useCallback((text = "", failure?: { error: unknown }, warmNext = true) => {
		const endGen = ++genRef.current;
		wisprRunRef.current?.detach?.();
		wisprRunRef.current = null;
		if (wisprSafetyRef.current) {
			clearTimeout(wisprSafetyRef.current);
			wisprSafetyRef.current = null;
		}
		const wasOwner = recordingOwner === owner;
		controllerRef.current?.abort(); controllerRef.current = null;
		sessionRef.current?.cancel(); sessionRef.current = null;
		flushRef.current?.(); flushRef.current = null;
		stopMic();
		workletRef.current?.disconnect(); workletRef.current = null;
		let appended: unknown;
		let deliveryFailure = appendPendingRef.current;
		if (deliveryFailure) failure = { error: new DOMException("Dictation transcript delivery canceled", "AbortError") };
		appendPendingRef.current = false;
		if (text && !deliveryFailure) {
			try { appended = (destinationRef.current?.append ?? appendRef.current)(text); }
			catch (error) { failure = { error }; deliveryFailure = true; }
		}
		const complete = (failed?: { error: unknown }) => {
			if (endGen !== genRef.current) return;
			appendPendingRef.current = false;
			appendFailureRef.current = deliveryFailure && failed ? failed : null;
			if (failed) {
				if (failed.error instanceof DictationSetupError) setSetupRow("dictation");
				setError(failed.error instanceof Error ? failed.error.message : "Dictation failed");
			}
			if (recordingOwner === owner) {
				recordingOwner = null; recordingTarget = null; setDictationActive(false);
			}
			setPhase("idle");
			for (const waiter of waitersRef.current.splice(0)) {
				if (failed) waiter.reject(failed.error); else waiter.resolve();
			}
			if (warmNext && wasOwner && selectedRef.current === "deepgram") warmDeepgram();
		};
		if (appended && typeof (appended as PromiseLike<unknown>).then === "function") {
			appendPendingRef.current = true;
			setPhase("stopping");
			void Promise.resolve(appended).then(() => complete(failure), (error: unknown) => { deliveryFailure = true; complete({ error }); });
		} else complete(failure);
	}, [owner, setPhase, stopMic]);

	const stop = useCallback(() => {
		if (phaseRef.current !== "recording" && phaseRef.current !== "connecting") return;
		setPhase("stopping");
		const gen = genRef.current;
		// Wispr Flow engine (local patch): refocus the run's field, ask Wispr
		// to stop, then end the run once its insertion lands there and input
		// goes quiet, or after WISPR_SETTLE_MS (nothing said / Wispr stopped
		// elsewhere). cleanup() detaches the listeners on every terminal path.
		const wispr = wisprRunRef.current;
		if (wispr) {
			const field = wispr.field?.isConnected ? wispr.field : null;
			if (field) focusAtEnd(field);
			let quiet: ReturnType<typeof setTimeout> | null = null;
			const end = () => {
				if (gen === genRef.current) cleanup();
			};
			const landed = (event: Event) => {
				if (field && !(event.target instanceof Node && field.contains(event.target))) return;
				if (quiet) clearTimeout(quiet);
				quiet = setTimeout(end, WISPR_QUIET_MS);
			};
			document.addEventListener("input", landed, true);
			document.addEventListener("paste", landed, true);
			wispr.detach = () => {
				document.removeEventListener("input", landed, true);
				document.removeEventListener("paste", landed, true);
				if (quiet) clearTimeout(quiet);
			};
			wisprSafetyRef.current = setTimeout(end, externalName === "Handy" ? HANDY_SETTLE_MS : WISPR_SETTLE_MS);
			void window.lh?.wispr?.stop().catch(() => {});
			return;
		}
		const session = sessionRef.current;
		const worklet = workletRef.current;
		stopMic();
		// A pending permission/setup with no capture graph has no audio to keep.
		if (!session || !worklet) { cleanup(); return; }
		// Drain messages already posted by the worklet and its final short frame.
		// Cancel releases the flush waiter too, but the generation is then stale.
		const finish = () => {
			flushRef.current = null;
			if (gen !== genRef.current) return;
			worklet.disconnect(); workletRef.current = null;
			session.finish();
		};
		if (typeof worklet.port.postMessage !== "function") { finish(); return; }
		const timer = setTimeout(() => {
			if (gen === genRef.current) cleanup("", { error: new Error("Could not finish audio capture") });
		}, 1000);
		flushRef.current = () => { clearTimeout(timer); finish(); };
		worklet.port.postMessage({ type: "flush" });
	}, [cleanup, setPhase, stopMic]);

	const start = useCallback(async (destination?: DictationDestination) => {
		if (disabledRef.current || phaseRef.current !== "idle") return;
		if (recordingOwner !== null && recordingOwner !== owner) { setError(DICTATION_ACTIVE_ELSEWHERE); return; }
		const target = destination ?? { id: "main", append: primary ? questionTarget ?? appendRef.current : (text: string) => appendRef.current(text) };
		destinationRef.current = target; setDestinationId(target.id);
		recordingOwner = owner; recordingTarget = target.append; setDictationActive(true);
		setError(null); setSetupRow(null); appendFailureRef.current = null;
		setPhase("connecting");
		const gen = ++genRef.current;
		// Wispr Flow engine (local patch): resolve the field synchronously,
		// before any await can let focus wander, then hand off to Wispr.
		const wisprTarget = window.lh?.wispr ? wisprField(primary && !destination) : null;
		if (await wisprAvailable()) {
			if (gen !== genRef.current) return;
			wisprRunRef.current = { field: wisprTarget };
			if (wisprTarget) focusAtEnd(wisprTarget);
			let started = false;
			try {
				started = await window.lh!.wispr!.start();
			} catch {}
			if (gen !== genRef.current) return;
			if (!started) {
				setError(`Couldn't start ${externalName}`);
				cleanup();
				return;
			}
			setPhase("recording");
			return;
		}
		if (gen !== genRef.current) return;
		const controller = new AbortController();
		controllerRef.current = controller;
		try {
			const config = await confirmRecordingConfig();
			if (gen !== genRef.current) return;
			if (!config) throw new DictationSetupError("Choose a dictation engine in Settings.", "dictation");
			const session = await startDictationSession(config, {
				ready: () => { if (gen === genRef.current && phaseRef.current === "connecting") setPhase("recording"); },
				limit: () => { if (gen === genRef.current) stop(); },
			}, controller.signal);
			if (gen !== genRef.current) { session.cancel(); return; }
			sessionRef.current = session;
			void session.result.then(text => {
				if (gen === genRef.current) cleanup(text);
			}, error => {
				if (gen === genRef.current) cleanup(error instanceof DictationTransportError ? error.transcript : "", { error });
			});
			const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
			if (gen !== genRef.current) { for (const track of stream.getTracks()) track.stop(); return; }
			streamRef.current = stream;
			const { ctx, module } = ensureAudioGraph();
			await module;
			if (ctx.state === "suspended") await ctx.resume();
			if (gen !== genRef.current) return;
			const worklet = new AudioWorkletNode(ctx, "pcm-capture");
			workletRef.current = worklet;
			worklet.port.onmessage = (event) => {
				if (gen !== genRef.current) return;
				const msg = event.data as { type: string; rms?: number; buffer?: Int16Array | ArrayBuffer };
				if (msg.type === "flushed") flushRef.current?.();
				else if (msg.type === "level") levelRef.current = msg.rms ?? 0;
				else if (msg.type === "audio" && msg.buffer) session.push(msg.buffer instanceof Int16Array ? msg.buffer : new Int16Array(msg.buffer));
			};
			const source = ctx.createMediaStreamSource(stream);
			sourceRef.current = source;
			source.connect(worklet); worklet.connect(ctx.destination);
			session.connect();
		} catch (error) {
			if (gen !== genRef.current) return;
			if (error instanceof DictationSetupError) {
				// The next click opens the engine chooser, just as a keyless
				// Deepgram recording previously opened the key row.
				cleanup("", { error }, false);
				return;
			}
			const message = error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "SecurityError")
				? "Microphone permission denied" : error instanceof Error ? error.message : "Dictation unavailable";
			cleanup("", { error: new Error(message) });
		}
	}, [confirmRecordingConfig, cleanup, owner, primary, setPhase, stop]);

	const cancel = useCallback(() => { if (phaseRef.current !== "idle") cleanup(); }, [cleanup]);
	const finishCurrent = useCallback((): Promise<void> => new Promise((resolve, reject) => {
		if (phaseRef.current === "idle") {
			if (appendFailureRef.current) reject(appendFailureRef.current.error); else resolve();
			return;
		}
		waitersRef.current.push({ resolve, reject });
		if (phaseRef.current === "recording" || phaseRef.current === "connecting") stop();
	}), [stop]);
	const finishFor = useCallback((id: string) => destinationRef.current?.id === id ? finishCurrent() : Promise.resolve(), [finishCurrent]);
	const finish = useCallback(() => finishFor("main"), [finishFor]);
	useEffect(() => {
		if (!primary) return;
		dictationFinisher = finish;
		return () => { if (dictationFinisher === finish) dictationFinisher = null; };
	}, [finish, primary]);
	const toggleFor = useCallback((destination?: DictationDestination) => {
		if (phaseRef.current === "idle") void start(destination);
		else if (phaseRef.current === "recording" || phaseRef.current === "connecting") stop();
	}, [start, stop]);
	const toggle = useCallback(() => toggleFor(), [toggleFor]);
	useEffect(() => () => cleanup("", undefined, false), [cleanup]);
	useEffect(() => registerController(owner, { primary, toggle, cancel, finish: finishCurrent }), [owner, primary, toggle, cancel, finishCurrent]);
	return { phase, engine, destinationId, toggleFor, finishFor, error, setupRow, levelRef, active: phase !== "idle", toggle, stop, finish, cancel, clearError: () => { setError(null); setSetupRow(null); } };
}

/** The meter is the only live recording feedback. */
export function DictationBar({ dictation, disabled = false }: { dictation: Dictation; disabled?: boolean }) {
	const { phase, error, levelRef, toggle, active, clearError, blocked, engine, setupRow } = dictation;
	const { open: openSettings } = useSettingsDialog();
	/** Wispr Flow engine (local patch): clicks must not steal keyboard focus
	 *  from the field Wispr Flow types into. */
	const wispr = engine === "wispr";
	const keepFocus = wispr ? (event: { preventDefault(): void }) => event.preventDefault() : undefined;
	const external = useExternalEngines(wispr);
	const idleLabel = wispr ? `Dictate (${external.name})` : "Dictate";
	const otherEngine = wispr ? external.engines.find((e) => e !== external.name) : undefined;
	const row = setupRow ?? (error === DICTATION_KEYLESS ? "dictation" : null);
	const [levels, setLevels] = useState<number[]>(() => new Array(METER_CELLS).fill(0));
	const [cellCount, setCellCount] = useState(METER_CELLS);
	const meterRef = useRef<HTMLDivElement | null>(null);
	useEffect(() => {
		if (!active) return;
		setLevels(new Array(METER_CELLS).fill(0));
		const id = setInterval(() => setLevels(ring => [...ring.slice(1), rmsToMeter(levelRef.current)]), METER_TICK_MS);
		return () => clearInterval(id);
	}, [active, levelRef]);
	useEffect(() => {
		if (!active) return;
		const el = meterRef.current;
		if (!el) return;
		const fit = () => setCellCount(Math.max(8, Math.min(METER_CELLS, Math.floor(el.clientWidth / 4))));
		fit();
		const ro = new ResizeObserver(fit); ro.observe(el);
		return () => ro.disconnect();
	}, [active]);
	if (!active) {
		const idleButton = (
			<Hint
				// The error line truncates in the button; its tooltip reveals it.
				label={error ?? idleLabel}
				action={error ? undefined : "toggle-dictation"}
				side="top"
			>
				<button
					type="button"
					onMouseDown={keepFocus}
					onClick={() => {
						if (row) {
							clearError();
							openSettings("keys", row);
						} else {
							toggle();
						}
					}}
					disabled={disabled || blocked}
					aria-label={error ? `Dictation failed: ${error}` : "Start dictation"}
					data-testid="dictation-toggle"
					className="flex h-7 w-full items-center justify-center gap-1.5 rounded-md border border-border/50 bg-card/50 text-xs text-muted-foreground/70 shadow-lg backdrop-blur transition-colors hover:border-border hover:text-muted-foreground"
				>
					<MicIcon className="size-3.5" />
					<span className="max-w-full truncate">{error ?? idleLabel}</span>
				</button>
			</Hint>
		);
		if (!otherEngine) return idleButton;
		return (
			<div className="flex w-full min-w-0 items-center gap-1" data-testid="dictation-engine-row">
				<div className="min-w-0 flex-1">{idleButton}</div>
				<Hint label={`Dictate with ${otherEngine} instead`} side="top">
					<button
						type="button"
						onMouseDown={keepFocus}
						onClick={() => void external.switchTo(otherEngine)}
						aria-label={`Switch dictation to ${otherEngine}`}
						data-testid="dictation-engine-switch"
						className="flex h-7 shrink-0 items-center rounded-md border border-border/50 bg-card/50 px-2 text-xs text-muted-foreground/70 shadow-lg backdrop-blur transition-colors hover:border-border hover:text-muted-foreground"
					>
						⇄ {otherEngine === "Wispr Flow" ? "Wispr" : otherEngine}
					</button>
				</Hint>
			</div>
		);
	}

	return (
		<div className="flex w-full min-w-0 items-center gap-2" data-testid="dictation-bar">
			<Hint label="Stop dictation (Esc)" side="top">
				<button
					type="button"
					onMouseDown={keepFocus}
					onClick={toggle}
					disabled={phase === "stopping"}
					aria-label="Stop dictation"
					data-testid="dictation-toggle"
					className="flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-destructive/10 px-2 text-xs font-medium text-destructive transition-colors hover:bg-destructive/20"
				>
					{phase === "stopping" ? <Loader2Icon className="size-3.5 animate-spin" /> : <MicIcon className="size-3.5" />}
					Stop
				</button>
			</Hint>
			<span className="size-1.5 shrink-0 animate-pulse rounded-full bg-destructive" aria-hidden />
			{wispr ? (
				<span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" data-testid="dictation-wispr-status">
					{phase === "stopping" ? (externalName === "Handy" ? "Handy is transcribing…" : `Inserting ${externalName} text…`) : phase === "connecting" ? `Starting ${externalName}…` : `${externalName} is listening — ⌘D or Stop to insert`}
				</span>
			) : (
			<div ref={meterRef} className="flex h-4 min-w-0 flex-1 items-center gap-[2px]" data-testid="dictation-meter">
				{levels.slice(-cellCount).map((v, i) => (
					<span
						key={i}
						className="min-w-0 flex-1 rounded-full bg-foreground/40"
						style={{ height: `${2 + Math.round(v * 14)}px` }}
					/>
				))}
			</div>
			)}
		</div>
	);
}
