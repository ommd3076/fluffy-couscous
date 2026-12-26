import { describe, it, expect } from 'vitest';
import { PerfectNegotiator, PcLike } from '../../src/call/negotiation';

function fakePc() {
  const pc = {
    signalingState: 'stable',
    localDescription: null as { type: string; sdp?: string } | null,
    remoteDescription: null as { type: string; sdp?: string } | null,
    candidates: [] as unknown[],
    onnegotiationneeded: null as (() => void) | null,
    onicecandidate: null as PcLike['onicecandidate'],
    async setLocalDescription(desc?: unknown) {
      const type = pc.signalingState === 'have-remote-offer' || (desc === undefined && pc.signalingState === 'stable') ? (pc.signalingState === 'stable' ? 'offer' : 'answer') : 'offer';
      pc.localDescription = { type, sdp: 'local-' + type };
      pc.signalingState = type === 'offer' ? 'have-local-offer' : 'stable';
    },
    async setRemoteDescription(desc: { type: string; sdp?: string }) {
      pc.remoteDescription = desc;
      pc.signalingState = desc.type === 'offer' ? 'have-remote-offer' : 'stable';
    },
    async addIceCandidate(c: unknown) {
      pc.candidates.push(c);
    },
  };
  return pc;
}

describe('perfect negotiation', () => {
  it('sends an offer when negotiation is needed', async () => {
    const pc = fakePc();
    const sent: unknown[] = [];
    new PerfectNegotiator(pc as unknown as PcLike, false, (d) => sent.push(d));
    pc.onnegotiationneeded?.();
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toEqual([{ description: { type: 'offer', sdp: 'local-offer' } }]);
  });

  it('impolite peer ignores an offer that collides with its own', async () => {
    const pc = fakePc();
    pc.signalingState = 'have-local-offer';
    const sent: unknown[] = [];
    const n = new PerfectNegotiator(pc as unknown as PcLike, false, (d) => sent.push(d));
    await n.handle({ description: { type: 'offer', sdp: 'remote' } });
    expect(n.isIgnoringOffer).toBe(true);
    expect(pc.remoteDescription).toBeNull();
    expect(sent).toEqual([]);
  });

  it('polite peer accepts a colliding offer and answers it', async () => {
    const pc = fakePc();
    pc.signalingState = 'have-local-offer';
    const sent: unknown[] = [];
    const n = new PerfectNegotiator(pc as unknown as PcLike, true, (d) => sent.push(d));
    await n.handle({ description: { type: 'offer', sdp: 'remote' } });
    expect(n.isIgnoringOffer).toBe(false);
    expect(pc.remoteDescription).toEqual({ type: 'offer', sdp: 'remote' });
    expect(sent.length).toBe(1);
  });

  it('queues candidates that arrive before the remote description and adds them later', async () => {
    const pc = fakePc();
    const n = new PerfectNegotiator(pc as unknown as PcLike, true, () => {});
    await n.handle({ candidate: { candidate: 'c1' } });
    expect(pc.candidates).toEqual([]);
    await n.handle({ description: { type: 'answer', sdp: 'a' } });
    expect(pc.candidates).toEqual([{ candidate: 'c1' }]);
  });

  it('a candidate from an ignored offer is dropped without error', async () => {
    const pc = fakePc();
    pc.signalingState = 'have-local-offer';
    const errors: unknown[] = [];
    const n = new PerfectNegotiator(pc as unknown as PcLike, false, () => {}, (e) => errors.push(e));
    await n.handle({ description: { type: 'offer', sdp: 'remote' } });
    await n.handle({ candidate: { candidate: 'c2' } });
    expect(errors).toEqual([]);
  });

  it('sends local ICE candidates as signals and skips the end-of-candidates marker', () => {
    const pc = fakePc();
    const sent: unknown[] = [];
    new PerfectNegotiator(pc as unknown as PcLike, true, (d) => sent.push(d));
    pc.onicecandidate?.({ candidate: { toJSON: () => ({ candidate: 'x', sdpMid: '0' }) } });
    pc.onicecandidate?.({ candidate: null });
    expect(sent).toEqual([{ candidate: { candidate: 'x', sdpMid: '0' } }]);
  });
});
