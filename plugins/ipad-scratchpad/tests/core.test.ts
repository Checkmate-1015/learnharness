import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { currentQuestion } from "../src/question.ts";
import { connectionAllowed, isTailscaleAddress, localAddresses } from "../src/network.ts";
import { hostAllowed, parsePages, pngSize } from "../src/backend.ts";
import { detectImage } from "../src/image.ts";
import { withPages } from "../src/main.ts";
import { markdownToHtml } from "../pad/markdown.ts";
import { scribbleTargets, scribbleTurns } from "../pad/scribble.ts";
import { closeLoop, lassoSelect, mapBox, moveTransform, outlineHandles, resizeTransform, strokesBox, transformPoints, transformStroke } from "../pad/select.ts";
import { InkInput, PAGE_H, densify, exportScale, inkBand, smoothTrail, strokesHit, trailSigma, widthAt, type InkStroke } from "../pad/ink.ts";

const quiz = (id: string, extra: Record<string, unknown> = {}) => ({ type: "toolCall", id, name: "quiz", arguments: {
	type: "check", question: "Is $Q^TQ=I$?", details: "Justify.", multiSelect: false,
	options: [{ label: "Yes", value: "y" }, { label: "No", value: "n" }], correctAnswer: "y", explanation: "SECRET", ...extra } });

describe("current question", () => {
	it("shows the pending question without its answer key", () => {
		const q = currentQuestion([{ role: "user", content: "hi" }, { role: "assistant", content: [{ type: "text", text: "x" }, quiz("c1")] }]);
		assert.ok(q);
		assert.equal(q.id, "c1"); assert.equal(q.label, "Check"); assert.equal(q.gated, true);
		assert.deepEqual(q.options, ["Yes", "No"]);
		assert.equal(JSON.stringify(q).includes("SECRET"), false);
		assert.equal(JSON.stringify(q).includes("correctAnswer"), false);
	});
	it("is null once answered, and picks the next unanswered sibling", () => {
		const msgs = [{ role: "assistant", content: [quiz("a"), quiz("b", { type: "predict" })] }, { role: "toolResult", toolCallId: "a" }];
		assert.equal(currentQuestion(msgs)?.id, "b");
		assert.equal(currentQuestion(msgs)?.label, "Prediction");
		assert.equal(currentQuestion([...msgs, { role: "toolResult", toolCallId: "b" }]), null);
	});
	it("ignores questions from older assistant messages", () => {
		assert.equal(currentQuestion([{ role: "assistant", content: [quiz("old")] }, { role: "assistant", content: [{ type: "text", text: "later" }] }]), null);
	});
	it("shows the active practice problem statement, never its model solution", () => {
		const problem = { type: "toolCall", id: "p1", name: "problem", arguments: { statement: "Prove $x$.", mode: "composition", modelSolution: "HIDDEN" } };
		const q = currentQuestion([{ role: "assistant", content: [problem] }, { role: "toolResult", toolCallId: "p1" }]);
		assert.equal(q?.kind, "problem"); assert.equal(q?.text, "Prove $x$.");
		assert.equal(JSON.stringify(q).includes("HIDDEN"), false);
		const concluded = [{ role: "assistant", content: [problem] }, { role: "assistant", content: [{ type: "toolCall", id: "k", name: "conclude", arguments: {} }] }];
		assert.equal(currentQuestion(concluded), null);
	});
});

