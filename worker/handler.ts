// Request routing for the worker. Pure with respect to Workers globals except
// for the Request/Response/URL objects, so it is testable in Node.

import { isRoomCode } from '../src/call/protocol';
import { isAllowedOrigin } from '../src/call/roomRules';

export interface Env {
  ROOMS: DurableObjectNamespace;
  ASSETS: Fetcher;
  /** Optional TURN secrets. Without them the page uses STUN only. */
  TURN_URLS?: string;
  TURN_USERNAME?: string;
  TURN_CREDENTIAL?: string;
}

export const STUN_URLS = ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'];

export function iceConfig(env: Env): { iceServers: { urls: string[] | string; username?: string; credential?: string }[]; relay: boolean } {
  const servers: { urls: string[] | string; username?: string; credential?: string }[] = [{ urls: STUN_URLS }];
  const urls = (env.TURN_URLS ?? '')
    .split(',')
    .map((u) => u.trim())
    .filter(Boolean);
  const relay = urls.length > 0 && !!env.TURN_USERNAME && !!env.TURN_CREDENTIAL;
  if (relay) {
    servers.push({ urls, username: env.TURN_USERNAME, credential: env.TURN_CREDENTIAL });
  }
  return { iceServers: servers, relay };
}

const CLIENT_ID = /^[A-Za-z0-9_-]{22}$/;

export async function handle(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === '/api/ice' && request.method === 'GET') {
    return Response.json(iceConfig(env), { headers: { 'Cache-Control': 'no-store' } });
  }

  const room = /^\/api\/room\/([^/]+)$/.exec(path);
  if (room) {
    if (request.method !== 'GET') return new Response('Method not allowed', { status: 405 });
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected a WebSocket upgrade', { status: 426 });
    }
    if (!isAllowedOrigin(request.headers.get('Origin'), request.url)) {
      return new Response('Forbidden', { status: 403 });
    }
    const code = room[1];
    if (!isRoomCode(code)) return new Response('Bad room code', { status: 400 });
    const client = url.searchParams.get('c') ?? '';
    if (!CLIENT_ID.test(client)) return new Response('Bad client id', { status: 400 });
    const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
    return stub.fetch(request);
  }

  if (path === '/call' || path.startsWith('/call/')) {
    return env.ASSETS.fetch(new Request(new URL('/', request.url), { method: 'GET' }));
  }

  return env.ASSETS.fetch(request);
}
