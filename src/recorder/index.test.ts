import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const rrweb = vi.hoisted(() => {
  const state: { emit: ((event: any) => void) | null } = { emit: null };
  const record: any = vi.fn((options: any) => {
    state.emit = options.emit;
    return vi.fn();
  });
  record.takeFullSnapshot = vi.fn();
  const addCustomEvent = vi.fn((tag: string, payload: unknown) =>
    state.emit?.({ type: 5, timestamp: Date.now(), data: { tag, payload } }),
  );

  return { state, record, addCustomEvent };
});

vi.mock('rrweb', () => ({ record: rrweb.record, addCustomEvent: rrweb.addCustomEvent }));

const meta = { type: 4, timestamp: 1, data: { href: 'https://example.com/', width: 1, height: 1 } };
const snapshot = { type: 2, timestamp: 2, data: { node: { id: 1 } } };
const mouseMove = { type: 3, timestamp: 3, data: { source: 1, positions: [{ x: 956, y: 419 }] } };

let listeners: Record<string, ((event: any) => void)[]>;
let uploads: any[][];
let requests: { timestamp: number; keepalive: boolean; events: any[] }[];
let cacheToken: string;
let maskLevel: string | undefined;
let hang: boolean;
let aborts: (() => void)[];
let failStatus: number | null;

const tokenFor = (visitId: string) => `h.${btoa(JSON.stringify({ visitId }))}.s`;
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const stored = () => JSON.parse(sessionStorage.getItem('umami.replay.website-1') || '{}');

function emit(event: any) {
  rrweb.state.emit?.({ ...event });
}

function fire(type: string, isTrusted = true) {
  for (const listener of listeners[type] ?? []) {
    listener({ type, isTrusted });
  }
}

async function startRecorder() {
  listeners = {};
  vi.resetModules();
  await import('./index.js');
  await vi.waitFor(() => expect(rrweb.record).toHaveBeenCalled());
}