describe("network gate", () => {
	const mine = { tailscale: ["100.101.1.2"], lan: ["192.168.1.20"] };
	it("accepts Tailscale peers on the Tailscale address and loopback", () => {
		assert.equal(connectionAllowed("100.101.1.2", "100.90.3.4", { lan: false }, mine), true);
		assert.equal(connectionAllowed("::ffff:127.0.0.1", "::ffff:127.0.0.1", { lan: false }, mine), true);
	});
	it("refuses the local network unless allowed, and anything public", () => {
		assert.equal(connectionAllowed("192.168.1.20", "192.168.1.30", { lan: false }, mine), false);
		assert.equal(connectionAllowed("192.168.1.20", "192.168.1.30", { lan: true }, mine), true);
		assert.equal(connectionAllowed("192.168.1.20", "8.8.8.8", { lan: true }, mine), false);
		assert.equal(connectionAllowed("100.101.1.2", "8.8.8.8", { lan: true }, mine), false);
	});
	it("never treats 100.64/10 on Wi-Fi (carrier NAT) as Tailscale", () => {
		const found = localAddresses({ en0: [{ address: "100.70.0.5", family: "IPv4", internal: false, netmask: "", mac: "", cidr: null }],
			utun4: [{ address: "100.88.1.1", family: "IPv4", internal: false, netmask: "", mac: "", cidr: null }] } as never);
		assert.deepEqual(found.tailscale, ["100.88.1.1"]);
		assert.equal(isTailscaleAddress("100.63.0.1"), false);
		assert.equal(isTailscaleAddress("fd7a:115c:a1e0::1"), true);
	});
	it("only answers to IP and MagicDNS host names", () => {
		assert.equal(hostAllowed("100.88.1.1:47950"), true);
		assert.equal(hostAllowed("my-mac.tail1234.ts.net:47950"), true);
		assert.equal(hostAllowed("evil.example.com"), false);
	});
});

describe("page uploads", () => {
	const header = (w: number, h: number) => {
		const b = Buffer.alloc(33);
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
		b.writeUInt32BE(13, 8); b.write("IHDR", 12, "ascii"); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
		return b.toString("base64");
	};
	const jpeg = (w: number, h: number, opts: { sof?: number; exif?: boolean; padding?: boolean } = {}) => {
		const parts: Buffer[] = [Buffer.from([0xff, 0xd8])];
		if (opts.exif) {
			const payload = Buffer.from("Exif\0\0MM\0*\0\0\0\x08", "binary");
			const seg = Buffer.alloc(4 + payload.length);
			seg[0] = 0xff; seg[1] = 0xe1; seg.writeUInt16BE(payload.length + 2, 2); payload.copy(seg, 4);
			parts.push(seg);
		}
		if (opts.padding) parts.push(Buffer.from([0xff, 0xff]));
		const sof = Buffer.alloc(11);
		sof[0] = 0xff; sof[1] = opts.sof ?? 0xc0; sof.writeUInt16BE(9, 2);
		sof[4] = 8; sof.writeUInt16BE(h, 5); sof.writeUInt16BE(w, 7); sof[9] = 3; sof[10] = 1;
		parts.push(sof, Buffer.from([0xff, 0xd9]));
		return Buffer.concat(parts).toString("base64");
	};
	it("reads real PNG dimensions and refuses non-PNGs and oversize pages", () => {
		assert.deepEqual(pngSize(header(1600, 900)), { width: 1600, height: 900 });
		assert.equal(pngSize(jpeg(1600, 1200)), null);
		assert.equal(pngSize(Buffer.from("GIF89a....................").toString("base64")), null);
		assert.equal(parsePages({ pages: [{ data: header(1600, 900) }] }).length, 1);
		assert.throws(() => parsePages({ pages: [{ data: header(2400, 900) }] }), /larger than/);
		assert.throws(() => parsePages({ pages: [] }), /No pages/);
	});
	it("detects PNG and JPEG (baseline, EXIF-prefixed, progressive) and rejects corrupt inputs", () => {
		assert.deepEqual(detectImage(header(1200, 900)), { mimeType: "image/png", width: 1200, height: 900 });
		assert.deepEqual(detectImage(jpeg(1600, 1200, { exif: true, padding: true })), { mimeType: "image/jpeg", width: 1600, height: 1200 });
		assert.deepEqual(detectImage(jpeg(800, 600, { sof: 0xc2 })), { mimeType: "image/jpeg", width: 800, height: 600 });
		assert.equal(detectImage(""), null);
		assert.equal(detectImage("not valid base64!!!"), null);
		assert.equal(detectImage(jpeg(800, 600).slice(0, -1)), null, "non-canonical base64");
		assert.equal(detectImage(Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x20, 0x01, 0x02]).toString("base64")), null, "truncated segment");
		assert.equal(detectImage(Buffer.from([0xff, 0xd8, 0xff, 0xda, 0x00, 0x08, 0x01, 0x02]).toString("base64")), null, "SOS before SOF");
		assert.equal(detectImage(Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64")), null, "EOI before SOF");
		assert.equal(detectImage(jpeg(0, 600)), null, "zero width");
		assert.equal(detectImage(Buffer.from("GIF89a....................").toString("base64")), null);
	});
	it("accepts JPEG photos in parsePages, ignores spoofed mimeType, and rejects oversize or corrupt uploads", () => {
		const [photo] = parsePages({ pages: [{ data: jpeg(1600, 1200, { exif: true }), mimeType: "image/png" }] });
		assert.equal(photo!.mimeType, "image/jpeg");
		assert.equal(photo!.width, 1600);
		assert.equal(photo!.height, 1200);
		assert.throws(() => parsePages({ pages: [{ data: jpeg(2001, 1000) }] }), /larger than 2000/);
		assert.throws(() => parsePages({ pages: [{ data: "not-an-image" }] }), /valid PNG or JPEG/);
	});
});

