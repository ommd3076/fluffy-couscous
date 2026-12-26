// Two-person call over WebRTC. The room server only relays connection
// messages. Picture and sound go directly between the two browsers.

import { PerfectNegotiator } from './negotiation';
import { ClientMessage, Role, ServerMessage, SignalData, parseServerMessage } from './protocol';

export type CallState =
  | 'connecting'
  | 'waiting'
  | 'connected'
  | 'peer_left'
  | 'reconnecting'
  | 'room_full'
  | 'network_blocked'
  | 'connection_lost'
  | 'closed';

export interface CallOptions {
  room: string;
  stream: MediaStream;
  iceServers?: RTCIceServer[];
  /** Overridable for tests. */
  socketFactory?: (url: string) => WebSocket;
  peerFactory?: (config: RTCConfiguration) => RTCPeerConnection;
  clientId?: string;
  baseUrl?: string;
}

type Listener<T> = (value: T) => void;

const KEEPALIVE_MS = 20_000;
const SILENT_MS = 45_000;
const MAX_RECONNECTS = 8;

export class Call {
  private ws: WebSocket | null = null;
  private pc: RTCPeerConnection | null = null;
  private negotiator: PerfectNegotiator | null = null;
  private peerSid: string | null = null;
  private role: Role = 'a';
  private state: CallState = 'connecting';
  private closing = false;
  private attempts = 0;
  private lastHeard = 0;
  private keepTimer: ReturnType<typeof setInterval> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private iceFailTimer: ReturnType<typeof setTimeout> | null = null;
  private remoteStream: MediaStream | null = null;
  private stateListeners = new Set<Listener<CallState>>();
  private remoteListeners = new Set<Listener<MediaStream | null>>();
  private errorListeners = new Set<Listener<string>>();
  private readonly clientId: string;

  constructor(private readonly opts: CallOptions) {
    this.clientId = opts.clientId ?? Call.clientIdFor(opts.room);
  }

  /** One id per room per tab, so a reload takes its seat back. */
  static clientIdFor(room: string): string {
    const key = `call-client:${room}`;
    try {
      const existing = sessionStorage.getItem(key);
      if (existing && /^[A-Za-z0-9_-]{22}$/.test(existing)) return existing;
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      const id = base64url(bytes);
      sessionStorage.setItem(key, id);
      return id;
    } catch {
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      return base64url(bytes);
    }
  }

  get currentState(): CallState {
    return this.state;
  }

  get localStream(): MediaStream {
    return this.opts.stream;
  }

  on(event: 'state', cb: Listener<CallState>): () => void;
  on(event: 'remote', cb: Listener<MediaStream | null>): () => void;
  on(event: 'error', cb: Listener<string>): () => void;
  on(event: 'state' | 'remote' | 'error', cb: (value: never) => void): () => void {
    const set = (event === 'state' ? this.stateListeners : event === 'remote' ? this.remoteListeners : this.errorListeners) as Set<(value: unknown) => void>;
    set.add(cb as (value: unknown) => void);
    return () => set.delete(cb as (value: unknown) => void);
  }

  async connect(): Promise<void> {
    this.closing = false;
    this.openSocket();
  }

  hangUp(): void {
    this.closing = true;
    this.clearTimers();
    this.closePeer();
    if (this.ws) {
      try {
        this.ws.close(1000, 'left');
      } catch {
        // already closed
      }
      this.ws = null;
    }
    this.setState('closed');
  }

  setMuted(muted: boolean): void {
    for (const t of this.opts.stream.getAudioTracks()) t.enabled = !muted;
  }

  setVideoEnabled(enabled: boolean): void {
    for (const t of this.opts.stream.getVideoTracks()) t.enabled = enabled;
  }

  async replaceVideo(track: MediaStreamTrack): Promise<void> {
    const pc = this.pc;
    if (pc) {
      for (const sender of pc.getSenders()) {
        if (sender.track?.kind === 'video') await sender.replaceTrack(track);
      }
    }
  }