describe('recorder human input gate', () => {
  beforeEach(() => {
    listeners = {};
    uploads = [];
    requests = [];
    cacheToken = 'token';
    maskLevel = undefined;
    hang = false;
    aborts = [];
    failStatus = null;
    sessionStorage.clear();
    rrweb.state.emit = null;
    rrweb.record.mockClear();
    rrweb.record.takeFullSnapshot.mockClear();
    rrweb.addCustomEvent.mockClear();

    const capture = (type: string, listener: any) => {
      listeners[type] = [...(listeners[type] ?? []), listener];
    };
    vi.spyOn(document, 'addEventListener').mockImplementation(capture as any);
    vi.spyOn(document, 'removeEventListener').mockImplementation((type: string, listener: any) => {
      listeners[type] = (listeners[type] ?? []).filter(fn => fn !== listener);
    });
    vi.spyOn(window, 'addEventListener').mockImplementation(capture as any);

    (window as any).umamiConfig = { websiteId: 'website-1', hostUrl: 'https://umami.test' };
    (window as any).umami = { getSession: () => ({ cache: cacheToken }) };

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (String(url).endsWith('/recorder')) {
          return new Response(
            JSON.stringify({
              enabled: true,
              replayEnabled: true,
              sampleRate: 1,
              ...(maskLevel ? { maskLevel } : {}),
            }),
          );
        }

        const { payload } = JSON.parse(String(init?.body));
        uploads.push(payload.events);
        requests.push({ ...payload, keepalive: !!init?.keepalive });
        // A hanging upload stands in for one the browser aborts when the page navigates away.
        if (failStatus) return new Response('{}', { status: failStatus });
        if (!hang) return new Response('{}');
        return new Promise<Response>((_, reject) =>
          aborts.push(() => reject(new TypeError('aborted'))),
        );
      }),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete (window as any).umamiConfig;
    delete (window as any).umami;
  });

  test('uploads nothing while the only activity is a fixed-pixel mouse move', async () => {
    await startRecorder();

    emit(meta);
    emit(snapshot);
    emit(mouseMove);
    emit(mouseMove);
    fire('pagehide');
    fire('beforeunload');

    expect(uploads).toEqual([]);
  });

  test('ignores untrusted input events', async () => {
    await startRecorder();

    emit(meta);
    emit(snapshot);
    fire('scroll', false);
    fire('click', false);
    fire('keydown', false);
    fire('pagehide');

    expect(uploads).toEqual([]);
  });

  test('flushes the held snapshot on the first real scroll, then records normally', async () => {
    await startRecorder();

    emit(meta);
    emit(snapshot);
    emit(mouseMove);
    fire('scroll');

    const sent = uploads.flat();
    expect(sent.map(event => event.type)).toEqual([4, 2, 3, 5]);
    expect(sent[3].data).toEqual({ tag: 'umami:human-input', payload: { type: 'scroll' } });

    emit({ type: 3, timestamp: 4, data: { source: 3, id: 1, x: 0, y: 300 } });
    fire('pagehide');

    expect(uploads.flat().at(-1).data.source).toBe(3);
    expect(listeners.scroll ?? []).toHaveLength(0);
  });

  test.each(['pointerdown', 'keydown', 'touchstart'])(
    'a trusted %s also starts upload',
    async type => {
      await startRecorder();

      emit(meta);
      emit(snapshot);
      fire(type);

      expect(uploads.flat().map(event => event.type)).toEqual([4, 2, 5]);
    },
  );

  test('keeps only events since the latest checkout while waiting', async () => {
    await startRecorder();

    emit(meta);
    emit(snapshot);
    emit(mouseMove);
    emit({ ...meta, timestamp: 30_001 });
    emit({ ...snapshot, timestamp: 30_002 });
    emit(mouseMove);
    fire('mousedown');

    const sent = uploads.flat();
    expect(sent.map(event => event.timestamp)).toEqual([30_001, 30_002, 3, expect.any(Number)]);
  });

  test('takes a fresh snapshot instead of growing the held buffer without bound', async () => {
    await startRecorder();

    emit(meta);
    emit(snapshot);
    for (let i = 0; i < 2001; i++) emit(mouseMove);

    expect(rrweb.record.takeFullSnapshot).toHaveBeenCalledWith(true);
  });

  test('splits a large held buffer into chunks the record API accepts', async () => {
    await startRecorder();

    emit(meta);
    emit(snapshot);
    for (let i = 0; i < 450; i++) emit(mouseMove);
    fire('scroll');

    expect(uploads.every(chunk => chunk.length <= 200)).toBe(true);
    expect(uploads.flat()).toHaveLength(453);
  });
  test('a link click that navigates away keeps the first page, and later pages skip the gate', async () => {
    cacheToken = tokenFor('visit-1');
    await startRecorder();

    emit(meta);
    emit(snapshot);
    hang = true;
    fire('mousedown');
    fire('pagehide');

    const page1 = requests.map(request => request.timestamp);
    expect(stored().chunks.map((chunk: any) => chunk.events.map((e: any) => e.type))).toEqual([
      [4],
      [2],
      [5],
    ]);

    // Next page load in the same tab and visit.
    hang = false;
    uploads = [];
    requests = [];
    await startRecorder();

    expect(uploads).toEqual([
      [meta],
      [snapshot],
      [
        expect.objectContaining({
          type: 5,
          data: expect.objectContaining({ tag: 'umami:human-input' }),
        }),
      ],
    ]);
    expect(requests.map(request => request.timestamp)).toEqual(page1);

    emit({ ...meta, timestamp: 10 });
    emit({ ...snapshot, timestamp: 11 });

    expect(uploads.map(chunk => chunk.map(event => event.type))).toEqual([[4], [2], [5], [4], [2]]);
    expect(listeners.mousedown ?? []).toHaveLength(0);

    const timestamps = requests.map(request => request.timestamp);
    expect(timestamps).toEqual([...timestamps].sort((a, b) => a - b));
    expect(new Set(timestamps).size).toBe(timestamps.length);
    expect(Math.min(...timestamps.slice(3))).toBeGreaterThan(Math.max(...page1));

    await settle();
    expect(stored().chunks).toEqual([]);
  });

  test('discards stored chunks and keeps the gate when the visit changed', async () => {
    cacheToken = tokenFor('visit-1');
    await startRecorder();

    emit(meta);
    emit(snapshot);
    hang = true;
    fire('mousedown');
    fire('pagehide');

    hang = false;
    uploads = [];
    cacheToken = tokenFor('visit-2');
    await startRecorder();

    emit(meta);
    emit(snapshot);
    fire('pagehide');

    expect(uploads).toEqual([]);
    expect(stored().chunks ?? []).toEqual([]);
  });

  test('a visit with no human input stays gated on the next page', async () => {
    cacheToken = tokenFor('visit-1');
    await startRecorder();

    emit(meta);
    emit(snapshot);
    fire('pagehide');

    await startRecorder();
    emit(meta);
    emit(snapshot);
    fire('pagehide');

    expect(uploads).toEqual([]);
  });

  test('does not store chunks the server already answered', async () => {
    cacheToken = tokenFor('visit-1');
    await startRecorder();

    emit(meta);
    emit(snapshot);
    fire('mousedown');
    await settle();
    fire('pagehide');

    expect(stored()).toMatchObject({ visit: 'visit-1', human: true, chunks: [] });

    uploads = [];
    await startRecorder();
    expect(uploads).toEqual([]);
  });

  test('keeps exit uploads within the keepalive budget and stores the rest', async () => {
    cacheToken = tokenFor('visit-1');
    await startRecorder();

    emit(meta);
    emit(snapshot);
    fire('scroll');
    await settle();

    const filler = (i: number) => ({
      type: 3,
      timestamp: 100 + i,
      data: { source: 3, x: 'x'.repeat(400) },
    });
    hang = true;
    for (let i = 0; i < 90; i++) emit(filler(i));
    fire('beforeunload');
    for (let i = 90; i < 140; i++) emit(filler(i));
    fire('pagehide');

    const exits = requests.slice(-2);
    expect(exits.map(request => request.keepalive)).toEqual([true, false]);
    expect(stored().chunks).toHaveLength(1);
    expect(stored().chunks[0].timestamp).toBe(exits[1].timestamp);
  });
  test('keeps stored chunks when the aborts land before a later hidden event', async () => {
    cacheToken = tokenFor('visit-1');
    await startRecorder();

    emit(meta);
    emit(snapshot);
    hang = true;
    fire('mousedown');
    fire('pagehide');
    // Chrome order on navigation: pagehide, then in-flight fetches reject, then visibilitychange.
    for (const abort of aborts) abort();
    await settle();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    fire('visibilitychange');

    expect(stored().chunks).toHaveLength(3);
  });
  test('a resend that fails stays stored and is tried again on the next page', async () => {
    cacheToken = tokenFor('visit-1');
    await startRecorder();

    emit(meta);
    emit(snapshot);
    hang = true;
    fire('mousedown');
    fire('pagehide');
    for (const abort of aborts) abort();

    // Page 2 resends, but the network fails while the page is still open.
    aborts = [];
    await startRecorder();
    for (const abort of aborts) abort();
    await settle();
    expect(stored().chunks).toHaveLength(3);

    hang = false;
    uploads = [];
    await startRecorder();
    expect(uploads.map(chunk => chunk.map(event => event.type))).toEqual([[4], [2], [5]]);
    await settle();
    expect(stored().chunks).toEqual([]);
  });

  test('keeps the human-input chunk when the held events are too big to store', async () => {
    cacheToken = tokenFor('visit-1');
    await startRecorder();

    emit(meta);
    emit(snapshot);
    const text = 'x'.repeat(100_000);
    for (let i = 0; i < 41; i++) emit({ type: 3, timestamp: 10 + i, data: { source: 0, text } });
    hang = true;
    fire('mousedown');
    fire('pagehide');

    const chunks = stored().chunks;
    expect(JSON.stringify(chunks).length).toBeLessThan(4_200_000);
    expect(chunks.at(-1).events[0].data.tag).toBe('umami:human-input');
  });
  test('a 5xx answer keeps the stored chunk for the next page', async () => {
    cacheToken = tokenFor('visit-1');
    await startRecorder();

    emit(meta);
    emit(snapshot);
    hang = true;
    fire('mousedown');
    fire('pagehide');

    hang = false;
    failStatus = 500;
    await startRecorder();
    await settle();

    expect(stored().chunks).toHaveLength(3);
  });

  test('drops the largest chunks first when storage is full', async () => {
    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (value.length > 100_000) throw new DOMException('full', 'QuotaExceededError');
      setItem.call(this, key, value);
    });
    cacheToken = tokenFor('visit-1');
    await startRecorder();

    emit(meta);
    emit(snapshot);
    const text = 'x'.repeat(30_000);
    for (let i = 0; i < 4; i++) emit({ type: 3, timestamp: 10 + i, data: { source: 0, text } });
    hang = true;
    fire('mousedown');
    fire('pagehide');

    expect(stored().chunks.map((chunk: any) => chunk.events.map((e: any) => e.type))).toEqual([
      [4],
      [2],
      [5],
    ]);
  });

  test('passes password-only input masking for minimal maskLevel', async () => {
    maskLevel = 'minimal';
    await startRecorder();

    expect(rrweb.record).toHaveBeenCalledWith(
      expect.objectContaining({
        maskAllInputs: false,
        maskInputOptions: { password: true },
      }),
    );

    rrweb.record.mockClear();
    maskLevel = 'moderate';
    await startRecorder();
    expect(rrweb.record).toHaveBeenCalledWith(expect.objectContaining({ maskAllInputs: true }));

    rrweb.record.mockClear();
    maskLevel = 'strict';
    await startRecorder();
    expect(rrweb.record).toHaveBeenCalledWith(
      expect.objectContaining({ maskAllInputs: true, maskTextSelector: '*' }),
    );
  });
});