describe("submission placement", () => {
	const img = { type: "image" as const, data: "AAAA", mimeType: "image/png" };
	const content = { text: "t", images: [] };
	const answer = { type: "answer" as const, answer: { values: ["y"], images: [] }, thinking: content, readingThinking: content };
	it("puts pages in thinking for choice questions and in the answer for written ones", () => {
		const choice = withPages(answer as never, { type: "answer", channels: ["answer", "thinking"], question: { mode: "single-select" } } as never, [img]) as typeof answer;
		assert.equal(choice.thinking.images.length, 1); assert.equal(choice.answer.images.length, 0);
		const written = withPages(answer as never, { type: "answer", channels: ["answer", "thinking"], question: { mode: "text" } } as never, [img]) as typeof answer;
		assert.equal(written.answer.images.length, 1); assert.equal(written.thinking.images.length, 0);
		assert.equal(written.thinking.text, "t", "typed thinking is untouched");
	});
	it("adds pages to a plain message", () => {
		const message = withPages({ type: "text", content } as never, { type: "text", channels: ["content"] } as never, [img, img]) as unknown as { content: typeof content };
		assert.equal(message.content.images.length, 2);
	});
});

describe("ink", () => {
	it("smoothing never lags: the live line reaches the tip and the stroke ends at the lift point", () => {
		for (const amount of [0, 0.35, 1]) {
			const input = new InkInput(amount);
			for (let i = 0; i <= 40; i++) input.add({ x: i * 3, y: (i % 2) * 1.25, p: 0.5 });
			const live = input.live();
			assert.deepEqual([live.at(-1)!.x, live.at(-1)!.y], [120, 0], "live line ends under the Pencil");
			assert.deepEqual([live[0]!.x, live[0]!.y], [0, 0], "starts where the Pencil touched down");
			const done = input.finish({ x: 125, y: 3, p: 0.5 });
			assert.deepEqual([done.at(-1)!.x, done.at(-1)!.y], [125, 3]);
		}
	});
	it("0% is light, higher settings smooth more, and nothing depends on timing", () => {
		assert.ok(trailSigma(0) <= 1 && trailSigma(0.1) < 1.3, `low settings stay light: ${trailSigma(0)}, ${trailSigma(0.1)}`);
		assert.ok(trailSigma(0.35) < trailSigma(0.7) && trailSigma(0.7) < trailSigma(1));
		// A pixel-rounded zigzag (worst case) along a straight line.
		const zig = Array.from({ length: 80 }, (_, i) => ({ x: i * 1.25, y: (i % 2) * 1.25, p: 0.5 }));
		const wobble = (amount: number) => { const out = smoothTrail(zig, trailSigma(amount)).slice(10, -10); return Math.max(...out.map((p) => p.y)) - Math.min(...out.map((p) => p.y)); };
		assert.ok(wobble(0) < 0.6 && wobble(0.35) < 0.15, `zigzag flattened: ${wobble(0)}, ${wobble(0.35)}`);
		// Cached smoothing equals smoothing the whole line at once.
		const input = new InkInput(0.5), raw = Array.from({ length: 200 }, (_, i) => ({ x: 100 + 40 * Math.cos(i / 15), y: 100 + 40 * Math.sin(i / 15) + (i % 3) * 0.4, p: 0.3 + (i % 5) * 0.1 }));
		for (const pt of raw) { input.add(pt); input.live(); }
		const whole = smoothTrail(input.points, trailSigma(0.5)), cached = input.finish(input.points.at(-1));
		assert.equal(cached.length, whole.length);
		cached.forEach((p, i) => assert.ok(Math.abs(p.x - whole[i]!.x) < 1e-9 && Math.abs(p.p - whole[i]!.p) < 1e-9, `point ${i}`));
	});
	it("draws round curves through the points", () => {
		const square = [{ x: 0, y: 0, p: 0.2 }, { x: 10, y: 0, p: 0.4 }, { x: 10, y: 10, p: 0.6 }, { x: 0, y: 10, p: 0.8 }];
		const dense = densify(square, 1);
		for (const corner of square) assert.ok(dense.some((d) => Math.hypot(d.x - corner.x, d.y - corner.y) < 1e-9), "passes through every point");
		assert.ok(dense.length > 25);
		assert.ok(dense.some((d) => d.x > 10.2), "bulges outward past the corner instead of a sharp turn");
		assert.ok(dense.every((d) => d.p >= 0.2 && d.p <= 0.8));
	});
	it("ballpoint is even; fountain follows pressure", () => {
		assert.equal(widthAt({ size: 2, pen: "ballpoint" }, 0.1), widthAt({ size: 2, pen: "ballpoint" }, 1));
		assert.ok(widthAt({ size: 2, pen: "fountain" }, 1) > widthAt({ size: 2, pen: "fountain" }, 0.1));
	});
	it("crops exports to the written band within the 2000px cap", () => {
		const stroke: InkStroke = { id: "s", color: "ink", size: 2, pen: "ballpoint", points: [{ x: 10, y: 300, p: 0.5 }, { x: 900, y: 500, p: 0.5 }] };
		const band = inkBand([stroke])!;
		assert.ok(band.top < 300 && band.bottom > 500 && band.bottom < PAGE_H);
		assert.ok(1000 * exportScale(PAGE_H) <= 2000 && PAGE_H * exportScale(PAGE_H) <= 2000);
		assert.equal(inkBand([]), null);
		assert.deepEqual(strokesHit([stroke], 455, 400, 5), ["s"]);
		assert.deepEqual(strokesHit([stroke], 455, 900, 5), []);
	});
});

