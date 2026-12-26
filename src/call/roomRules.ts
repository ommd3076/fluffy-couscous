// Pure room rules used by the Durable Object. No Workers APIs here, so the
// rules can be tested in Node. The Durable Object only executes the actions.

import {
  MAX_MESSAGE_BYTES,
  REPLACED_CLOSE_CODE,
  ROOM_FULL_CLOSE_CODE,
  ServerMessage,
  Role,
  byteLength,
  parseClientMessage,
} from './protocol';

export const RATE_BUCKET_CAPACITY = 20;
export const RATE_REFILL_PER_SECOND = 10;
export const STALE_AFTER_MS = 60_000;

export interface Bucket {
  tokens: number;
  updated: number;
}

export interface PeerInfo<H> {
  handle: H;
  sid: string;
  clientId: string;
  role: Role;
  left: boolean;
  bucket: Bucket;
  seen: number;
}

export type Action<H> =
  | { kind: 'send'; to: H; msg: ServerMessage }
  | { kind: 'close'; to: H; code: number; reason: string };

export type JoinPlan<H> =
  | { accepted: false; actions: Action<H>[] }
  | {
      accepted: true;
      role: Role;
      /** Peer that holds the same client id and is replaced by this socket. */
      replaces: PeerInfo<H> | null;
      actions: Action<H>[];
    };

export function isAllowedOrigin(origin: string | null, requestUrl: string): boolean {
  if (!origin) return false;
  try {
    return origin === new URL(requestUrl).origin;
  } catch {
    return false;
  }
}

export function freshBucket(now: number): Bucket {
  return { tokens: RATE_BUCKET_CAPACITY, updated: now };
}

function live<H>(peers: PeerInfo<H>[]): PeerInfo<H>[] {
  return peers.filter((p) => !p.left);
}

export function planJoin<H>(
  peers: PeerInfo<H>[],
  clientId: string,
  sid: string,
  newHandle: H,
): JoinPlan<H> {
  const current = live(peers);
  const same = current.find((p) => p.clientId === clientId) ?? null;

  if (!same && current.length >= 2) {
    return {
      accepted: false,
      actions: [
        { kind: 'send', to: newHandle, msg: { type: 'room_full' } },
        { kind: 'close', to: newHandle, code: ROOM_FULL_CLOSE_CODE, reason: 'room_full' },
      ],
    };
  }

  const others = current.filter((p) => p !== same);
  const role: Role = same ? same.role : current.some((p) => p.role === 'a') ? 'b' : 'a';
  const actions: Action<H>[] = [];

  if (same) {
    actions.push({ kind: 'send', to: same.handle, msg: { type: 'peer_left', peer: same.sid } });
    actions.push({ kind: 'close', to: same.handle, code: REPLACED_CLOSE_CODE, reason: 'replaced' });
    for (const o of others) actions.push({ kind: 'send', to: o.handle, msg: { type: 'peer_left', peer: same.sid } });
  }
  const peer = others[0] ?? null;
  actions.push({
    kind: 'send',
    to: newHandle,
    msg: { type: 'welcome', you: sid, role, peer: peer ? peer.sid : null },
  });
  for (const o of others) actions.push({ kind: 'send', to: o.handle, msg: { type: 'peer_joined', peer: sid } });

  return { accepted: true, role, replaces: same, actions };
}

export interface MessagePlan<H> {
  actions: Action<H>[];
  bucket: Bucket;
}

/** Handles one text message from a joined peer. */
export function planMessage<H>(
  peers: PeerInfo<H>[],
  self: PeerInfo<H>,
  raw: string | ArrayBuffer,
  now: number,
): MessagePlan<H> {
  const bucket = refill(self.bucket, now);
  if (byteLength(raw) > MAX_MESSAGE_BYTES) {
    return {
      bucket,
      actions: [
        { kind: 'send', to: self.handle, msg: { type: 'error', code: 'too_large' } },
        { kind: 'close', to: self.handle, code: 4009, reason: 'too_large' },
      ],
    };
  }
  if (bucket.tokens < 1) {
    return {
      bucket,
      actions: [{ kind: 'send', to: self.handle, msg: { type: 'error', code: 'rate_limited' } }],
    };
  }
  bucket.tokens -= 1;

  const parsed = parseClientMessage(raw);
  if (!parsed.ok) {
    return {
      bucket,
      actions: [{ kind: 'send', to: self.handle, msg: { type: 'error', code: parsed.code } }],
    };
  }
  const actions: Action<H>[] = [];
  for (const other of live(peers)) {
    if (other === self || other.sid === self.sid) continue;
    actions.push({ kind: 'send', to: other.handle, msg: { type: 'signal', from: self.sid, data: parsed.value.data } });
  }
  return { bucket, actions };
}

function refill(b: Bucket, now: number): Bucket {
  const elapsed = Math.max(0, now - b.updated) / 1000;
  return {
    tokens: Math.min(RATE_BUCKET_CAPACITY, b.tokens + elapsed * RATE_REFILL_PER_SECOND),
    updated: now,
  };
}

/** Called when a joined peer's socket closes or errors. Tells the others. */
export function planLeave<H>(peers: PeerInfo<H>[], self: PeerInfo<H>): Action<H>[] {
  return live(peers)
    .filter((p) => p !== self && p.sid !== self.sid)
    .map((p) => ({ kind: 'send', to: p.handle, msg: { type: 'peer_left', peer: self.sid } }) as Action<H>);
}

/** Peers that have not been heard from for too long (dead sockets). */
export function planStale<H>(peers: PeerInfo<H>[], now: number): PeerInfo<H>[] {
  return live(peers).filter((p) => now - p.seen > STALE_AFTER_MS);
}
