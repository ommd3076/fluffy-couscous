import { describe, it, expect } from 'vitest';
import {
  Action,
  PeerInfo,
  freshBucket,
  isAllowedOrigin,
  planJoin,
  planLeave,
  planMessage,
  planStale,
} from '../../src/call/roomRules';
import { MAX_MESSAGE_BYTES, isRoomCode, parseClientMessage } from '../../src/call/protocol';

const CODE = 'AAAAAAAAAAAAAAAAAAAAAA'; // 22 chars = 128 bits base64url
const NOW = 1_000_000;

function peer(handle: string, sid: string, clientId: string, role: 'a' | 'b'): PeerInfo<string> {
  return { handle, sid, clientId, role, left: false, bucket: freshBucket(NOW), seen: NOW };
}

function sendsTo(actions: Action<string>[], to: string) {
  return actions.filter((a) => a.kind === 'send' && a.to === to).map((a) => (a as { msg: unknown }).msg);
}

const SIGNAL = JSON.stringify({ type: 'signal', data: { description: { type: 'offer', sdp: 'v=0' } } });

describe('room codes', () => {
  it('accepts exactly 22 base64url characters', () => {
    expect(isRoomCode(CODE)).toBe(true);
    expect(isRoomCode('abc_-' + 'A'.repeat(17))).toBe(true);
  });
  it('refuses short, long, padded or foreign characters', () => {
    expect(isRoomCode('A'.repeat(21))).toBe(false);
    expect(isRoomCode('A'.repeat(23))).toBe(false);
    expect(isRoomCode('A'.repeat(21) + '=')).toBe(false);
    expect(isRoomCode('A'.repeat(21) + '+')).toBe(false);
    expect(isRoomCode('../' + 'A'.repeat(19))).toBe(false);
  });
});

describe('origin check', () => {
  it('accepts the same origin as the request host', () => {
    expect(isAllowedOrigin('https://call.example.dev', 'https://call.example.dev/api/room/x')).toBe(true);
  });
  it('refuses another origin, a missing origin and a different port', () => {
    expect(isAllowedOrigin('https://evil.example', 'https://call.example.dev/api/room/x')).toBe(false);
    expect(isAllowedOrigin(null, 'https://call.example.dev/api/room/x')).toBe(false);
    expect(isAllowedOrigin('http://localhost:8787', 'http://localhost:8788/api/room/x')).toBe(false);
  });
});

describe('join', () => {
  it('first person gets role a and no peer', () => {
    const plan = planJoin<string>([], 'c1', 's1', 'h1');
    expect(plan.accepted).toBe(true);
    if (!plan.accepted) return;
    expect(plan.role).toBe('a');
    expect(sendsTo(plan.actions, 'h1')).toEqual([{ type: 'welcome', you: 's1', role: 'a', peer: null }]);
  });

  it('second person gets role b, sees the first, and the first is told', () => {
    const first = peer('h1', 's1', 'c1', 'a');
    const plan = planJoin([first], 'c2', 's2', 'h2');
    expect(plan.accepted).toBe(true);
    if (!plan.accepted) return;
    expect(plan.role).toBe('b');
    expect(sendsTo(plan.actions, 'h2')).toEqual([{ type: 'welcome', you: 's2', role: 'b', peer: 's1' }]);
    expect(sendsTo(plan.actions, 'h1')).toEqual([{ type: 'peer_joined', peer: 's2' }]);
  });

  it('a third person is refused with room_full and closed', () => {
    const peers = [peer('h1', 's1', 'c1', 'a'), peer('h2', 's2', 'c2', 'b')];
    const plan = planJoin(peers, 'c3', 's3', 'h3');
    expect(plan.accepted).toBe(false);
    expect(plan.actions).toEqual([
      { kind: 'send', to: 'h3', msg: { type: 'room_full' } },
      { kind: 'close', to: 'h3', code: 4003, reason: 'room_full' },
    ]);
  });

  it('the same client returning (reload) takes its slot back instead of being refused', () => {
    const peers = [peer('h1', 's1', 'c1', 'a'), peer('h2', 's2', 'c2', 'b')];
    const plan = planJoin(peers, 'c1', 's1b', 'h1b');
    expect(plan.accepted).toBe(true);
    if (!plan.accepted) return;
    expect(plan.role).toBe('a');
    expect(plan.replaces?.handle).toBe('h1');
    expect(plan.actions).toContainEqual({ kind: 'close', to: 'h1', code: 4010, reason: 'replaced' });
    expect(sendsTo(plan.actions, 'h2')).toEqual([
      { type: 'peer_left', peer: 's1' },
      { type: 'peer_joined', peer: 's1b' },
    ]);
    expect(sendsTo(plan.actions, 'h1b')).toEqual([{ type: 'welcome', you: 's1b', role: 'a', peer: 's2' }]);
  });

  it('a person who left comes back to an empty seat and the other is told', () => {
    const plan = planJoin([peer('h2', 's2', 'c2', 'b')], 'c9', 's9', 'h9');
    expect(plan.accepted).toBe(true);
    if (!plan.accepted) return;
    expect(plan.role).toBe('a');
    expect(sendsTo(plan.actions, 'h2')).toEqual([{ type: 'peer_joined', peer: 's9' }]);
  });

  it('peers marked as left do not count against the limit', () => {
    const gone = { ...peer('h1', 's1', 'c1', 'a'), left: true };
    const peers = [gone, peer('h2', 's2', 'c2', 'b')];
    const plan = planJoin(peers, 'c3', 's3', 'h3');
    expect(plan.accepted).toBe(true);
  });
});