describe("question markdown", () => {
	it("renders the GFM table a teacher wrote, math cells intact", () => {
		const text = "Put the four joint probabilities in a table:\n\n| | $Y = \\text{red}$ | $Y = \\text{blue}$ |\n|---|---|---|\n| $X = \\text{red}$ | $\\tfrac16$ | ? |\n| $X = \\text{blue}$ | ? | ? |\n\nSuppose you **no longer** have the list.";
		const html = markdownToHtml(text);
		assert.equal((html.match(/<table>/g) ?? []).length, 1);
		assert.equal((html.match(/<th>/g) ?? []).length, 3);
		assert.equal((html.match(/<tr>/g) ?? []).length, 3);
		assert.ok(html.includes("<th>$Y = \\text{red}$</th>"), "math is left for KaTeX");
		assert.ok(html.includes("<td>$\\tfrac16$</td>"));
		assert.ok(html.includes("<strong>no longer</strong>"));
		assert.ok(!html.includes("|---"), "the delimiter row is not shown");
	});
	it("keeps pipes inside math, aligns columns, and pads short rows", () => {
		const html = markdownToHtml("a | b\n:--|--:\n$|x|$ | 2\nonly one");
		assert.ok(html.includes('<td style="text-align:left">$|x|$</td>'));
		assert.ok(html.includes('<td style="text-align:right">2</td>'));
		assert.ok(html.includes('<td style="text-align:left">only one</td><td style="text-align:right"></td>'));
	});
	it("leaves pipes that are not a table alone", () => {
		assert.equal(markdownToHtml("P(A | B) is not a table\nnext line"), "<p>P(A | B) is not a table<br>next line</p>");
		assert.ok(!markdownToHtml("| a | b |\n|---|\n| 1 | 2 |").includes("<table>"), "delimiter must match the header");
	});
	it("escapes HTML and renders lists, italics and code", () => {
		assert.ok(markdownToHtml("<script>x</script>").includes("&lt;script&gt;"));
		assert.equal(markdownToHtml("- one\n- *two*\n\n1. `a`\n2. b"), "<ul><li>one</li><li><em>two</em></li></ul><ol><li><code>a</code></li><li>b</li></ol>");
		assert.equal(markdownToHtml("2 * 3 * 4 and $a*b*c$"), "<p>2 * 3 * 4 and $a*b*c$</p>");
	});
});

