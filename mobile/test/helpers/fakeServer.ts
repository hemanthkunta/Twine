/**
 * A tiny fake backend for the service tests.
 *
 * The mobile API client talks to the server through `fetch`, so the tests
 * install this stand-in instead of mocking the client itself: the request
 * building, the error mapping (`ApiError` with status and code) and the
 * response parsing are all exercised for real.
 */

export interface FakeRequest {
  method: string;
  path: string;
  body: any;
  /** The headers the client sent — the auth tests need the bearer token. */
  headers: Record<string, string>;
}

export interface FakeReply {
  status?: number;
  body?: unknown;
}

export type FakeHandler = (request: FakeRequest) => FakeReply | Promise<FakeReply>;

function makeResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
    json: async () => body,
  } as unknown as Response;
}

export class FakeServer {
  /** Every request the client made, in order. */
  readonly requests: FakeRequest[] = [];

  private readonly handlers = new Map<string, FakeHandler>();
  private readonly queued = new Map<string, FakeHandler[]>();
  /** Used for every request that has no route of its own. */
  private fallback: FakeHandler | null = null;

  /** Answer every request for `method path` with this handler. */
  on(method: string, path: string, handler: FakeHandler): this {
    this.handlers.set(`${method.toUpperCase()} ${path}`, handler);
    return this;
  }

  /** Answer with a fixed status and body. */
  reply(method: string, path: string, status: number, body: unknown): this {
    return this.on(method, path, () => ({ status, body }));
  }

  /**
   * Answer with a network failure: the request never reaches the server.
   *
   * This is what a phone that is out of coverage (or a server that is down)
   * sees, and it is very different from a server that *refuses* a request.
   */
  fail(method: string, path: string, message = 'fetch failed'): this {
    return this.on(method, path, () => {
      throw new TypeError(message);
    });
  }

  /**
   * Answer *every* request with a network failure.
   *
   * This is the whole backend being unreachable — a phone in a dead spot, a
   * tunnel that is down, a server that is restarting. It is very different
   * from a server that *refuses* a request, and the client has to tell the
   * two apart.
   */
  failAll(message = 'fetch failed'): this {
    this.fallback = () => {
      throw new TypeError(message);
    };
    return this;
  }

  /** Answer the *next* request only; later ones fall through to `on`. */
  once(method: string, path: string, handler: FakeHandler): this {
    const key = `${method.toUpperCase()} ${path}`;
    const list = this.queued.get(key) ?? [];
    list.push(handler);
    this.queued.set(key, list);
    return this;
  }

  /** The requests for one path, in order. */
  requestsFor(method: string, path: string): FakeRequest[] {
    return this.requests.filter(
      (request) => request.method === method.toUpperCase() && request.path === path,
    );
  }

  /** Take over `global.fetch`. */
  install(): void {
    const base = process.env.EXPO_PUBLIC_API_BASE_URL ?? 'http://localhost:4000/api';
    global.fetch = (async (input: any, init: any = {}) => {
      const url = String(input);
      const method = (init.method ?? 'GET').toUpperCase();
      const path = url.startsWith(base) ? url.slice(base.length) : url;
      const body = init.body ? JSON.parse(init.body) : undefined;
      const headers = (init.headers ?? {}) as Record<string, string>;
      const request: FakeRequest = { method, path, body, headers };
      this.requests.push(request);

      const key = `${method} ${path}`;
      const queue = this.queued.get(key);
      const handler =
        queue && queue.length > 0
          ? queue.shift()
          : (this.handlers.get(key) ?? this.fallback);
      if (!handler) {
        return makeResponse(404, { error: `No fake route for ${method} ${path}` });
      }
      const reply = await handler(request);
      return makeResponse(reply.status ?? 200, reply.body ?? {});
    }) as typeof fetch;
  }
}

/** Stop routing requests to the fake server. */
export function uninstallFakeServer(): void {
  delete (global as any).fetch;
}
