import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { connectionAllowed, localAddresses } from "./network.ts";
import { currentQuestion } from "./question.ts";
import { findDataDir, paperImagePath, parseHandIn, publicPaper, readActivePaper, writeHandIn } from "./paper.ts";
import { detectImage } from "./image.ts";
import { pngSize } from "./png.ts";
export { detectImage, pngSize };
import { DEFAULT_PORT, MAX_IMAGE_SIDE, MAX_PAGES, type PadEvent, type PadPage, type PadState } from "./shared.ts";

interface Config { token: string; port: number; lan: boolean }
interface Pending { attachId: string; pages: PadPage[] }

const COOKIE = "lhpad";
const MAX_BODY_BYTES = 80 * 1024 * 1024;

/** The teacher-facing note this plugin adds to every agent. */
export const HANDWRITING_INSTRUCTIONS =
	"Handwritten or photographed work from an iPad: the learner may attach images of their own handwriting or photos of paper working, " +
	"derivations, proofs, diagrams, or printed material alongside an answer, their thinking, or a message. Read every attached page as " +
	"part of that response and engage with the specific steps you see, saying which line or step is right or wrong. If a symbol or step " +
	"is illegible, name exactly which one and ask instead of guessing.";

function safeEqual(a: string, b: string): boolean {
	const x = Buffer.from(a), y = Buffer.from(b);
	return x.length === y.length && timingSafeEqual(x, y);
}

/** Validate an attach body into host-ready native PNG or JPEG pages. */
export function parsePages(body: unknown): PadPage[] {
	const pages = (body as { pages?: unknown })?.pages;
	if (!Array.isArray(pages) || pages.length === 0) throw new Error("No pages to attach.");
	if (pages.length > MAX_PAGES) throw new Error(`At most ${MAX_PAGES} pages per attach.`);
	return pages.map((page, i) => {
		const data = (page as { data?: unknown })?.data;
		const info = typeof data === "string" ? detectImage(data) : null;
		if (!info) throw new Error(`Page ${i + 1} is not a valid PNG or JPEG image.`);
		if (info.width < 1 || info.height < 1 || info.width > MAX_IMAGE_SIDE || info.height > MAX_IMAGE_SIDE)
			throw new Error(`Page ${i + 1} is larger than ${MAX_IMAGE_SIDE} × ${MAX_IMAGE_SIDE} pixels.`);
		return { id: randomUUID(), mimeType: info.mimeType, data: data as string, width: info.width, height: info.height };
	});
}

/** IP literals, localhost and Tailscale MagicDNS names only (DNS-rebinding guard). */
export function hostAllowed(host: string | undefined): boolean {
	if (!host) return false;
	let name: string;
	try { name = new URL(`http://${host}`).hostname.replace(/^\[|\]$/g, "").toLowerCase(); } catch { return false; }
	return name === "localhost" || /^[\d.]+$/.test(name) || name.includes(":") || name.endsWith(".ts.net");
}