describe("scribble to erase", () => {
	const ink = (pts: { x: number; y: number }[], id = "scribble"): InkStroke => {
		const input = new InkInput(0.35);
		for (const p of pts) input.add({ x: Math.round(p.x * 2) / 2, y: Math.round(p.y * 2) / 2, p: 0.5 });
		return { id, color: "ink", size: 2.2, pen: "fountain", points: input.finish() };
	};
	/** A stroke as the detector sees it in the app: the Pencil's raw path. */
	const scrub = (pts: { x: number; y: number }[]): InkStroke => {
		const input = new InkInput(0.35);
		for (const p of pts) input.add({ x: Math.round(p.x * 2) / 2, y: Math.round(p.y * 2) / 2, p: 0.5 });
		return { id: "scribble", color: "ink", size: 2.2, pen: "fountain", points: [...input.points] };
	};
	/** Back-and-forth passes across [x0,x1] × [y0,y1], sampled like a 120 Hz Pencil. */
	const zigzag = (x0: number, x1: number, y0: number, y1: number, passes: number, vertical = true) => {
		const pts: { x: number; y: number }[] = [];
		const n = passes * 30;
		for (let i = 0; i <= n; i++) {
			const t = i / n, wave = Math.abs(((t * passes) % 2) - 1); // 1→0→1 triangle
			const along = vertical ? y0 + (y1 - y0) * wave : x0 + (x1 - x0) * wave;
			const across = vertical ? x0 + (x1 - x0) * t : y0 + (y1 - y0) * t;
			pts.push(vertical ? { x: across + Math.sin(i * 1.7) * 0.4, y: along } : { x: along, y: across + Math.sin(i * 1.7) * 0.4 });
		}
		return pts;
	};
	const line = (id: string, x0: number, y0: number, x1: number, y1: number) =>
		ink(Array.from({ length: 30 }, (_, i) => ({ x: x0 + ((x1 - x0) * i) / 29, y: y0 + ((y1 - y0) * i) / 29 })), id);
	const arc = (id: string, cx: number, cy: number, r: number) =>
		ink(Array.from({ length: 30 }, (_, i) => ({ x: cx + r * Math.cos(0.6 + (i / 29) * 5), y: cy + r * Math.sin(0.6 + (i / 29) * 5) })), id);
	const word = [arc("c", 120, 120, 10), line("l", 150, 105, 152, 135), arc("o", 180, 122, 9)];

	it("erases the word it scrubs out, in either direction", () => {
		assert.deepEqual(scribbleTargets(scrub(zigzag(100, 200, 100, 140, 9)), word).sort(), ["c", "l", "o"]);
		assert.deepEqual(scribbleTargets(scrub(zigzag(100, 200, 100, 140, 7, false)), word).sort(), ["c", "l", "o"]);
	});
	it("spares a long line it only crosses, and ink outside it", () => {
		const long = line("long", 0, 120, 600, 121), far = arc("far", 400, 400, 10);
		assert.deepEqual(scribbleTargets(scrub(zigzag(100, 200, 100, 140, 9)), [...word, long, far]).sort(), ["c", "l", "o"]);
	});
	it("takes a dot inside along with a scrubbed word, but never a dot alone", () => {
		const dot: InkStroke = { id: "dot", color: "ink", size: 2.2, pen: "fountain", points: [{ x: 160, y: 121, p: 0.5 }] };
		const scribble = scrub(zigzag(100, 200, 100, 140, 5));
		assert.deepEqual(scribbleTargets(scribble, [...word, dot]).sort(), ["c", "dot", "l", "o"]);
		assert.deepEqual(scribbleTargets(scribble, [dot]), [], "a dot it crossed once is not scrubbed");
		// Writing whose loop merely holds a mark (never runs over it twice) erases nothing.
		const lone: InkStroke = { id: "lone", color: "ink", size: 1, pen: "ballpoint", points: [{ x: 600, y: 600, p: 0.5 }] };
		const loopAround = scrub(Array.from({ length: 240 }, (_, i) => { const t = (i / 240) * Math.PI * 2 * 3; return { x: 600 + 25 * Math.cos(t) * (1 + i / 400), y: 600 + 25 * Math.sin(t) }; }));
		assert.deepEqual(scribbleTargets(loopAround, [lone]), []);
	});
	it("is just ink when nothing is under it", () => {
		assert.deepEqual(scribbleTargets(scrub(zigzag(500, 600, 500, 540, 9)), word), []);
	});
	it("never treats ordinary writing as a scribble", () => {
		const poly = (pts: [number, number][]) => {
			const out: { x: number; y: number }[] = [];
			for (let k = 1; k < pts.length; k++) for (let i = 0; i < 20; i++) {
				const [ax, ay] = pts[k - 1]!, [bx, by] = pts[k]!;
				out.push({ x: ax + ((bx - ax) * i) / 20, y: ay + ((by - ay) * i) / 20 });
			}
			return out;
		};
		const W = poly([[100, 100], [112, 140], [125, 110], [138, 140], [150, 100]]);
		const M = poly([[100, 140], [104, 100], [125, 130], [146, 100], [150, 140]]);
		const wave = Array.from({ length: 200 }, (_, i) => ({ x: 100 + i * 0.6, y: 120 + 8 * Math.sin(i / 10) }));
		const loops = Array.from({ length: 300 }, (_, i) => { const t = i / 25; return { x: 100 + 4 * t - 7 * Math.sin(t), y: 135 - 18 * (1 - Math.cos(t)) }; });
		for (const [name, pts] of [["W", W], ["M", M], ["wave", wave], ["loops", loops]] as const) {
			assert.equal(scribbleTurns(scrub(pts).points), null, `${name} is writing, not a scribble`);
			assert.deepEqual(scribbleTargets(scrub(pts), word), [], `${name} erases nothing`);
		}
		assert.ok(scribbleTurns(scrub(zigzag(100, 200, 100, 140, 9)).points), "while a real scribble is one");
	});
});

