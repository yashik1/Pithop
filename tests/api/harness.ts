// Runs an api/ handler the way Vercel does, with the network replaced.

import { afterEach, beforeEach, vi } from 'vitest';

export interface Reply {
  status: number;
  headers: Record<string, string>;
  body: any;
}

export interface Call {
  method?: string;
  headers?: Record<string, string>;
  query?: Record<string, unknown>;
  body?: unknown;
  /** Makes reading the body throw, as Vercel does for malformed JSON. */
  badJson?: boolean;
}

let caller = 0;

export async function call(handler: (req: any, res: any) => unknown, c: Call = {}): Promise<Reply> {
  const out: Reply = { status: 0, headers: {}, body: undefined };
  const req = {
    method: c.method ?? 'POST',
    // A new address each time, so that only the limit tests meet a limit.
    headers: { host: 'pithop.com', 'x-real-ip': `10.0.${(++caller >> 8) & 255}.${caller & 255}`, ...c.headers },
    query: c.query ?? {},
    get body() {
      if (c.badJson) throw new Error('Invalid JSON');
      return c.body;
    },
  };
  const res = {
    setHeader: (k: string, v: string) => void (out.headers[k.toLowerCase()] = v),
    status(n: number) {
      out.status = n;
      return res;
    },
    json: (b: unknown) => void (out.body = JSON.parse(JSON.stringify(b))),
    send: (b: unknown) => void (out.body = b),
  };
  await handler(req, res);
  return out;
}

/** Every request the handler made, and the one place to say how they end. */
export const upstream = { urls: [] as string[], init: [] as RequestInit[] };
let answer: (url: string, init: RequestInit) => Response | Promise<Response>;
export const answerWith = (fn: typeof answer) => void (answer = fn);

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export function freshServer(env: Record<string, string> = {}) {
  beforeEach(() => {
    vi.resetModules();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const k of Object.keys(process.env)) if (/SUPABASE|UPSTASH|KV_REST|GEOAPIFY|GROQ|WEATHER/.test(k)) vi.stubEnv(k, undefined);
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
    upstream.urls = [];
    upstream.init = [];
    answer = () => json({});
    vi.stubGlobal('fetch', async (url: unknown, init: RequestInit = {}) => {
      upstream.urls.push(String(url));
      upstream.init.push(init);
      return answer(String(url), init);
    });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
}

/** Everything the handler wrote to the log. */
export const logged = () => JSON.stringify((console.error as unknown as { mock: { calls: unknown[] } }).mock.calls);

/** An Upstash store in memory, answering the REST calls its client makes. */
export function redisAnswering(data: Record<string, any> = {}) {
  const counters: Record<string, number> = {};
  const run = ([cmd, ...args]: any[]): unknown => {
    const [key] = args;
    switch (String(cmd).toLowerCase()) {
      case 'incrby':
        return (counters[key] = (counters[key] ?? 0) + Number(args[1]));
      case 'hgetall':
        return Object.entries(data[key] ?? {}).flat();
      case 'hexists':
        return data[key]?.[args[1]] === undefined ? 0 : 1;
      case 'hset':
        data[key] = { ...data[key], [args[1]]: args[2] };
        return 1;
      case 'hincrby':
        data[key] = { ...data[key], [args[1]]: Number(data[key]?.[args[1]] ?? 0) + Number(args[2]) };
        return data[key][args[1]];
      case 'sadd': {
        const set: Set<string> = (data[key] ??= new Set());
        return set.has(args[1]) ? 0 : (set.add(args[1]), 1);
      }
      case 'mget':
        return args.map(() => null);
      default:
        return 1;
    }
  };
  const answer = (url: string, init: RequestInit): Response => {
    const sent = JSON.parse(String(init.body));
    return Array.isArray(sent[0])
      ? json(sent.map((c: any[]) => ({ result: run(c) })))
      : json({ result: run(sent) });
  };
  return { data, counters, answer };
}

export const REDIS_ENV = { UPSTASH_REDIS_REST_URL: 'https://redis.test', UPSTASH_REDIS_REST_TOKEN: 'redis-token-for-tests' };