describe('messages', () => {
  const a = peer('h1', 's1', 'c1', 'a');
  const b = peer('h2', 's2', 'c2', 'b');

  it('relays a signal to the other peer with the sender id, not to the sender', () => {
    const plan = planMessage([a, b], a, SIGNAL, NOW);
    expect(plan.actions).toEqual([
      {
        kind: 'send',
        to: 'h2',
        msg: { type: 'signal', from: 's1', data: { description: { type: 'offer', sdp: 'v=0' } } },
      },
    ]);
  });

  it('refuses an unknown message type and relays nothing', () => {
    const plan = planMessage([a, b], a, JSON.stringify({ type: 'evil', data: {} }), NOW);
    expect(plan.actions).toEqual([{ kind: 'send', to: 'h1', msg: { type: 'error', code: 'unknown_type' } }]);
  });

  it('refuses malformed JSON and malformed signals', () => {
    expect(planMessage([a, b], a, '{nope', NOW).actions).toEqual([
      { kind: 'send', to: 'h1', msg: { type: 'error', code: 'bad_message' } },
    ]);
    const badSdp = JSON.stringify({ type: 'signal', data: { description: { type: 'bogus', sdp: 'x' } } });
    expect(planMessage([a, b], a, badSdp, NOW).actions[0]).toMatchObject({ msg: { code: 'bad_message' } });
  });

  it('refuses a message over 64 KB and closes the socket', () => {
    const big = JSON.stringify({ type: 'signal', data: { candidate: { candidate: 'x'.repeat(MAX_MESSAGE_BYTES) } } });
    const plan = planMessage([a, b], a, big, NOW);
    expect(plan.actions).toEqual([
      { kind: 'send', to: 'h1', msg: { type: 'error', code: 'too_large' } },
      { kind: 'close', to: 'h1', code: 4009, reason: 'too_large' },
    ]);
    expect(plan.actions.some((x) => x.kind === 'send' && x.to === 'h2')).toBe(false);
  });

  it('counts the limit in bytes, not characters', () => {
    const euro = '\u20ac'.repeat(Math.ceil(MAX_MESSAGE_BYTES / 3) + 10); // 3 bytes each
    const plan = planMessage([a, b], a, euro, NOW);
    expect(plan.actions[0]).toMatchObject({ msg: { code: 'too_large' } });
  });

  it('rate-limits a burst from one peer', () => {
    let bucket = freshBucket(NOW);
    let limited = 0;
    for (let i = 0; i < 40; i++) {
      const plan = planMessage([a, b], { ...a, bucket }, SIGNAL, NOW);
      bucket = plan.bucket;
      if (plan.actions[0].kind === 'send' && (plan.actions[0].msg as { code?: string }).code === 'rate_limited') limited++;
    }
    expect(limited).toBeGreaterThan(0);
    expect(limited).toBeLessThanOrEqual(20);
  });

  it('refills the bucket over time', () => {
    const empty = { ...a, bucket: { tokens: 0, updated: NOW } };
    expect(planMessage([a, b], empty, SIGNAL, NOW).actions[0]).toMatchObject({ msg: { code: 'rate_limited' } });
    const later = planMessage([a, b], empty, SIGNAL, NOW + 1000);
    expect(later.actions[0]).toMatchObject({ kind: 'send', to: 'h2' });
  });
});

describe('leaving and stale sockets', () => {
  it('tells the other peer when one leaves', () => {
    const a = peer('h1', 's1', 'c1', 'a');
    const b = peer('h2', 's2', 'c2', 'b');
    expect(planLeave([a, b], a)).toEqual([{ kind: 'send', to: 'h2', msg: { type: 'peer_left', peer: 's1' } }]);
  });

  it('a room with both gone has nobody left to notify and accepts a fresh first person', () => {
    const a = peer('h1', 's1', 'c1', 'a');
    const b = peer('h2', 's2', 'c2', 'b');
    expect(planLeave([a, b], a)).toHaveLength(1);
    expect(planLeave([{ ...a, left: true }, { ...b, left: true }], b)).toEqual([]);
    const plan = planJoin<string>([{ ...a, left: true }, { ...b, left: true }], 'c5', 's5', 'h5');
    expect(plan.accepted && plan.role).toBe('a');
  });

  it('finds peers silent for more than 60 seconds', () => {
    const quiet = { ...peer('h1', 's1', 'c1', 'a'), seen: NOW - 61_000 };
    const fresh = peer('h2', 's2', 'c2', 'b');
    expect(planStale([quiet, fresh], NOW).map((p) => p.handle)).toEqual(['h1']);
  });
});
