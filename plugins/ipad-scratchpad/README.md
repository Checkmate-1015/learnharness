# iPad Scratchpad (LearnHarness community plugin)

Write your working on an iPad with Apple Pencil and attach the pages to your
LearnHarness answers. The teacher receives each page as an image (dark ink on
white, cropped, max 2000 px) in your **thinking** for multiple-choice questions,
as the **answer** for written-answer questions, and with practice thinking or
plain messages otherwise.

## Use

1. LearnHarness → **Settings → Community plugins → Refresh → enable iPad Scratchpad**.
2. Put the iPad on the same Wi-Fi as the Mac. In the plugin panel, click
   **Pair over this Wi-Fi**. If the iPad can't open the link (school/public
   Wi-Fi often blocks devices reaching each other), install **Tailscale** on
   the Mac and the iPad with the same account instead.
3. In a session, click **iPad** in the top bar (or ⋯ → iPad when the window is
   narrow), scan the QR code with the iPad's Camera, open the link, then
   Safari → Share → **Add to Home Screen**.
4. Write. **Attach** puts the pages on your next answer (finish and submit on
   the Mac). **Attach & Submit** also presses the Mac's Submit, if the answer is
   ready there; otherwise the iPad says what's missing and keeps the pages
   attached. Pages clear on the iPad once the teacher has them.

Pen panel (tap the active pen): Ballpoint/Fountain, three size presets plus a
fine slider, stabilization 0–100 % (lag-free, shape-only smoothing), four
colours, live preview, Scribble to erase (scrub back and forth over ink to
erase it, as in GoodNotes; Undo brings it back), and Appearance
(Auto/Dark/Light).

Two-finger tap anywhere on the page switches between pen and eraser (the
Apple Pencil's own double-tap and squeeze never reach a web page). Turn it off under
**Two-finger tap to erase** in the settings panel. After an eraser stroke
that erases something, the pad switches back to the pen (turn off under
**Back to pen after erasing**).

Lasso (the loop button next to the eraser), as in GoodNotes: draw any
free-form loop around ink; it closes back to where you started, and the
loop itself stays as the selection's outline. Drag inside the loop (Pencil
or finger) to move it; pull one of the handles on the loop to resize it (the
ink's thickness scales too). The menu above it deletes, duplicates or
recolours. Tap empty paper with a finger, or pick another tool, to let go.
Every change is one Undo step.

The question card at the top of the iPad shows the teacher's question with
its maths, tables and lists.

Exam papers (0.7.0): multiple-choice questions come printed about five to a
page, one tab per page (e.g. "Q1–5"). Write on the page and circle your
answers as in a real exam; writing beside a question counts toward that
question's time, and **+ Add page** gives more room (counted toward the
question you last wrote beside). Clear keeps the printed questions.

Attached pages show as thumbnails inside the answer box on the Mac (click to
view, × to remove).

## Share

`npm run build`, then zip `ipad-scratchpad/dist/` (never `data/`, which holds
the pairing code) with install steps: see `release/`.

## Security

The iPad link is a separate small server on port 47950 inside LearnHarness's
server process. It accepts connections only from Tailscale peers on the Mac's
Tailscale address, from this Mac itself, and (only if enabled) from the private
local network. Every request needs the pairing cookie (HttpOnly, SameSite=Strict);
**Re-pair** issues a new code and disconnects old iPads. It can only read the
current question's learner-facing text (never answer keys or model solutions),
attach pages, and press the Mac's visible Submit. The main LearnHarness API stays
loopback-only.

## Develop

```sh
npm ci
npm run sdk          # plugin types from this repo (../../scripts)
npm run typecheck && npm test
npm run install:local   # build + install into ~/Library/Application Support/LearnHarness/data/plugins
```

Restart LearnHarness after updating already-loaded code. The iPad page itself
reloads fresh files on refresh.