export function activate(ctx: PluginBackendContext): () => void {
	const configFile = path.join(ctx.dataDirectory, "config.json");
	const padDir = path.join(ctx.directory, "pad");
	let disposed = false;
	let config = loadConfig();
	let active: { sessionId: string | null; seenAt: number } = { sessionId: null, seenAt: 0 };
	const pending = new Map<string, Pending>();
	const clients = new Set<http.ServerResponse>();
	let padSeenAt = 0;
	const dataDir = findDataDir(ctx.dataDirectory);
	let listening = false, listenError: string | null = null;

	function loadConfig(): Config {
		try {
			const raw = JSON.parse(fs.readFileSync(configFile, "utf8")) as Partial<Config>;
			if (typeof raw.token === "string" && raw.token.length >= 32 && Number.isInteger(raw.port))
				return { token: raw.token, port: raw.port!, lan: raw.lan === true };
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error("[ipad-scratchpad] config unreadable; re-pairing required", error);
		}
		const fresh = { token: randomBytes(24).toString("hex"), port: DEFAULT_PORT, lan: false };
		saveConfig(fresh);
		return fresh;
	}
	function saveConfig(next: Config): void {
		fs.mkdirSync(ctx.dataDirectory, { recursive: true });
		const temporary = path.join(ctx.dataDirectory, `.config-${randomUUID()}.tmp`);
		try {
			fs.writeFileSync(temporary, JSON.stringify(next) + "\n", { flag: "wx", mode: 0o600 });
			fs.renameSync(temporary, configFile);
		} finally { fs.rmSync(temporary, { force: true }); }
	}

	// ── State pushed to the iPad ───────────────────────────────────────────
	function state(): PadState {
		const id = active.sessionId;
		const record = id ? ctx.learning.getSession(id) : null;
		// This server runs inside LearnHarness, so reaching it means the Mac is up.
		// The window's heartbeat only says WHICH session it shows; macOS throttles
		// timers in background windows, so a late heartbeat must not read as offline.
		const online = !!id;
		const held = id ? pending.get(id) : undefined;
		return {
			laptop: { online, sessionId: online ? id : null, title: online ? (record?.title ?? null) : null },
			question: online && record ? currentQuestion(record.messages as readonly unknown[]) : null,
			attached: { count: held?.pages.length ?? 0, attachId: held?.attachId ?? null },
			paper: (() => { const active = readActivePaper(dataDir); return active ? publicPaper(active) : null; })(),
		};
	}
	function send(event: PadEvent): void {
		const frame = `data: ${JSON.stringify(event)}\n\n`;
		for (const client of clients) client.write(frame);
	}
	let lastState = "";
	function pushState(force = false): void {
		const next = state(), key = JSON.stringify(next);
		if (!force && key === lastState) return;
		lastState = key;
		send({ type: "state", state: next });
	}
	function pagesChanged(sessionId: string): void {
		const held = pending.get(sessionId);
		ctx.events.emit("pages-changed", { sessionId, count: held?.pages.length ?? 0, attachId: held?.attachId ?? null });
		pushState();
	}

	// ── HTTP: the iPad's only door into LearnHarness ─────────────────────────
	const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };
	const csp = "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
	const json = (res: http.ServerResponse, status: number, body: unknown) => {
		res.writeHead(status, { ...headers, "Content-Type": "application/json; charset=utf-8" });
		res.end(JSON.stringify(body));
	};
	const page = (res: http.ServerResponse, status: number, html: string) => {
		res.writeHead(status, { ...headers, "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": csp });
		res.end(html);
	};
	const paired = (req: http.IncomingMessage): boolean => {
		const cookie = (req.headers.cookie ?? "").split(";").map((c) => c.trim()).find((c) => c.startsWith(`${COOKIE}=`));
		return !!cookie && safeEqual(cookie.slice(COOKIE.length + 1), config.token);
	};
	const unpairedHtml = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>iPad Scratchpad</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#141414;color:#e6e6e6;