describe("lasso selection", () => {
	const s = (id: string, pts: [number, number][], size = 2, pen: InkStroke["pen"] = "ballpoint"): InkStroke =>
		({ id, color: "ink", size, pen, points: pts.map(([x, y]) => ({ x, y, p: 0.5 })) });
	const square: { x: number; y: number }[] = [{ x: 100, y: 100 }, { x: 300, y: 100 }, { x: 300, y: 300 }, { x: 100, y: 300 }];
	it("selects ink mostly inside the loop", () => {
		const inside = s("in", [[150, 150], [250, 250]]);
		const mostly = s("mostly", [[150, 200], [330, 200]]); // ~80% inside
		const barely = s("barely", [[280, 200], [500, 200]]); // ~10% inside
		const dot = s("dot", [[200, 120]]);
		const outside = s("out", [[400, 400], [450, 450]]);
		assert.deepEqual(lassoSelect(square, [inside, mostly, barely, dot, outside]), ["in", "mostly", "dot"]);
		assert.deepEqual(lassoSelect([{ x: 200, y: 200 }, { x: 201, y: 201 }, { x: 200, y: 201 }], [inside]), [], "a tap is not a loop");
	});
	it("follows the loop's shape, not its bounding box", () => {
		const triangle = [{ x: 100, y: 100 }, { x: 300, y: 100 }, { x: 100, y: 300 }];
		assert.deepEqual(lassoSelect(triangle, [s("corner", [[280, 280], [290, 290]]), s("tip", [[120, 120], [130, 130]])]), ["tip"]);
	});
	it("keeps the drawn loop, closed, as the outline, with handles on it", () => {
		const raw = Array.from({ length: 60 }, (_, i) => { const t = (i / 59) * Math.PI * 1.9; return { x: 200 + 80 * Math.cos(t) + (i % 3), y: 200 + 50 * Math.sin(t) }; });
		const outline = closeLoop(raw);
		assert.ok(outline.length > 20);
		assert.deepEqual(outline[0], raw[0], "starts where the Pencil started (the path closes back here)");
		const handles = outlineHandles(outline)!;
		for (const c of ["nw", "ne", "sw", "se"] as const) assert.ok(outline.some((p) => p.x === handles[c].x && p.y === handles[c].y), `${c} sits on the loop`);
		assert.ok(handles.nw.x < handles.ne.x && handles.nw.y < handles.sw.y && handles.se.x > handles.sw.x);
		assert.deepEqual(closeLoop([{ x: 1, y: 1 }]), []);
	});
	it("resizes about the opposite handle: it stays put, the handle follows the pointer, thickness scales", () => {
		const ink = s("a", [[100, 100], [200, 150]], 2);
		const box = strokesBox([ink])!;
		const anchor = { x: 80, y: 80 }, handle = { x: 230, y: 175 };
		const t = resizeTransform(anchor, handle, { x: anchor.x + (handle.x - anchor.x) * 2, y: anchor.y + (handle.y - anchor.y) * 2 }, box);
		assert.ok(Math.abs(t.scale - 2) < 1e-9);
		const [a2, h2] = transformPoints([anchor, handle], t);
		assert.deepEqual(a2, anchor, "the opposite handle stays put");
		assert.ok(Math.abs(h2!.x - 380) < 1e-9 && Math.abs(h2!.y - 270) < 1e-9, "the dragged handle lands under the pointer");
		const big = transformStroke(ink, t, "b");
		assert.equal(big.id, "b"); assert.equal(big.size, 4);
		const after = strokesBox([big])!, mapped = mapBox(box, t);
		for (const k of ["x", "y", "w", "h"] as const) assert.ok(Math.abs(after[k] - mapped[k]) < 1e-9, `ink box ${k} matches the lifted bitmap's`);
		// Outline and ink move together: the same transform maps both.
		const pt = transformPoints([{ x: 100, y: 100 }], t)[0]!;
		assert.deepEqual([pt.x, pt.y], [big.points[0]!.x, big.points[0]!.y]);
	});
	it("never collapses or flips the selection", () => {
		const box = { x: 100, y: 100, w: 100, h: 50 };
		const crushed = resizeTransform({ x: 90, y: 90 }, { x: 210, y: 160 }, { x: 0, y: 0 }, box);
		assert.ok(crushed.scale > 0 && mapBox(box, crushed).w >= 10 - 1e-9);
	});
	it("moves freely but keeps the selection's centre on the page", () => {
		const frame = { x: 100, y: 100, w: 100, h: 100 };
		assert.deepEqual(moveTransform(frame, 40, -30), { ox: 0, oy: 0, scale: 1, dx: 40, dy: -30 });
		const off = moveTransform(frame, -5000, 99999);
		assert.equal(frame.x + frame.w / 2 + off.dx, 0);
		assert.equal(frame.y + frame.h / 2 + off.dy, PAGE_H);
		const moved = transformStroke(s("m", [[150, 150]], 2), moveTransform(frame, 10, 20), "m2");
		assert.deepEqual([moved.points[0]!.x, moved.points[0]!.y, moved.size], [160, 170, 2]);
	});
});
