// Wire protocol between the browser and the room Durable Object.
// Shared by the page and the worker. Pure TypeScript, no DOM or Workers APIs.

export const MAX_MESSAGE_BYTES = 64 * 1024;
export const MAX_SDP_CHARS = 32 * 1024;
export const MAX_CANDIDATE_CHARS = 2 * 1024;
export const ROOM_FULL_CLOSE_CODE = 4003;
export const REPLACED_CLOSE_CODE = 4010;
export const RATE_LIMIT_CLOSE_CODE = 4008;

export type Role = 'a' | 'b';

export interface SdpPayload {
  type: 'offer' | 'answer' | 'pranswer' | 'rollback';
  sdp?: string;
}

export interface CandidatePayload {
  candidate: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
}

export interface SignalData {
  description?: SdpPayload;
  candidate?: CandidatePayload;
}

export type ClientMessage = { type: 'signal'; data: SignalData };

export type ServerMessage =
  | { type: 'welcome'; you: string; role: Role; peer: string | null }
  | { type: 'peer_joined'; peer: string }
  | { type: 'peer_left'; peer: string }
  | { type: 'signal'; from: string; data: SignalData }
  | { type: 'room_full' }
  | { type: 'error'; code: ErrorCode };

export type ErrorCode = 'unknown_type' | 'bad_message' | 'too_large' | 'rate_limited';

export type ParseResult<T> = { ok: true; value: T } | { ok: false; code: ErrorCode };

const ROOM_CODE = /^[A-Za-z0-9_-]{22}$/;

/** 128 random bits in base64url without padding is exactly 22 characters. */
export function isRoomCode(value: unknown): value is string {
  return typeof value === 'string' && ROOM_CODE.test(value);
}

export function byteLength(raw: string | ArrayBuffer): number {
  if (typeof raw === 'string') return new TextEncoder().encode(raw).length;
  return raw.byteLength;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function parseDescription(v: unknown): SdpPayload | null {
  if (!isObject(v)) return null;
  const t = v.type;
  if (t !== 'offer' && t !== 'answer' && t !== 'pranswer' && t !== 'rollback') return null;
  if (v.sdp !== undefined && (typeof v.sdp !== 'string' || v.sdp.length > MAX_SDP_CHARS)) return null;
  return v.sdp === undefined ? { type: t } : { type: t, sdp: v.sdp as string };
}

function parseCandidate(v: unknown): CandidatePayload | null {
  if (!isObject(v)) return null;
  if (typeof v.candidate !== 'string' || v.candidate.length > MAX_CANDIDATE_CHARS) return null;
  const out: CandidatePayload = { candidate: v.candidate };
  if (v.sdpMid !== undefined && v.sdpMid !== null) {
    if (typeof v.sdpMid !== 'string' || v.sdpMid.length > 64) return null;
    out.sdpMid = v.sdpMid;
  } else if (v.sdpMid === null) out.sdpMid = null;
  if (v.sdpMLineIndex !== undefined && v.sdpMLineIndex !== null) {
    if (typeof v.sdpMLineIndex !== 'number' || !Number.isInteger(v.sdpMLineIndex)) return null;
    out.sdpMLineIndex = v.sdpMLineIndex;
  } else if (v.sdpMLineIndex === null) out.sdpMLineIndex = null;
  if (typeof v.usernameFragment === 'string' && v.usernameFragment.length <= 256) {
    out.usernameFragment = v.usernameFragment;
  }
  return out;
}

function parseSignalData(v: unknown): SignalData | null {
  if (!isObject(v)) return null;
  const out: SignalData = {};
  if (v.description !== undefined) {
    const d = parseDescription(v.description);
    if (!d) return null;
    out.description = d;
  }
  if (v.candidate !== undefined) {
    const c = parseCandidate(v.candidate);
    if (!c) return null;
    out.candidate = c;
  }
  if (!out.description && !out.candidate) return null;
  return out;
}

/**
 * Parses one client message. Known types only. Anything else is refused
 * with a code, and the contents are never echoed back.
 */
export function parseClientMessage(raw: string | ArrayBuffer): ParseResult<ClientMessage> {
  if (typeof raw !== 'string') return { ok: false, code: 'bad_message' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, code: 'bad_message' };
  }
  if (!isObject(parsed) || typeof parsed.type !== 'string') return { ok: false, code: 'bad_message' };
  if (parsed.type !== 'signal') return { ok: false, code: 'unknown_type' };
  const data = parseSignalData(parsed.data);
  if (!data) return { ok: false, code: 'bad_message' };
  return { ok: true, value: { type: 'signal', data } };
}

/** Parses a server message on the page. Returns null for anything unexpected. */
export function parseServerMessage(raw: string): ServerMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObject(parsed) || typeof parsed.type !== 'string') return null;
  switch (parsed.type) {
    case 'welcome':
      if (typeof parsed.you !== 'string') return null;
      if (parsed.role !== 'a' && parsed.role !== 'b') return null;
      if (parsed.peer !== null && typeof parsed.peer !== 'string') return null;
      return { type: 'welcome', you: parsed.you, role: parsed.role, peer: parsed.peer as string | null };
    case 'peer_joined':
    case 'peer_left':
      if (typeof parsed.peer !== 'string') return null;
      return { type: parsed.type, peer: parsed.peer };
    case 'signal': {
      if (typeof parsed.from !== 'string') return null;
      const data = parseSignalData(parsed.data);
      if (!data) return null;
      return { type: 'signal', from: parsed.from, data };
    }
    case 'room_full':
      return { type: 'room_full' };
    case 'error':
      if (typeof parsed.code !== 'string') return null;
      return { type: 'error', code: parsed.code as ErrorCode };
    default:
      return null;
  }
}