font:16px -apple-system,system-ui,sans-serif;text-align:center;padding:24px;box-sizing:border-box}p{color:#8d8d8d;max-width:28rem;line-height:1.5}</style></head>
<body><div><h2>Not paired</h2><p>On your Mac, open LearnHarness, click <b>iPad</b> in a session's top bar, and scan the QR code with this iPad's camera.</p></div></body></html>`;

	function readBody(req: http.IncomingMessage): Promise<unknown> {
		return new Promise((resolve, reject) => {
			const chunks: Buffer[] = [];
			let size = 0;
			req.on("data", (chunk: Buffer) => {
				size += chunk.length;
				if (size > MAX_BODY_BYTES) { reject(new Error("Upload too large.")); req.destroy(); return; }
				chunks.push(chunk);
			});
			req.on("end", () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); } catch { reject(new Error("Expected JSON.")); } });
			req.on("error", reject);
		});
	}

	function serveStatic(res: http.ServerResponse, relative: string): void {
		const file = path.normalize(path.join(padDir, relative));
		if (!file.startsWith(padDir + path.sep)) return json(res, 404, { error: "Not found" });
		let bytes: Buffer;
		try { bytes = fs.readFileSync(file); } catch { return json(res, 404, { error: "Not found" }); }
		const type = file.endsWith(".js") ? "text/javascript; charset=utf-8" : file.endsWith(".css") ? "text/css; charset=utf-8"
			: file.endsWith(".woff2") ? "font/woff2" : file.endsWith(".woff") ? "font/woff" : file.endsWith(".ttf") ? "font/ttf"
			: file.endsWith(".png") ? "image/png" : file.endsWith(".html") ? "text/html; charset=utf-8" : "application/octet-stream";
		res.writeHead(200, { ...headers, "Content-Type": type, ...(type.startsWith("text/html") ? { "Content-Security-Policy": csp } : {}) });
		res.end(bytes);
	}

	async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
		if (disposed) return json(res, 503, { error: "Stopped" });
		if (!hostAllowed(req.headers.host)) return json(res, 421, { error: "Unexpected host name" });
		const url = new URL(req.url ?? "/", "http://pad.invalid");
		const method = req.method ?? "GET";
		if (method === "GET" && url.pathname === "/pair") {
			const code = url.searchParams.get("code") ?? "";
			if (!safeEqual(code, config.token)) return page(res, 403, unpairedHtml.replace("Not paired", "That pairing code is out of date"));
			res.writeHead(302, { ...headers, Location: "/", "Set-Cookie": `${COOKIE}=${config.token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000` });
			return void res.end();
		}
		if (!paired(req)) return url.pathname.startsWith("/api/") ? json(res, 401, { error: "Not paired" }) : page(res, 401, unpairedHtml);
		padSeenAt = Date.now();
		if (method !== "GET" && method !== "HEAD") {
			// Same-origin only: the pad's own page is the sole writer.
			const site = req.headers["sec-fetch-site"];
			if (site && site !== "same-origin") return json(res, 403, { error: "Cross-site request refused" });
		}
		if (method === "GET" && url.pathname === "/") return serveStatic(res, "index.html");
		if (method === "GET" && url.pathname.startsWith("/static/")) return serveStatic(res, url.pathname.slice("/static/".length));
		if (method === "GET" && url.pathname === "/api/state") return json(res, 200, state());
		if (method === "GET" && url.pathname === "/api/paper/image") {
			const file = paperImagePath(dataDir, readActivePaper(dataDir), url.searchParams.get("n") ?? "");
			let bytes: Buffer;
			try { if (!file) throw new Error(); bytes = fs.readFileSync(file); } catch { return json(res, 404, { error: "Not found" }); }
			res.writeHead(200, { ...headers, "Content-Type": "image/png", "Cache-Control": "private, max-age=3600" });
			return void res.end(bytes);
		}
		if (method === "GET" && url.pathname === "/api/events") {
			res.writeHead(200, { ...headers, "Content-Type": "text/event-stream; charset=utf-8", Connection: "keep-alive" });
			res.write(`retry: 2000\ndata: ${JSON.stringify({ type: "state", state: state() } satisfies PadEvent)}\n\n`);
			clients.add(res);
			ctx.events.emit("pad-connection", { connected: true });
			req.on("close", () => { clients.delete(res); ctx.events.emit("pad-connection", { connected: clients.size > 0 }); });
			return;
		}
		if (method === "POST" && url.pathname === "/api/attach") {
			let body: unknown;
			try { body = await readBody(req); } catch (error) { return json(res, 400, { error: (error as Error).message }); }
			const sessionId = state().laptop.sessionId;
			if (!sessionId) return json(res, 409, { error: "Open a session in LearnHarness on your Mac first." });
			let pages: PadPage[];
			try { pages = parsePages(body); } catch (error) { return json(res, 400, { error: (error as Error).message }); }
			const attachId = randomUUID();
			// Each attach REPLACES this session's pending pages: re-attaching after
			// more writing sends the current pages once, never duplicates.
			pending.set(sessionId, { attachId, pages });
			pagesChanged(sessionId);
			const submit = (body as { submit?: unknown }).submit === true;
			const requestId = submit ? randomUUID() : null;
			if (requestId) ctx.events.emit("submit-request", { sessionId, requestId, attachId });
			return json(res, 200, { attachId, count: pages.length, requestId });
		}
		if (method === "POST" && url.pathname === "/api/paper/submit") {
			const active = readActivePaper(dataDir);
			if (!active || !dataDir) return json(res, 409, { error: "No exam paper is open for the iPad on your Mac." });
			let body: unknown;
			try { body = await readBody(req); } catch (error) { return json(res, 400, { error: (error as Error).message }); }
			try {
				const written = writeHandIn(dataDir, active, parseHandIn(body, active));
				ctx.events.emit("paper-submitted", { key: active.key, title: active.title, pages: written.pages });
				pushState(true);
				return json(res, 200, { ok: true, pages: written.pages });
			} catch (error) { return json(res, 400, { error: (error as Error).message }); }
		}
		if (method === "POST" && url.pathname === "/api/detach") {
			const sessionId = state().laptop.sessionId;
			if (sessionId && pending.delete(sessionId)) pagesChanged(sessionId);
			return json(res, 200, { ok: true });
		}
		return json(res, 404, { error: "Not found" });
	}

	const server = http.createServer((req, res) => {
		handle(req, res).catch((error) => {
			console.error("[ipad-scratchpad] request failed", error);
			if (!res.headersSent) json(res, 500, { error: "Something went wrong on the Mac." });
			else res.end();
		});
	});
	// Network gate before any byte is read: Tailscale peers, this Mac, and
	// (only when enabled) the private local network. Everyone else is dropped.
	server.on("connection", (socket) => {
		if (!connectionAllowed(socket.localAddress, socket.remoteAddress, { lan: config.lan })) socket.destroy();
	});
	server.on("error", (error: NodeJS.ErrnoException) => {
		listening = false;
		listenError = error.code === "EADDRINUSE" ? `Port ${config.port} is already in use on this Mac.` : error.message;
		console.error("[ipad-scratchpad] listener error", error);
	});
	server.listen({ port: config.port, host: "::", ipv6Only: false }, () => { listening = true; listenError = null; });

	const heartbeat = setInterval(() => {
		for (const client of clients) client.write(": ping\n\n");
		pushState();
	}, 10_000);

	// ── The laptop frontend's bridge ────────────────────────────────────────
	const sessionArg = (input: unknown): string => {
		const id = (input as { sessionId?: unknown })?.sessionId;
		if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,200}$/.test(id)) throw new Error("Expected a valid sessionId.");
		return id;
	};
	const hello = () => {
		const addresses = localAddresses();
		return {
			port: config.port, lan: config.lan, listening, listenError,
			pairPath: `/pair?code=${config.token}`,
			tailscale: addresses.tailscale, localNetwork: addresses.lan,
			padConnected: clients.size > 0, padSeenAt,
		};
	};
	const unregister = [
		ctx.handle("hello", () => hello()),
		ctx.handle("set-active", (input) => {
			const raw = (input as { sessionId?: unknown })?.sessionId;
			const sessionId = raw === null ? null : sessionArg(input);
			active = { sessionId, seenAt: Date.now() };
			pushState();
			const held = sessionId ? pending.get(sessionId) : undefined;
			return { count: held?.pages.length ?? 0, attachId: held?.attachId ?? null, padConnected: clients.size > 0 };
		}),
		ctx.handle("get-pages", (input) => {
			const held = pending.get(sessionArg(input));
			return held ? { attachId: held.attachId, pages: held.pages } : { attachId: null, pages: [] };
		}),
		ctx.handle("consume-pages", (input) => {
			const sessionId = sessionArg(input), attachId = (input as { attachId?: unknown }).attachId;
			const held = pending.get(sessionId);
			if (held && held.attachId === attachId) {
				pending.delete(sessionId);
				pagesChanged(sessionId);
				send({ type: "accepted", attachId });
			}
			return { ok: true };
		}),
		ctx.handle("remove-pages", (input) => {
			const sessionId = sessionArg(input);
			if (pending.delete(sessionId)) pagesChanged(sessionId);
			return { ok: true };
		}),
		ctx.handle("remove-page", (input) => {
			const sessionId = sessionArg(input), { attachId, index } = (input ?? {}) as { attachId?: unknown; index?: unknown };
			const held = pending.get(sessionId);
			// The attach id guards against removing from a newer batch the iPad just sent.
			if (held && held.attachId === attachId && Number.isInteger(index) && (index as number) >= 0 && (index as number) < held.pages.length) {
				const pages = held.pages.filter((_, i) => i !== index);
				if (pages.length) pending.set(sessionId, { ...held, pages }); else pending.delete(sessionId);
				pagesChanged(sessionId);
			}
			return { ok: true };
		}),
		ctx.handle("submit-result", (input) => {
			const { requestId, ok, message } = (input ?? {}) as { requestId?: unknown; ok?: unknown; message?: unknown };
			if (typeof requestId === "string" && typeof ok === "boolean" && typeof message === "string")
				send({ type: "submit-result", requestId, ok, message: message.slice(0, 300) });
			return { ok: true };
		}),
		ctx.handle("repair", () => {
			config = { ...config, token: randomBytes(24).toString("hex") };
			saveConfig(config);
			for (const client of clients) client.end();
			clients.clear();
			return hello();
		}),
		ctx.handle("set-lan", (input) => {
			const lan = (input as { lan?: unknown })?.lan;
			if (typeof lan !== "boolean") throw new Error("Expected { lan: boolean }.");
			config = { ...config, lan };
			saveConfig(config);
			return hello();
		}),
	];
	const offEvents = ctx.events.on((event) => {
		if ((event.type === "turn-settled" || event.type === "record-changed" || event.type === "turn-started") &&
			"chatId" in event && event.chatId === active.sessionId) pushState();
	});
	const offInstructions = ctx.registerInstructions({ agents: ["prober", "teacher", "practice"], text: HANDWRITING_INSTRUCTIONS });

	return () => {
		if (disposed) return;
		disposed = true;
		clearInterval(heartbeat);
		for (const off of unregister) off();
		offEvents();
		offInstructions();
		for (const client of clients) client.end();
		clients.clear();
		server.close();
		server.closeAllConnections?.();
	};
}