  private openSocket(): void {
    const base = this.opts.baseUrl ?? (typeof location !== 'undefined' ? location.origin : '');
    const url = `${base.replace(/^http/, 'ws')}/api/room/${this.opts.room}?c=${this.clientId}`;
    const ws = this.opts.socketFactory ? this.opts.socketFactory(url) : new WebSocket(url);
    this.ws = ws;
    this.lastHeard = Date.now();

    ws.onopen = () => {
      this.attempts = 0;
      this.keepTimer = setInterval(() => this.keepAlive(), KEEPALIVE_MS);
    };
    ws.onmessage = (ev) => {
      this.lastHeard = Date.now();
      if (typeof ev.data !== 'string') return;
      if (ev.data === 'pong') return;
      const msg = parseServerMessage(ev.data);
      if (msg) void this.onServer(msg);
    };
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.stopKeepAlive();
      if (this.closing) return;
      if (ev.code === 4003) {
        this.closePeer();
        this.setState('room_full');
        this.closing = true;
        return;
      }
      if (ev.code === 4010 || ev.code === 4008) {
        this.closePeer();
        this.setState('closed');
        this.closing = true;
        return;
      }
      this.scheduleReconnect();
    };
    ws.onerror = () => {
      // onclose follows and decides what happens next
    };
  }

  private keepAlive(): void {
    if (!this.ws) return;
    if (Date.now() - this.lastHeard > SILENT_MS) {
      // Socket looks dead. Force a close, which schedules a reconnect.
      try {
        this.ws.close(4008, 'silent');
      } catch {
        // ignore
      }
      this.ws.onclose?.({ code: 4008 } as CloseEvent);
      return;
    }
    try {
      this.ws.send('ping');
    } catch {
      // onclose will handle it
    }
  }

  private stopKeepAlive(): void {
    if (this.keepTimer) clearInterval(this.keepTimer);
    this.keepTimer = null;
  }

  private scheduleReconnect(): void {
    if (this.attempts >= MAX_RECONNECTS) {
      this.closePeer();
      this.setState('connection_lost');
      this.emitError('Connection lost. Check your network and join again.');
      return;
    }
    this.attempts += 1;
    this.setState('reconnecting');
    const delay = Math.min(8000, 500 * 2 ** (this.attempts - 1));
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (!this.closing) this.openSocket();
    }, delay);
  }

  private async onServer(msg: ServerMessage): Promise<void> {
    switch (msg.type) {
      case 'welcome':
        this.role = msg.role;
        this.attempts = 0;
        if (msg.peer) this.startPeer(msg.peer);
        else {
          this.closePeer();
          this.setState('waiting');
        }
        return;
      case 'peer_joined':
        this.startPeer(msg.peer);
        return;
      case 'peer_left':
        if (msg.peer === this.peerSid) {
          this.closePeer();
          this.setState('peer_left');
        }
        return;
      case 'signal':
        if (msg.from !== this.peerSid || !this.negotiator) return;
        await this.negotiator.handle(msg.data);
        return;
      case 'room_full':
        this.closing = true;
        this.setState('room_full');
        return;
      case 'error':
        if (msg.code === 'too_large' || msg.code === 'rate_limited') this.emitError('The connection sent too much. Try again.');
        return;
    }
  }

  private startPeer(peerSid: string): void {
    this.closePeer();
    this.peerSid = peerSid;
    const config: RTCConfiguration = { iceServers: this.opts.iceServers ?? [{ urls: 'stun:stun.l.google.com:19302' }] };
    const pc = this.opts.peerFactory ? this.opts.peerFactory(config) : new RTCPeerConnection(config);
    this.pc = pc;
    this.setState('connecting');

    for (const track of this.opts.stream.getTracks()) pc.addTrack(track, this.opts.stream);

    const polite = this.role === 'b';
    this.negotiator = new PerfectNegotiator(
      pc as unknown as ConstructorParameters<typeof PerfectNegotiator>[0],
      polite,
      (data: SignalData) => this.sendSignal(data),
      () => this.emitError('Could not set up the call. Trying again.'),
    );

    pc.ontrack = (ev) => {
      const stream = ev.streams[0] ?? new MediaStream([ev.track]);
      this.remoteStream = stream;
      for (const l of this.remoteListeners) l(stream);
    };
    pc.onconnectionstatechange = () => {
      if (this.pc !== pc) return;
      if (pc.connectionState === 'connected') {
        this.clearIceFail();
        this.setState('connected');
      } else if (pc.connectionState === 'failed') {
        this.setState('network_blocked');
      }
    };
    pc.oniceconnectionstatechange = () => {
      if (this.pc !== pc) return;
      if (pc.iceConnectionState === 'disconnected') {
        this.iceFailTimer = setTimeout(() => {
          if (this.pc === pc && pc.iceConnectionState === 'disconnected') this.negotiator?.restartIce();
        }, 4000);
      } else if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
        this.clearIceFail();
      }
    };
  }

  private clearIceFail(): void {
    if (this.iceFailTimer) clearTimeout(this.iceFailTimer);
    this.iceFailTimer = null;
  }

  private sendSignal(data: SignalData): void {
    const msg: ClientMessage = { type: 'signal', data };
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private closePeer(): void {
    this.clearIceFail();
    if (this.pc) {
      this.pc.ontrack = null;
      this.pc.onconnectionstatechange = null;
      this.pc.oniceconnectionstatechange = null;
      try {
        this.pc.close();
      } catch {
        // already closed
      }
    }
    this.pc = null;
    this.negotiator = null;
    this.peerSid = null;
    if (this.remoteStream) {
      this.remoteStream = null;
      for (const l of this.remoteListeners) l(null);
    }
  }

  private clearTimers(): void {
    this.stopKeepAlive();
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.clearIceFail();
  }

  private setState(s: CallState): void {
    if (this.state === s) return;
    this.state = s;
    for (const l of this.stateListeners) l(s);
  }

  private emitError(message: string): void {
    for (const l of this.errorListeners) l(message);
  }
}

function base64url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Random 128-bit room code in base64url, created in the browser. */
export function newRoomCode(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(16)));
}

/** Fetches ICE servers from the worker. Falls back to STUN only. */
export async function fetchIce(): Promise<{ iceServers: RTCIceServer[]; relay: boolean }> {
  try {
    const res = await fetch('/api/ice', { cache: 'no-store' });
    if (!res.ok) throw new Error('ice');
    const body = (await res.json()) as { iceServers: RTCIceServer[]; relay: boolean };
    return body;
  } catch {
    return { iceServers: [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }], relay: false };
  }
}
