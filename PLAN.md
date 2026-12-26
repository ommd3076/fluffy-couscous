# Plan: character window and call

## What the user asked for
1. Two hands make a stretchy window (reference recording: thumb tip and index tip of both hands are the four corners). Only what is inside the window changes. There the person appears as a character.
2. The app recognises who is there: the user becomes the fox, their girlfriend becomes the bunny.
3. Any character can be added later without a code change.
4. It is hosted. The other person opens a link, joins a call, and both appear side by side, each with their character.

## What exists (keep)
MediaPipe hands and faces (`src/hooks/useMediaPipe.ts`), face tracking (`useSpatialFaceTracker.ts`), Three.js heads with jaw, blink and brow (`src/three/characterModels.ts`), demo mode, 72 tests.
Missing: clipping to the window, the four-corner window, recognition, more than two characters, one composed picture that can be sent, the call.

## Decisions
- **One composed canvas.** Video, character and window outline are drawn into one canvas. The page shows it and the call sends its `captureStream(30)`. The raw camera is never sent.
- **Window = quadrilateral** `[handA.index, handB.index, handB.thumb, handA.thumb]` (landmarks 8 and 4), ordered so that it never crosses itself. It may be a thin strip. No minimum size, no fixed proportions.
- **Two modes.** `window` (default): the character shows only inside the quadrilateral. `stay`: after the face centre has been inside once, the whole head stays a character until reset.
- **Recognition is on the device and opt-in.** A person presses "Remember me", the app takes 5 samples and stores only the number vectors in IndexedDB with a name and a character. Nothing is uploaded. "Forget" deletes them. An unknown face gets no character until someone picks one. In a call each person is recognised on their own device.
- **Characters are data.** `{ id, name, kind: 'glb' | 'image' | 'builtin', scale, offsetY, accent }`. Built in: an original fox and an original bunny. Users add a `.glb` or a transparent `.png/.webp`; it is stored in IndexedDB on that device. Files a user adds are not put in the repository.
- **Call = WebRTC, two people.** The link holds a random room code of at least 128 bits. A Cloudflare Worker with one Durable Object per room only passes the connection messages; picture and sound go directly between the two browsers. STUN is built in. TURN is optional through secrets; without it some mobile networks cannot connect, and the page must say so.
- **Look:** near-black page, rounded dark-grey cards, small clean type, thin lines, one blue-violet accent (reference: collectui 9edec4ed). No neon scanner grid, no emoji, no confetti.

## Ownership (two agents, no shared files)
### Agent A: picture (`src/ar/`, `tests/ar/`)
- `quad.ts`: `quadFromHands(hands, aspect): Quad | null`, `pointInQuad`, ordering without crossings, smoothing, 300 ms hold when a hand is lost for a moment.
- `characters.ts`: registry, IndexedDB store, `listCharacters()`, `addCharacter(file, name)`, `removeCharacter(id)`, validation (type by content, 25 MB limit).
- `recognise.ts`: `enrol(name, characterId, samples)`, `match(vector)`, `forget(id)`, distance threshold with an "unknown" result and a margin between the best two; embedding through `@vladmandic/face-api` with model files served from `public/models/face-api/` (never a CDN at run time).
- `compositor.ts`: `class Compositor { constructor(canvas: HTMLCanvasElement); start(source: HTMLVideoElement | HTMLCanvasElement): Promise<void>; stop(): void; setMode(m: 'window' | 'stay'): void; setCharacterFor(faceId: string, characterId: string | null): void; onPeople(cb: (people: Person[]) => void): () => void; captureStream(fps: number): MediaStream }` with `Person = { faceId: string; name: string | null; characterId: string | null; box: { x: number; y: number; width: number; height: number } }`.
- Reuse the existing hooks' pure functions and the head models. Mirrored for the person themselves, not mirrored in what is sent.

### Agent B: call and page (`src/call/`, `src/ui/`, `worker/`, `wrangler.jsonc`, `tests/call/`)
- `worker/`: serves the built page and `GET /api/room/:code` as a WebSocket into a Durable Object. At most two people, a third gets `room_full`. Messages only of the known types, 64 KB limit, rate limit, Origin check, no logging of contents, the room disappears when both have left.
- `src/call/peer.ts`: `class Call { constructor(opts: { room: string; stream: MediaStream; iceServers?: RTCIceServer[] }); connect(): Promise<void>; hangUp(): void; setMuted(m: boolean): void; replaceVideo(track: MediaStreamTrack): Promise<void>; on(event: 'state' | 'remote' | 'error', cb): () => void }` with perfect negotiation and reconnect after a lost connection.
- `src/ui/`: start page (Start, Join), call page with two equal tiles side by side (stacked on a phone), mute, camera, leave, copy link, character picker, Remember me / Forget, add a character, plain error texts.
- Uses Agent A only through the `Compositor` interface above. Until it is there: a stub in `tests/call/`, never in `src/`.

## Proof
- Unit tests for geometry, ordering, matching (known, unknown, two similar people), character validation, signalling state.
- Worker tests: third person refused, wrong origin refused, oversize refused, reconnect.
- Browser test with two real Chromium pages and fake cameras: both join, each receives moving video from the other, one leaves and comes back.
- Composed picture test: pixels outside the quadrilateral equal the camera picture, pixels inside show the character.
- The 72 existing tests stay green, or are replaced when their component is removed on purpose.
- Not provable here: recognition quality on the two real people, real phones, real mobile networks. The user tries these.

## Not without the user's yes
Pushing to GitHub, deploying to Cloudflare, creating TURN keys.
