// One Durable Object per room. It only relays signalling messages between at
// most two sockets. Hibernation API: sockets are woken per message, and the
// per-peer state lives in each socket's attachment, so it survives sleep.

import { DurableObject } from 'cloudflare:workers';
import { Action, PeerInfo, freshBucket, planJoin, planLeave, planMessage, planStale } from '../src/call/roomRules';

interface Attachment {
  sid: string;
  clientId: string;
  role: 'a' | 'b';
  left: boolean;
  rejected: boolean;
  bucket: { tokens: number; updated: number };
  seen: number;
}

const SWEEP_MS = 30_000;

export class RoomDO extends DurableObject {
  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected a WebSocket upgrade', { status: 426 });
    }
    const clientId = new URL(request.url).searchParams.get('c') ?? '';
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    const sid = crypto.randomUUID();
    const now = Date.now();

    const plan = planJoin(this.peers(), clientId, sid, server);
    this.ctx.acceptWebSocket(server);
    if (plan.accepted) {
      if (plan.replaces) {
        const old = plan.replaces.handle;
        old.serializeAttachment({ ...this.att(old)!, left: true });
      }
      server.serializeAttachment(attachment(sid, clientId, plan.role, now));
    } else {
      server.serializeAttachment({ ...attachment(sid, clientId, 'a', now), rejected: true });
    }
    this.run(plan.actions);
    await this.ctx.storage.setAlarm(Date.now() + SWEEP_MS);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const peers = this.peers();
    const self = peers.find((p) => p.handle === ws);
    if (!self) return;
    const now = Date.now();
    const plan = planMessage(peers, self, message, now);
    ws.serializeAttachment({ ...this.att(ws)!, bucket: plan.bucket, seen: now });
    this.run(plan.actions);
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    this.leave(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.leave(ws);
    try {
      ws.close(1011, 'error');
    } catch {
      // already closed
    }
  }

  async alarm(): Promise<void> {
    const now = Date.now();
    for (const stale of planStale(this.peers(), now)) {
      this.leave(stale.handle);
      try {
        stale.handle.close(4008, 'silent');
      } catch {
        // already closed
      }
    }
    if (this.peers().length > 0) await this.ctx.storage.setAlarm(now + SWEEP_MS);
  }

  private leave(ws: WebSocket): void {
    const att = this.att(ws);
    if (!att || att.left || att.rejected) return;
    const peers = this.peers();
    const self = peers.find((p) => p.handle === ws);
    if (!self) return;
    ws.serializeAttachment({ ...att, left: true });
    this.run(planLeave(peers, self));
  }

  private att(ws: WebSocket): Attachment | null {
    return (ws.deserializeAttachment() as Attachment | null) ?? null;
  }

  private peers(): PeerInfo<WebSocket>[] {
    const out: PeerInfo<WebSocket>[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      const a = this.att(ws);
      if (!a || a.rejected) continue;
      const pinged = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0;
      out.push({
        handle: ws,
        sid: a.sid,
        clientId: a.clientId,
        role: a.role,
        left: a.left,
        bucket: a.bucket,
        seen: Math.max(a.seen, pinged),
      });
    }
    return out;
  }

  private run(actions: Action<WebSocket>[]): void {
    for (const a of actions) {
      try {
        if (a.kind === 'send') a.to.send(JSON.stringify(a.msg));
        else a.to.close(a.code, a.reason);
      } catch {
        // socket already gone
      }
    }
  }
}

function attachment(sid: string, clientId: string, role: 'a' | 'b', now: number): Attachment {
  return { sid, clientId, role, left: false, rejected: false, bucket: freshBucket(now), seen: now };
}
