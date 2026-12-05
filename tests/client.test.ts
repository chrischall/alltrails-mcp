import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { FetchproxyBridgeDownError, type FetchproxyTransport } from '@chrischall/mcp-utils/fetchproxy';
import { AllTrailsClient, ROTATION_PROBE_TIMEOUT_MS } from '../src/client.js';

const CAPTURED_KEY = 'live-captured-key';

// ── Bridge stubs ────────────────────────────────────────────────────────────
// Every request runs through FetchproxyTransport.fetch; each entry maps to one
// bridge round-trip in order. The x-at-key app key is captured live via
// server.captureRequestHeader — `captures` maps to one capture each.
interface BridgeResponse {
  status: number;
  body?: string;
}

function stubTransport(responses: (BridgeResponse | Error)[], captures: (string | Error)[] = [CAPTURED_KEY]) {
  let idx = 0;
  let capIdx = 0;
  const start = vi.fn(async () => {});
  const fetch = vi.fn(async (_init: unknown) => {
    const r = responses[idx++] ?? { status: 200, body: '{}' };
    if (r instanceof Error) throw r;
    return { status: r.status, body: r.body ?? '{}', url: 'https://www.alltrails.com/x' };
  });
  const captureRequestHeader = vi.fn(async (_opts: unknown) => {
    const c = captures[Math.min(capIdx++, captures.length - 1)];
    if (c instanceof Error) throw c;
    return c;
  });
  const transport = { start, fetch, server: { captureRequestHeader } } as unknown as FetchproxyTransport;
  return { transport, fetch, start, captureRequestHeader };
}

afterEach(() => {
  delete process.env.ALLTRAILS_DEBUG_LOG;
  vi.restoreAllMocks();
});

