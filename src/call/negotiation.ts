// Perfect negotiation (the pattern from the WebRTC spec examples). Both peers
// run the same code. The polite peer yields when offers collide, the impolite
// one ignores the colliding offer. Works against any object with the
// RTCPeerConnection members used here, so it can be tested without a browser.

import type { CandidatePayload, SdpPayload, SignalData } from './protocol';

export interface PcLike {
  signalingState: string;
  localDescription: { type: string; sdp?: string } | null;
  remoteDescription: { type: string; sdp?: string } | null;
  setLocalDescription(desc?: unknown): Promise<void>;
  setRemoteDescription(desc: { type: string; sdp?: string }): Promise<void>;
  addIceCandidate(candidate: CandidatePayload): Promise<void>;
  restartIce?(): void;
  onnegotiationneeded: (() => void) | null;
  onicecandidate: ((ev: { candidate: { toJSON?: () => unknown } | null }) => void) | null;
}

export type SendSignal = (data: SignalData) => void;

export class PerfectNegotiator {
  private makingOffer = false;
  private ignoreOffer = false;
  private settingRemoteAnswerPending = false;
  private pendingCandidates: CandidatePayload[] = [];

  constructor(
    private readonly pc: PcLike,
    private readonly polite: boolean,
    private readonly send: SendSignal,
    private readonly onError: (err: unknown) => void = () => {},
  ) {
    pc.onnegotiationneeded = () => {
      void this.negotiate();
    };
    pc.onicecandidate = (ev) => {
      if (!ev.candidate) return;
      const c = ev.candidate.toJSON ? ev.candidate.toJSON() : ev.candidate;
      this.send({ candidate: c as CandidatePayload });
    };
  }

  get isMakingOffer(): boolean {
    return this.makingOffer;
  }

  get isIgnoringOffer(): boolean {
    return this.ignoreOffer;
  }

  private async negotiate(): Promise<void> {
    try {
      this.makingOffer = true;
      await this.pc.setLocalDescription();
      const local = this.pc.localDescription;
      if (local) this.send({ description: toPayload(local) });
    } catch (err) {
      this.onError(err);
    } finally {
      this.makingOffer = false;
    }
  }

  restartIce(): void {
    this.pc.restartIce?.();
  }

  async handle(data: SignalData): Promise<void> {
    try {
      if (data.description) {
        const desc = data.description;
        const offerCollision =
          desc.type === 'offer' &&
          (this.makingOffer || (this.pc.signalingState !== 'stable' && !this.settingRemoteAnswerPending));
        this.ignoreOffer = !this.polite && offerCollision;
        if (this.ignoreOffer) return;

        this.settingRemoteAnswerPending = desc.type === 'answer';
        await this.pc.setRemoteDescription(toRemote(desc));
        this.settingRemoteAnswerPending = false;
        await this.flushCandidates();

        if (desc.type === 'offer') {
          await this.pc.setLocalDescription();
          const local = this.pc.localDescription;
          if (local) this.send({ description: toPayload(local) });
        }
      } else if (data.candidate) {
        if (!this.pc.remoteDescription) {
          this.pendingCandidates.push(data.candidate);
          return;
        }
        await this.addCandidate(data.candidate);
      }
    } catch (err) {
      this.settingRemoteAnswerPending = false;
      if (!this.ignoreOffer) this.onError(err);
    }
  }

  private async addCandidate(c: CandidatePayload): Promise<void> {
    try {
      await this.pc.addIceCandidate(c);
    } catch (err) {
      // A candidate belonging to an offer we dropped is expected to fail.
      if (!this.ignoreOffer) this.onError(err);
    }
  }

  private async flushCandidates(): Promise<void> {
    const queued = this.pendingCandidates;
    this.pendingCandidates = [];
    for (const c of queued) await this.addCandidate(c);
  }
}

function toPayload(d: { type: string; sdp?: string }): SdpPayload {
  const type = d.type as SdpPayload['type'];
  return d.sdp === undefined ? { type } : { type, sdp: d.sdp };
}

function toRemote(d: SdpPayload): { type: string; sdp?: string } {
  return d.sdp === undefined ? { type: d.type } : { type: d.type, sdp: d.sdp };
}
