import { describe, it, expect } from 'vitest';
import { handle, iceConfig, type Env } from '../../worker/handler';

const CODE = 'AAAAAAAAAAAAAAAAAAAAAA';
const CLIENT = 'BBBBBBBBBBBBBBBBBBBBBB';
const HOST = 'https://call.example.dev';

function fakeEnv(opts: { forwarded?: string[]; assets?: string[] } = {}, extra: Partial<Env> = {}): Env {
  const forwarded = opts.forwarded ?? [];
  const assets = opts.assets ?? [];
  return {
    ROOMS: {
      idFromName: (n: string) => n,
      get: (id: string) => ({
        fetch: async (req: Request) => {
          forwarded.push(id + ' ' + new URL(req.url).pathname);
          return new Response('forwarded', { status: 200 });
        },
      }),
    } as unknown as DurableObjectNamespace,
    ASSETS: {
      fetch: async (req: Request | URL | string) => {
        const u = typeof req === 'string' ? req : req instanceof URL ? req.href : req.url;
        assets.push(new URL(u).pathname);
        return new Response('asset');
      },
    } as unknown as Fetcher,
    ...extra,
  };
}

function wsReq(path: string, origin: string | null = HOST): Request {
  const headers: Record<string, string> = { Upgrade: 'websocket' };
  if (origin) headers.Origin = origin;
  return new Request(HOST + path, { headers });
}

describe('worker routes', () => {
  it('forwards a valid room to its Durable Object', async () => {
    const forwarded: string[] = [];
    const res = await handle(wsReq(`/api/room/${CODE}?c=${CLIENT}`), fakeEnv({ forwarded }));
    expect(res.status).toBe(200);
    expect(forwarded).toEqual([`${CODE} /api/room/${CODE}`]);
  });

  it('refuses a wrong origin', async () => {
    const res = await handle(wsReq(`/api/room/${CODE}?c=${CLIENT}`, 'https://evil.example'), fakeEnv());
    expect(res.status).toBe(403);
  });

  it('refuses a missing origin', async () => {
    const res = await handle(wsReq(`/api/room/${CODE}?c=${CLIENT}`, null), fakeEnv());
    expect(res.status).toBe(403);
  });

  it('refuses a bad room code and a bad client id', async () => {
    expect((await handle(wsReq(`/api/room/short?c=${CLIENT}`), fakeEnv())).status).toBe(400);
    expect((await handle(wsReq(`/api/room/${CODE}`), fakeEnv())).status).toBe(400);
  });

  it('refuses a plain GET to the room socket', async () => {
    const res = await handle(new Request(`${HOST}/api/room/${CODE}?c=${CLIENT}`, { headers: { Origin: HOST } }), fakeEnv());
    expect(res.status).toBe(426);
  });

  it('serves the call page for /call and /call/<code> and assets for everything else', async () => {
    const assets: string[] = [];
    await handle(new Request(`${HOST}/call`), fakeEnv({ assets }));
    await handle(new Request(`${HOST}/call/${CODE}`), fakeEnv({ assets }));
    await handle(new Request(`${HOST}/assets/app.js`), fakeEnv({ assets }));
    expect(assets).toEqual(['/', '/', '/assets/app.js']);
  });
});

describe('ICE configuration', () => {
  it('is STUN only without TURN secrets, and says so', () => {
    const cfg = iceConfig(fakeEnv());
    expect(cfg.relay).toBe(false);
    expect(cfg.iceServers.every((s) => String(s.urls).startsWith('stun:'))).toBe(true);
  });
  it('adds TURN only when all three secrets are set', () => {
    const partial = iceConfig(fakeEnv({}, { TURN_URLS: 'turn:t.example:3478' }));
    expect(partial.relay).toBe(false);
    const full = iceConfig(fakeEnv({}, { TURN_URLS: 'turn:t.example:3478', TURN_USERNAME: 'u', TURN_CREDENTIAL: 'p' }));
    expect(full.relay).toBe(true);
    expect(full.iceServers.some((s) => s.username === 'u')).toBe(true);
  });
});