describe('AllTrailsClient — x-at-key live capture', () => {
  it('captures the key from the tab before the first request and sends it', async () => {
    const { transport, fetch, captureRequestHeader } = stubTransport([{ status: 200, body: '{"ok":true}' }]);
    const client = new AllTrailsClient({ transport });
    await client.request('GET', '/api/alltrails/v3/trails/1');

    expect(captureRequestHeader).toHaveBeenCalledWith({
      host: 'www.alltrails.com',
      path: '/api/alltrails/*',
      headerName: 'x-at-key',
    });
    const init = fetch.mock.calls[0][0] as { headers: Record<string, string> };
    expect(init.headers['x-at-key']).toBe(CAPTURED_KEY);
    // Capture precedes the request.
    expect(captureRequestHeader.mock.invocationCallOrder[0]).toBeLessThan(fetch.mock.invocationCallOrder[0]);
  });

  it('captures once and reuses the in-memory key across requests', async () => {
    const { transport, captureRequestHeader } = stubTransport([
      { status: 200, body: '{}' },
      { status: 200, body: '{}' },
    ]);
    const client = new AllTrailsClient({ transport });
    await client.request('GET', '/api/alltrails/a');
    await client.request('GET', '/api/alltrails/b');
    expect(captureRequestHeader).toHaveBeenCalledTimes(1);
    expect(client.currentApiKey()).toBe(CAPTURED_KEY);
  });

  it('single-flights concurrent first requests onto one capture', async () => {
    const { transport, captureRequestHeader } = stubTransport([
      { status: 200, body: '{}' },
      { status: 200, body: '{}' },
    ]);
    const client = new AllTrailsClient({ transport });
    await Promise.all([client.request('GET', '/api/alltrails/a'), client.request('GET', '/api/alltrails/b')]);
    expect(captureRequestHeader).toHaveBeenCalledTimes(1);
  });

  it('re-captures on 401 (rotation signature), discards the stale key, and replays once', async () => {
    const { transport, fetch, captureRequestHeader } = stubTransport(
      [{ status: 401 }, { status: 200, body: '{"ok":true}' }],
      // First capture: the original key. Re-capture sees the stale key once
      // (e.g. a concurrent in-flight request of ours), then the rotated one.
      ['stale-key', 'stale-key', 'rotated-key'],
    );
    const client = new AllTrailsClient({ transport });
    const result = await client.request<{ ok: boolean }>('GET', '/api/alltrails/x');
    expect(result).toEqual({ ok: true });
    expect(captureRequestHeader).toHaveBeenCalledTimes(3);
    const retryInit = fetch.mock.calls[1][0] as { headers: Record<string, string> };
    expect(retryInit.headers['x-at-key']).toBe('rotated-key');
  });

  it('surfaces the original 400 when re-capture keeps seeing the same key (genuinely bad request)', async () => {
    const { transport, fetch } = stubTransport(
      [{ status: 400 }],
      // Every capture returns the same key — the app still uses it, so the
      // 400 was our fault, not a rotation.
      [CAPTURED_KEY],
    );
    const client = new AllTrailsClient({ transport });
    await expect(client.request('POST', '/api/alltrails/x', { bad: true })).rejects.toThrow(
      /AllTrails API error: 400/,
    );
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('does not stall a plain bad-input 400: one short, silent re-capture probe, then the original error (fleet-audit#41)', async () => {
    const { transport, captureRequestHeader } = stubTransport(
      [{ status: 200, body: '{}' }, { status: 400, body: '{"errors":["bad id"]}' }],
      // First capture: the key. The probe times out (an idle tab) — it must
      // be bounded, attempted once, and must not print the "reload NOW" advice.
      [CAPTURED_KEY, new Error('capture timed out')],
    );
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const client = new AllTrailsClient({ transport });
    await client.request('GET', '/api/alltrails/warmup');
    errSpy.mockClear();
    await expect(client.request('GET', '/api/alltrails/trails/angels-landing/reviews')).rejects.toThrow(
      /AllTrails API error: 400/,
    );
    // warm-up capture + exactly ONE probe
    expect(captureRequestHeader).toHaveBeenCalledTimes(2);
    const probeOpts = captureRequestHeader.mock.calls[1][0] as { timeoutMs?: number };
    expect(probeOpts.timeoutMs).toBeGreaterThan(0);
    expect(probeOpts.timeoutMs).toBeLessThanOrEqual(5000);
    expect(errSpy.mock.calls.flat().join('\n')).not.toMatch(/reload a signed-in/);
  });

  it('still replays a 400 once when the short probe finds a rotated key', async () => {
    const { transport, fetch, captureRequestHeader } = stubTransport(
      [{ status: 400 }, { status: 200, body: '{"ok":true}' }],
      ['stale-key', 'rotated-key'],
    );
    const client = new AllTrailsClient({ transport });
    await expect(client.request('GET', '/api/alltrails/x')).resolves.toEqual({ ok: true });
    expect(captureRequestHeader).toHaveBeenCalledTimes(2);
    const retryInit = fetch.mock.calls[1][0] as { headers: Record<string, string> };
    expect(retryInit.headers['x-at-key']).toBe('rotated-key');
  });

  it('a 400 probe does not wait out a concurrent 401 full capture: bounded, then the original 400 (fleet-audit#1151)', async () => {
    vi.useFakeTimers();
    try {
      // Route by path so the interleaving of the two concurrent calls cannot
      // shuffle which one sees which status.
      let rotated = false;
      const fetch = vi.fn(async (init: { path: string }) => {
        if (init.path.endsWith('/warmup')) return { status: 200, body: '{}', url: 'x' };
        if (init.path.endsWith('/needs-rotation')) {
          return rotated ? { status: 200, body: '{"ok":true}', url: 'x' } : { status: 401, body: '{}', url: 'x' };
        }
        return { status: 400, body: '{"errors":["bad id"]}', url: 'x' };
      });
      // First capture: the key. The second is the 401's FULL capture, which
      // stays pending (an idle tab) until the test releases it.
      let releaseFull!: (key: string) => void;
      const fullCapture = new Promise<string>((r) => (releaseFull = r));
      const captureRequestHeader = vi
        .fn()
        .mockResolvedValueOnce('stale-key')
        .mockImplementation(() => fullCapture);
      const transport = {
        start: vi.fn(async () => {}),
        fetch,
        server: { captureRequestHeader },
      } as unknown as FetchproxyTransport;
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const client = new AllTrailsClient({ transport });
      await client.request('GET', '/api/alltrails/warmup');

      const full = client.request<{ ok: boolean }>('GET', '/api/alltrails/needs-rotation');
      // Let the 401 reach its capture before the 400 arrives.
      await vi.advanceTimersByTimeAsync(0);
      expect(captureRequestHeader).toHaveBeenCalledTimes(2);

      const probe = client.request('GET', '/api/alltrails/trails/garbage');
      const probeOutcome = probe.then(
        () => 'resolved',
        (e: unknown) => String(e),
      );
      await vi.advanceTimersByTimeAsync(ROTATION_PROBE_TIMEOUT_MS);
      // The 400 surfaced after the probe window, while the full capture is
      // still waiting on the tab.
      await expect(probeOutcome).resolves.toMatch(/AllTrails API error: 400/);

      rotated = true;
      releaseFull('rotated-key');
      await expect(full).resolves.toEqual({ ok: true });
      // The probe joined the in-flight capture rather than starting its own.
      expect(captureRequestHeader).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a 401 keeps the full rotation re-capture (no short timeout)', async () => {
    const { transport, captureRequestHeader } = stubTransport(
      [{ status: 401 }, { status: 200, body: '{}' }],
      ['stale-key', 'rotated-key'],
    );
    const client = new AllTrailsClient({ transport });
    await client.request('GET', '/api/alltrails/x');
    const opts = captureRequestHeader.mock.calls[1][0] as { timeoutMs?: number };
    expect(opts.timeoutMs).toBeUndefined();
  });

  it('keeps the original error when the rotation re-capture itself fails', async () => {
    const { transport } = stubTransport([{ status: 401 }], ['first-key', new Error('capture timed out')]);
    const client = new AllTrailsClient({ transport });
    await expect(client.request('GET', '/api/alltrails/x')).rejects.toThrow(/AllTrails API error: 401/);
  });

  /**
   * The hint has to say WHEN to reload, not just to reload (#105).
   *
   * The extension adds its `onBeforeSendHeaders` listener when the capture call
   * arrives and drops it the moment that call resolves or times out, so the
   * window is the CALL, not the session. The old wording — "open or refresh a
   * signed-in page and retry" — put the reload first, which is when nothing is
   * listening, so following it in the order written reproduced the failure it
   * was meant to fix.
   */
  it('tells the user to reload DURING the call, not before it', async () => {
    const { transport } = stubTransport(
      [],
      [new Error('fetchproxy: https://www.alltrails.com/api/alltrails/* did not respond within 30000ms')],
    );
    const client = new AllTrailsClient({ transport });
    const err = (await client.request('GET', '/api/alltrails/x').catch((e: unknown) => e)) as Error;
    expect(err.message).toContain('did not respond within 30000ms');
    // The property, not the sentence: it must place the reload inside the call
    // and must not tell anyone to refresh first.
    expect(err.message).toMatch(/while it is running|WHILE this call waits/);
    expect(err.message).toMatch(/refreshing beforehand does not help/);
    expect(err.message).not.toMatch(/refresh[^.]*and retry/i);
  });

  it('currentApiKey() is undefined before the first capture', () => {
    const { transport } = stubTransport([]);
    expect(new AllTrailsClient({ transport }).currentApiKey()).toBeUndefined();
  });
});

describe('AllTrailsClient — bridge requests', () => {
  it('routes requests through the bridge with the protocol headers and no Cookie', async () => {
    const { transport, fetch } = stubTransport([{ status: 200, body: '{"ok":true}' }]);
    const client = new AllTrailsClient({ transport });
    const result = await client.request<{ ok: boolean }>('GET', '/api/alltrails/v3/trails/1');

    expect(result).toEqual({ ok: true });
    const init = fetch.mock.calls[0][0] as {
      method: string;
      path: string;
      headers: Record<string, string>;
      body?: string;
    };
    expect(init.method).toBe('GET');
    expect(init.path).toBe('/api/alltrails/v3/trails/1');
    expect(init.headers['x-at-key']).toBe(CAPTURED_KEY);
    expect(init.headers['x-at-caller']).toBe('Mugen');
    expect(init.headers['x-language-locale']).toBe('en-US');
    expect(init.headers['Accept']).toBe('application/json');
    // The browser owns Cookie / User-Agent / Origin — never set by the client.
    expect(init.headers['Cookie']).toBeUndefined();
    expect(init.headers['User-Agent']).toBeUndefined();
    expect(init.headers['Content-Type']).toBeUndefined();
    expect(init.body).toBeUndefined();
  });

  it('serializes a JSON body + Content-Type on POST', async () => {
    const { transport, fetch } = stubTransport([{ status: 200 }]);
    const client = new AllTrailsClient({ transport });
    await client.request('POST', '/api/alltrails/v2/trails/1/reviews/search', { limit: 5 });
    const init = fetch.mock.calls[0][0] as { headers: Record<string, string>; body?: string };
    expect(init.body).toBe(JSON.stringify({ limit: 5 }));
    expect(init.headers['Content-Type']).toBe('application/json');
    // No opt-in → no retryOnTimeout: a POST is not re-sent after a transport
    // timeout unless the caller declares it a read.
    expect(init).not.toHaveProperty('retryOnTimeout');
  });

  it('passes retryOnTimeout through to the bridge when a read-only POST opts in', async () => {
    const { transport, fetch } = stubTransport([{ status: 200 }]);
    const client = new AllTrailsClient({ transport });
    await client.request('POST', '/api/alltrails/explore/v1/search', { limit: 5 }, { retryOnTimeout: true });
    const init = fetch.mock.calls[0][0] as { method: string; retryOnTimeout?: boolean };
    expect(init.method).toBe('POST');
    expect(init.retryOnTimeout).toBe(true);
  });

  it('parses an empty response body as null', async () => {
    const { transport } = stubTransport([{ status: 200, body: '' }]);
    const result = await new AllTrailsClient({ transport }).request('GET', '/api/alltrails/x');
    expect(result).toBeNull();
  });

  it('throws an actionable error when a 2xx body is not JSON (DataDome interstitial)', async () => {
    const { transport } = stubTransport([
      { status: 200, body: '<html><body>Please verify you are human</body></html>' },
    ]);
    const err = (await new AllTrailsClient({ transport })
      .request('GET', '/api/alltrails/x').catch((e: unknown) => e)) as Error;
    expect(err.message).toContain('non-JSON for GET /api/alltrails/x');
    expect(err.message).toContain('DataDome');
    expect(err.message).toContain('<html><body>Please verify');
  });

  it('throws with a signed-in-tab hint on a persistent 403', async () => {
    const { transport } = stubTransport([{ status: 403 }]);
    const err = (await new AllTrailsClient({ transport })
      .request('GET', '/api/alltrails/x').catch((e: unknown) => e)) as Error;
    expect(err.message).toContain('AllTrails API error: 403');
    expect(err.message).toContain('signed into alltrails.com');
  });

  it('throws a generic error (no sign-in hint) on a 500', async () => {
    const { transport } = stubTransport([{ status: 500 }]);
    const err = (await new AllTrailsClient({ transport })
      .request('GET', '/api/alltrails/x').catch((e: unknown) => e)) as Error;
    expect(err.message).toContain('AllTrails API error: 500');
    expect(err.message).not.toContain('signed into');
  });

  it('waits 2s and replays once on 429', async () => {
    vi.useFakeTimers();
    try {
      const { transport, fetch } = stubTransport([{ status: 429 }, { status: 200, body: '{"ok":true}' }]);
      const promise = new AllTrailsClient({ transport }).request('GET', '/api/alltrails/x');
      await vi.advanceTimersByTimeAsync(2000);
      expect(await promise).toEqual({ ok: true });
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('throws "Rate limited" on a second 429', async () => {
    vi.useFakeTimers();
    try {
      const { transport } = stubTransport([{ status: 429 }, { status: 429 }]);
      const promise = new AllTrailsClient({ transport }).request('GET', '/api/alltrails/x');
      promise.catch(() => {});
      await vi.advanceTimersByTimeAsync(2000);
      await expect(promise).rejects.toThrow('Rate limited');
    } finally {
      vi.useRealTimers();
    }
  });

  it('surfaces the bridge-down hint when the extension is unreachable', async () => {
    const down = new FetchproxyBridgeDownError({
      originalError: 'content_script_unreachable',
      op: 'fetch',
      role: 'host',
      port: 37_149,
    });
    const { transport } = stubTransport([down]);
    const err = (await new AllTrailsClient({ transport })
      .request('GET', '/api/alltrails/x').catch((e: unknown) => e)) as Error;
    expect(err.message).toContain('AllTrails bridge');
    // The typed error's remediation hint must survive verbatim.
    expect(err.message).toContain(down.hint);
    expect(err.message).toContain("ContextMint Bridge's service worker is not responding");
  });

  it('wraps an untyped bridge error without a hint', async () => {
    const { transport } = stubTransport([new Error('weird wire failure')]);
    await expect(new AllTrailsClient({ transport }).request('GET', '/api/alltrails/x')).rejects.toThrow(
      /AllTrails bridge.*weird wire failure/,
    );
  });

  it('starts the transport exactly once before the first verb (listen() must precede fetch)', async () => {
    const { transport, fetch, start } = stubTransport([
      { status: 200, body: '{}' },
      { status: 200, body: '{}' },
    ]);
    const client = new AllTrailsClient({ transport });
    await client.request('GET', '/api/alltrails/a');
    await client.request('GET', '/api/alltrails/b');
    expect(start).toHaveBeenCalledTimes(1);
    expect(start.mock.invocationCallOrder[0]).toBeLessThan(fetch.mock.invocationCallOrder[0]);
  });

  it('retries start() on the next request after a failed start', async () => {
    const start = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('identity dir unwritable'))
      .mockResolvedValue(undefined);
    const fetch = vi.fn(async () => ({ status: 200, body: '{"ok":1}', url: 'u' }));
    const captureRequestHeader = vi.fn(async () => CAPTURED_KEY);
    const transport = { start, fetch, server: { captureRequestHeader } } as unknown as FetchproxyTransport;
    const client = new AllTrailsClient({ transport });
    await expect(client.request('GET', '/api/alltrails/x')).rejects.toThrow(/identity dir unwritable/);
    expect(await client.request('GET', '/api/alltrails/x')).toEqual({ ok: 1 });
    expect(start).toHaveBeenCalledTimes(2);
  });

  it('creates the real transport lazily exactly once', async () => {
    const client = new AllTrailsClient();
    const first = client.bridge();
    expect(client.bridge()).toBe(first);
    expect(typeof first.fetch).toBe('function');
  });
});

describe('ALLTRAILS_DEBUG_LOG', () => {
  let errSpy: { mock: { calls: unknown[][] } };
  beforeEach(() => {
    process.env.ALLTRAILS_DEBUG_LOG = '1';
    errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  it('logs requests and responses', async () => {
    const { transport } = stubTransport([{ status: 200, body: '{"ok":true}' }]);
    await new AllTrailsClient({ transport }).request('POST', '/api/alltrails/v2/trails/1/reviews/search', {
      limit: 3,
    });
    const dbg = errSpy.mock.calls.map((c) => String(c[0])).filter((l) => l.startsWith('[alltrails-debug]'));
    expect(dbg.some((l) => l.includes('→ POST') && l.includes('via bridge'))).toBe(true);
    expect(dbg.some((l) => l.includes('"limit":3'))).toBe(true);
    expect(dbg.some((l) => l.includes('← 200'))).toBe(true);
    expect(dbg.some((l) => l.includes('response body: 11 bytes'))).toBe(true);
  });

  it('never logs response body content — only its byte length (profile/feeds carry PII)', async () => {
    const pii = '{"user":{"email":"hiker@example.test","first_name":"Pat"}}';
    const { transport } = stubTransport([{ status: 200, body: pii }]);
    await new AllTrailsClient({ transport }).request('GET', '/api/alltrails/me');
    const all = errSpy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(all).not.toContain('hiker@example.test');
    expect(all).not.toContain('Pat');
    expect(all).toContain(`response body: ${Buffer.byteLength(pii)} bytes`);
  });

  it('logs only a bounded, redacted prefix of the request body', async () => {
    const { transport } = stubTransport([{ status: 200, body: '{}' }]);
    const body = { query: 'x'.repeat(500), token: 'Bearer abcdefghijklmnopqrstuvwxyz0123456789' };
    await new AllTrailsClient({ transport }).request('POST', '/api/alltrails/x', body);
    const line = errSpy.mock.calls.map((c) => String(c[0])).find((l) => l.includes('  body:'));
    expect(line).toBeDefined();
    expect(line).toContain(`${Buffer.byteLength(JSON.stringify(body))} bytes`);
    expect(line!.length).toBeLessThan(300);
    expect(line).not.toContain('x'.repeat(250));
  });

  it('redacts secrets in the request-body prefix', async () => {
    const { transport } = stubTransport([{ status: 200, body: '{}' }]);
    await new AllTrailsClient({ transport }).request('POST', '/api/alltrails/x', {
      auth: 'Bearer abcdefghijklmnopqrstuvwxyz0123456789',
    });
    const all = errSpy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(all).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789');
  });

  it('redacts a secret that straddles the prefix boundary', async () => {
    // JSON.stringify gives `{"filler":"<165>","password":"` = 190 chars, so the
    // password value starts inside the 200-char window and ends outside it.
    // Truncating before redacting would leave an unterminated `"password":"…`
    // that the JSON-secret pattern can't match, leaking the in-window prefix.
    const secret = 'STRADDLE-SECRET-0123456789abcdefghijklmnopqrstuvwxyz';
    const { transport } = stubTransport([{ status: 200, body: '{}' }]);
    await new AllTrailsClient({ transport }).request('POST', '/api/alltrails/x', {
      filler: 'f'.repeat(165),
      password: secret,
    });
    const all = errSpy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(all).not.toContain('STRADDLE');
    expect(all).toContain('"password":"[REDACTED]');
  });

  it('logs <none> for a bodyless request', async () => {
    const { transport } = stubTransport([{ status: 200 }]);
    await new AllTrailsClient({ transport }).request('GET', '/api/alltrails/x');
    expect(errSpy.mock.calls.some((c) => String(c[0]).includes('body: <none>'))).toBe(true);
  });

  it('marks a replayed request with (retry)', async () => {
    vi.useFakeTimers();
    try {
      const { transport } = stubTransport([{ status: 429 }, { status: 200 }]);
      const promise = new AllTrailsClient({ transport }).request('GET', '/api/alltrails/x');
      await vi.advanceTimersByTimeAsync(2000);
      await promise;
      expect(errSpy.mock.calls.some((c) => String(c[0]).includes('(retry)'))).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('logs <empty> when the response body is genuinely empty', async () => {
    const { transport } = stubTransport([{ status: 200, body: '' }]);
    await new AllTrailsClient({ transport }).request('GET', '/api/alltrails/x');
    expect(errSpy.mock.calls.some((c) => String(c[0]) === '[alltrails-debug] response body: <empty>')).toBe(true);
  });
});
