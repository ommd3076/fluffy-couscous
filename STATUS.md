# Status: paused on 2026-12-26, unfinished

Finger window with characters, plus a two-person video call. The full design is in PLAN.md.

## Seen working
- Four-corner finger window; fox and bunny follow the head and show only inside it (checked on photos with real faces).
- Hand and face detection in background workers: about 59 pictures per second on an Intel Iris Xe laptop.
- Two-browser call through a local worker: join, video both ways, reload, leave.

## Not finished or not proven
- Recognition ("Remember me"): the first start took 29 s with the graphics chip. It was moved to a worker (`src/ar/recognise.worker.ts`), and that worker never answered within 25 s on a busy machine. Start here: `tests/ar/browser/backend.html`.
- `src/ui/panels.tsx` and the last `CallApp.tsx` changes compile but were never opened in a browser.
- Added characters (.glb, .png, .webp) were never drawn in a browser.
- A third person joining a full room was not confirmed in the browser.
- No test with a real camera, two real people or a mobile network. Nothing is deployed.

## Run
`npm ci`, `npm run build`, `npx wrangler dev --port 8787 --ip 127.0.0.1`, then open `/`. The old app is at `/?classic=1`.
