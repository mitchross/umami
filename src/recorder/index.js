import { addCustomEvent, record } from 'rrweb';

(window => {
  const { document } = window;
  const { currentScript } = document;

  const globalConfig = window.umamiConfig || {};
  if (!currentScript && !globalConfig.websiteId) return;

  const _data = 'data-';
  const attr = currentScript ? currentScript.getAttribute.bind(currentScript) : () => null;
  const toCamelCase = str => str.replace(/-([a-z])/g, g => g[1].toUpperCase());
  const config = value => {
    const fromAttr = attr(`${_data}${value}`);
    if (fromAttr != null) return fromAttr;

    const fromGlobal = globalConfig[toCamelCase(value)];
    if (fromGlobal == null || typeof fromGlobal === 'function') return null;
    return Array.isArray(fromGlobal) ? fromGlobal.join(',') : String(fromGlobal);
  };

  const website = config('website-id');
  const hostUrl = config('host-url');

  if (!website) return;

  const host =
    hostUrl ||
    '__COLLECT_API_HOST__' ||
    (currentScript ? currentScript.src.split('/').slice(0, -1).join('/') : '');

  if (!currentScript && !host) return;

  const hostBase = host.replace(/\/$/, '');
  const endpoint = `${hostBase}/api/record`;
  const configEndpoint =
    website === 'auto'
      ? `${hostBase}/api/websites/auto/recorder?hostname=${encodeURIComponent(location.hostname)}`
      : `${hostBase}/api/websites/${website}/recorder`;

  const REPLAY_FLUSH_EVENT_COUNT = 100;
  const REPLAY_FLUSH_INTERVAL = 2000;
  const REPLAY_MAX_PAYLOAD_SIZE = 500000;
  const REPLAY_FRAGMENT_TYPE = 'umami:rrweb-event-fragment';
  const REPLAY_FRAGMENT_TOTAL_PLACEHOLDER = 999999999;
  const RRWEB_EVENT_TYPE = {
    FullSnapshot: 2,
    Meta: 4,
  };
  const REPLAY_HUMAN_INPUT_TAG = 'umami:human-input';
  const REPLAY_HUMAN_INPUT_EVENTS = [
    'scroll',
    'wheel',
    'pointerdown',
    'mousedown',
    'click',
    'keydown',
    'touchstart',
  ];
  const REPLAY_HELD_MAX_EVENTS = 2000;
  const REPLAY_STORAGE_KEY = `umami.replay.${website}`;
  const REPLAY_STORAGE_MAX_CHARS = 4000000;
  // Browsers fail keepalive fetches once a page has 64KB of them in flight.
  const KEEPALIVE_BUDGET = 60000;
  const HEATMAP_FLUSH_EVENT_COUNT = 20;
  const HEATMAP_FLUSH_INTERVAL = 5000;

  let replayEnabled = false;
  let heatmapEnabled = false;
  let sampleRate = 0.15;
  let heatmapSampleRate = 0.15;
  let maskLevel = 'moderate';
  let maxDuration = 300000;
  let blockSelector = '';

  let replayBuffer = [];
  let heatmapBuffer = [];
  let replayStopFn = null;
  let replayFlushTimer = null;
  let heatmapFlushTimer = null;
  let replayStartTime = null;
  let replayLastChunkIndex = 0;
  let replayStopped = false;
  let heatmapStarted = false;
  let replayHumanInputSeen = false;
  let replayHeldEvents = [];
  const replayPending = new Map();
  let replayPendingSize = 0;
  const replayStoredIds = new Set();
  let replayStoreCleanup = null;
  let keepaliveBytes = 0;

  const getSessionCache = () => window.umami?.getSession?.()?.cache;

  const getVisitId = () => {
    try {
      const claims = getSessionCache().split('.')[1].replace(/-/g, '+').replace(/_/g, '/');

      return JSON.parse(atob(claims)).visitId || null;
    } catch {
      return null;
    }
  };

  const readReplayStore = () => {
    try {
      return JSON.parse(sessionStorage.getItem(REPLAY_STORAGE_KEY)) || {};
    } catch {
      return {};
    }
  };

  const writeReplayStore = store => {
    try {
      sessionStorage.setItem(REPLAY_STORAGE_KEY, JSON.stringify(store));
      return true;
    } catch {
      return false;
    }
  };

  const getPayloadBody = (type, payload) =>
    JSON.stringify({
      type,
      payload: {
        website,
        ...payload,
      },
    });

  const getPayloadSize = body => {
    try {
      return new Blob([body]).size;
    } catch {
      return body.length;
    }
  };

  const getReplayPayloadSize = (events, timestamp) =>
    getPayloadSize(getPayloadBody('record', { events, timestamp }));

  const isReplayPayloadTooLarge = (events, timestamp) =>
    getReplayPayloadSize(events, timestamp) > REPLAY_MAX_PAYLOAD_SIZE;

  const getReplayChunkIndex = () => {
    const timestamp = Math.floor(Date.now() / 1000);
    const chunkIndex = Math.max(timestamp, replayLastChunkIndex + 1);

    replayLastChunkIndex = chunkIndex;

    return chunkIndex;
  };

  const createReplayFragment = (id, index, total, timestamp, value) => ({
    type: REPLAY_FRAGMENT_TYPE,
    timestamp,
    data: {
      id,
      index,
      total,
      value,
    },
  });

  const getReplayEventTimestamp = event => {
    const timestamp = Number(event?.timestamp);

    return Number.isFinite(timestamp) ? timestamp : Date.now();
  };

  const getReplayFragmentId = () =>
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

  const isReplayFullSnapshot = event => event?.type === RRWEB_EVENT_TYPE.FullSnapshot;

  const sendPayload = (type, payload, useKeepalive = false) => {
    const cache = getSessionCache();

    if (!cache) return null;

    const body = getPayloadBody(type, payload);
    const size = getPayloadSize(body);
    const keepalive = useKeepalive && keepaliveBytes + size <= KEEPALIVE_BUDGET;

    if (keepalive) keepaliveBytes += size;

    const request = fetch(endpoint, {
      keepalive,
      method: 'POST',
      body,
      headers: {
        'Content-Type': 'application/json',
        'x-umami-cache': cache,
      },
      credentials: 'omit',
      // 5xx and network errors count as unanswered so stored chunks are kept for a retry.
    }).then(
      response => response.status < 500,
      () => false,
    );

    request.then(() => {
      if (keepalive) keepaliveBytes -= size;
    });

    return { keepalive, request, size };
  };

  // Drop answered chunks from storage in one write per batch of answers.
  const removeStoredChunk = id => {
    if (!replayStoredIds.delete(id) || replayStoreCleanup) return;

    replayStoreCleanup = setTimeout(() => {
      replayStoreCleanup = null;
      const store = readReplayStore();

      if (store.chunks?.length) {
        writeReplayStore({ ...store, chunks: store.chunks.filter(c => replayStoredIds.has(c.id)) });
      }
    });
  };

  const getChunkSize = chunk => chunk.size || JSON.stringify(chunk.events).length;

  const sendReplayChunk = (events, timestamp, useKeepalive = false, id = getReplayFragmentId()) => {
    replayLastChunkIndex = Math.max(replayLastChunkIndex, timestamp);

    const sent = sendPayload('record', { events, timestamp }, useKeepalive);

    if (!sent || sent.keepalive) return;

    // Keep the chunk until the server answers so persistReplay() can save it if navigation aborts it.
    replayPending.set(id, { id, timestamp, events, size: sent.size });
    replayPendingSize += sent.size;

    // Uploads that never answer must not grow memory without bound; drop the oldest.
    for (const [oldId, old] of replayPending) {
      if (replayPendingSize <= REPLAY_STORAGE_MAX_CHARS || oldId === id) break;
      replayPending.delete(oldId);
      replayPendingSize -= old.size;
    }

    sent.request.then(answered => {
      if (replayPending.delete(id)) replayPendingSize -= sent.size;
      if (answered) removeStoredChunk(id);
    });
  };

  // On page exit, save unanswered chunks for the next page of the same visit to resend.
  const persistReplay = () => {
    const visit = getVisitId();

    if (!visit) return;

    const store = readReplayStore();
    const sameVisit = store.visit === visit;
    // Merge with stored chunks: a later exit event (pagehide, then hidden) runs after aborts emptied replayPending.
    const unanswered = new Map(
      ((sameVisit && store.chunks) || [])
        .filter(chunk => replayStoredIds.has(chunk.id))
        .map(chunk => [chunk.id, chunk]),
    );
    const chunks = [];
    let chars = 0;

    for (const [id, chunk] of replayPending) unanswered.set(id, chunk);

    // Skip what does not fit rather than stopping, so the small human-input chunk is kept.
    for (const chunk of unanswered.values()) {
      const size = getChunkSize(chunk);

      if (chars + size > REPLAY_STORAGE_MAX_CHARS) continue;
      chars += size;
      chunks.push(chunk);
    }

    const next = {
      visit,
      human: replayHumanInputSeen || (sameVisit && store.human === true),
      last: Math.max(replayLastChunkIndex, (sameVisit && store.last) || 0),
    };

    // If storage is full, halve the stored size by dropping the largest chunks until it fits.
    const bySize = [...chunks].sort((a, b) => getChunkSize(a) - getChunkSize(b));

    while (!writeReplayStore({ ...next, chunks: chunks.filter(chunk => bySize.includes(chunk)) })) {
      if (!bySize.length) return;
      const limit = chars / 2;
      while (bySize.length && chars > limit) chars -= getChunkSize(bySize.pop());
    }

    replayStoredIds.clear();
    for (const chunk of bySize) replayStoredIds.add(chunk.id);
  };

  // Restore the visit's human-input flag and chunk counter, then resend chunks the last page lost.
  const restoreReplay = () => {
    const visit = getVisitId();
    const store = readReplayStore();

    if (!visit || store.visit !== visit) {
      if (store.visit) writeReplayStore({});
      return;
    }

    replayHumanInputSeen = store.human === true;
    replayLastChunkIndex = Math.max(replayLastChunkIndex, Number(store.last) || 0);
    // Stored chunks stay stored until the server answers them, so a failed resend is tried again.
    for (const chunk of store.chunks || []) replayStoredIds.add(chunk.id);

    (store.chunks || []).forEach(chunk => {
      sendReplayChunk(chunk.events, chunk.timestamp, false, chunk.id);
    });
  };

  const getReplayEventFragments = (event, chunkTimestamp) => {
    const value = JSON.stringify(event);
    const id = getReplayFragmentId();
    const eventTimestamp = getReplayEventTimestamp(event);
    const fragments = [];
    let start = 0;

    while (start < value.length) {
      let low = start + 1;
      let high = value.length;
      let end = start;

      while (low <= high) {
        const mid = Math.floor((low + high) / 2);
        const fragmentChunkTimestamp = chunkTimestamp + fragments.length;
        const fragment = createReplayFragment(
          id,
          fragments.length,
          REPLAY_FRAGMENT_TOTAL_PLACEHOLDER,
          eventTimestamp,
          value.slice(start, mid),
        );

        if (isReplayPayloadTooLarge([fragment], fragmentChunkTimestamp)) {
          high = mid - 1;
        } else {
          end = mid;
          low = mid + 1;
        }
      }

      if (end === start) {
        end = start + 1;
      }

      fragments.push(value.slice(start, end));
      start = end;
    }

    return fragments.map((fragment, index) =>
      createReplayFragment(id, index, fragments.length, eventTimestamp, fragment),
    );
  };

  const sendReplayEventFragments = (event, timestamp, useKeepalive = false) => {
    const fragments = getReplayEventFragments(event, timestamp);

    fragments.forEach((fragment, index) => {
      sendReplayChunk([fragment], timestamp + index, useKeepalive);
    });

    return fragments.length;
  };

  const sendReplayEvents = (events, timestamp, useKeepalive = false) => {
    let chunk = [];
    let chunkOffset = 0;

    for (const event of events) {
      const chunkTimestamp = timestamp + chunkOffset;

      if (isReplayFullSnapshot(event)) {
        if (chunk.length) {
          sendReplayChunk(chunk, chunkTimestamp, useKeepalive);
          chunk = [];
          chunkOffset += 1;
        }

        const snapshotTimestamp = timestamp + chunkOffset;

        if (isReplayPayloadTooLarge([event], snapshotTimestamp)) {
          chunkOffset += sendReplayEventFragments(event, snapshotTimestamp, useKeepalive);
        } else {
          sendReplayChunk([event], snapshotTimestamp, useKeepalive);
          chunkOffset += 1;
        }

        continue;
      }

      if (isReplayPayloadTooLarge([event], chunkTimestamp)) {
        if (chunk.length) {
          sendReplayChunk(chunk, chunkTimestamp, useKeepalive);
          chunk = [];
          chunkOffset += 1;
        }

        chunkOffset += sendReplayEventFragments(event, timestamp + chunkOffset, useKeepalive);
        continue;
      }

      const candidate = [...chunk, event];

      if (
        chunk.length >= REPLAY_FLUSH_EVENT_COUNT ||
        isReplayPayloadTooLarge(candidate, chunkTimestamp)
      ) {
        if (chunk.length) {
          sendReplayChunk(chunk, chunkTimestamp, useKeepalive);
          chunk = [];
          chunkOffset += 1;
        }
      }

      chunk.push(event);
    }

    if (chunk.length) {
      sendReplayChunk(chunk, timestamp + chunkOffset, useKeepalive);
    }
  };

  const flushReplay = (useKeepalive = false) => {
    if (!replayBuffer.length) return;

    const events = replayBuffer;
    replayBuffer = [];

    sendReplayEvents(events, getReplayChunkIndex(), useKeepalive);
  };

  const flushHeatmap = (useKeepalive = false) => {
    if (!heatmapBuffer.length) return;

    const events = heatmapBuffer;
    heatmapBuffer = [];

    sendPayload(
      'heatmap',
      {
        events,
        timestamp: Math.floor(Date.now() / 1000),
      },
      useKeepalive,
    );
  };

  const scheduleHeatmapFlush = () => {
    if (heatmapFlushTimer) clearTimeout(heatmapFlushTimer);
    heatmapFlushTimer = setTimeout(() => flushHeatmap(), HEATMAP_FLUSH_INTERVAL);
  };

  const queueHeatmapEvent = event => {
    heatmapBuffer.push({
      ...event,
      timestamp: Date.now(),
    });

    if (heatmapBuffer.length >= HEATMAP_FLUSH_EVENT_COUNT) {
      flushHeatmap();
      return;
    }

    scheduleHeatmapFlush();
  };

  const removeHumanInputListeners = () => {
    REPLAY_HUMAN_INPUT_EVENTS.forEach(type => {
      document.removeEventListener(type, onHumanInput, { capture: true });
    });
  };

  const stopReplay = () => {
    if (replayStopped) return;

    replayStopped = true;
    replayHeldEvents = [];
    removeHumanInputListeners();

    if (replayFlushTimer) clearInterval(replayFlushTimer);
    flushReplay();

    if (replayStopFn) {
      replayStopFn();
      replayStopFn = null;
    }
  };

  const getMaskConfig = level => {
    switch (level) {
      case 'strict':
        return {
          maskAllInputs: true,
          maskTextSelector: '*',
        };
      case 'minimal':
        return {
          maskAllInputs: false,
          maskInputOptions: { password: true },
        };
      default:
        return {
          maskAllInputs: true,
        };
    }
  };

  const shouldSample = value => {
    if (value >= 1) return true;
    if (value <= 0) return false;

    return Math.random() <= value;
  };

  const measureElementWidth = element => {
    if (!element) return 0;

    const rect = element.getBoundingClientRect?.();

    return Math.max(
      element.scrollWidth || 0,
      element.offsetWidth || 0,
      element.clientWidth || 0,
      rect?.width || 0,
    );
  };

  const measureElementHeight = element => {
    if (!element) return 0;

    const rect = element.getBoundingClientRect?.();

    return Math.max(
      element.scrollHeight || 0,
      element.offsetHeight || 0,
      element.clientHeight || 0,
      rect?.height || 0,
    );
  };

  const measureDocumentBounds = doc => {
    const body = doc?.body;

    if (!body) {
      return { width: 0, height: 0 };
    }

    let maxRight = 0;
    let maxBottom = 0;
    const walker = doc.createTreeWalker(body, NodeFilter.SHOW_ELEMENT);
    let node = walker.currentNode;

    while (node) {
      const rect = node.getBoundingClientRect?.();

      if (rect && (rect.width > 0 || rect.height > 0)) {
        maxRight = Math.max(maxRight, rect.right);
        maxBottom = Math.max(maxBottom, rect.bottom);
      }

      node = walker.nextNode();
    }

    return {
      width: Math.max(0, Math.round(maxRight)),
      height: Math.max(0, Math.round(maxBottom)),
    };
  };

  const createPageMetrics = () => {
    const computePageMetrics = ({ includeBounds = false } = {}) => {
      const scrollingElement = document.scrollingElement || document.documentElement;
      const firstChild = document.body?.firstElementChild;
      const bounds = includeBounds ? measureDocumentBounds(document) : null;
      const pageW = Math.max(
        bounds?.width || 0,
        measureElementWidth(scrollingElement),
        measureElementWidth(document.documentElement),
        measureElementWidth(document.body),
        measureElementWidth(firstChild),
      );
      const pageH = Math.max(
        bounds?.height || 0,
        measureElementHeight(scrollingElement),
        measureElementHeight(document.documentElement),
        measureElementHeight(document.body),
        measureElementHeight(firstChild),
      );
      const scrollLeft = scrollingElement?.scrollLeft || window.scrollX || 0;
      const scrollTop = scrollingElement?.scrollTop || window.scrollY || 0;

      return {
        pageW,
        pageH,
        scrollLeft,
        scrollTop,
      };
    };

    const computeScrollPct = () => {
      const { pageH, scrollTop } = computePageMetrics();
      const visible = scrollTop + window.innerHeight;

      return {
        pct: Math.max(0, Math.min(100, Math.round((visible / Math.max(1, pageH)) * 100))),
        pageH,
      };
    };

    return {
      computePageMetrics,
      computeScrollPct,
    };
  };

  // Before any human input, keep only events since the latest snapshot so a replay can still start from it.
  const holdReplayEvent = event => {
    if (event?.type === RRWEB_EVENT_TYPE.Meta) {
      replayHeldEvents = [event];
      return;
    }

    if (isReplayFullSnapshot(event)) {
      const last = replayHeldEvents[replayHeldEvents.length - 1];
      replayHeldEvents = last?.type === RRWEB_EVENT_TYPE.Meta ? [last, event] : [event];
      return;
    }

    replayHeldEvents.push(event);

    if (replayHeldEvents.length > REPLAY_HELD_MAX_EVENTS) {
      try {
        record.takeFullSnapshot(true);
      } catch {
        replayHeldEvents = [];
      }
    }
  };

  function onHumanInput(event) {
    if (!event?.isTrusted || replayHumanInputSeen || replayStopped) return;

    replayHumanInputSeen = true;
    replayStartTime = Date.now();
    removeHumanInputListeners();
    persistReplay();

    const held = replayHeldEvents;
    replayHeldEvents = [];

    if (held.length) {
      sendReplayEvents(held, getReplayChunkIndex());
    }

    try {
      addCustomEvent(REPLAY_HUMAN_INPUT_TAG, { type: event.type });
    } catch {
      // recording already stopped
    }

    flushReplay();
  }

  const beginReplayCapture = () => {
    replayStartTime = Date.now();

    if (!replayHumanInputSeen) {
      REPLAY_HUMAN_INPUT_EVENTS.forEach(type => {
        document.addEventListener(type, onHumanInput, { capture: true, passive: true });
      });
    }

    replayFlushTimer = setInterval(() => flushReplay(), REPLAY_FLUSH_INTERVAL);

    replayStopFn = record({
      emit(event) {
        if (replayStopped) return;

        if (!replayHumanInputSeen) {
          holdReplayEvent(event);
          return;
        }

        if (Date.now() - replayStartTime > maxDuration) {
          stopReplay();
          return;
        }

        if (isReplayFullSnapshot(event)) {
          flushReplay();
          sendReplayEvents([event], getReplayChunkIndex());
          return;
        }

        const timestamp = Math.floor(Date.now() / 1000);

        if (isReplayPayloadTooLarge([event], timestamp)) {
          if (replayBuffer.length) {
            const events = replayBuffer;
            replayBuffer = [];

            sendReplayEvents(events, getReplayChunkIndex());
          }

          sendReplayEvents([event], getReplayChunkIndex());
          return;
        }

        if (replayBuffer.length && isReplayPayloadTooLarge([...replayBuffer, event], timestamp)) {
          flushReplay();
        }

        replayBuffer.push(event);

        if (
          replayBuffer.length >= REPLAY_FLUSH_EVENT_COUNT ||
          isReplayPayloadTooLarge(replayBuffer, Math.floor(Date.now() / 1000))
        ) {
          flushReplay();
        }
      },
      ...getMaskConfig(maskLevel),
      inlineStylesheet: true,
      slimDOMOptions: {
        script: true,
        comment: true,
        headMetaDescKeywords: true,
        headMetaSocial: true,
        headMetaRobots: true,
        headMetaHttpEquiv: true,
        headMetaAuthorship: true,
        headMetaVerification: true,
      },
      recordCanvas: false,
      recordCrossOriginIframes: false,
      checkoutEveryNms: 30000,
      ...(blockSelector && { blockSelector }),
    });

    if (replayStopped && replayStopFn) {
      replayStopFn();
      replayStopFn = null;
    }
  };

  const beginHeatmapCapture = () => {
    if (heatmapStarted) return;

    heatmapStarted = true;

    const { computePageMetrics, computeScrollPct } = createPageMetrics();
    let scrollUrl = location.href;
    let maxScrollPct = 0;
    let lastFlushedScrollPct = 0;
    let scrollTimer = null;

    const flushScroll = () => {
      if (maxScrollPct <= 0 || maxScrollPct <= lastFlushedScrollPct) return;

      const { pageW, pageH } = computePageMetrics({ includeBounds: true });

      queueHeatmapEvent({
        type: 'scroll',
        url: scrollUrl,
        scrollPct: maxScrollPct,
        viewportW: window.innerWidth,
        viewportH: window.innerHeight,
        pageW,
        pageH,
      });

      lastFlushedScrollPct = maxScrollPct;
      maxScrollPct = 0;
    };

    const onClick = event => {
      if (!event.isTrusted || event.button !== 0) return;

      const {
        pageW: rawPageW,
        pageH: rawPageH,
        scrollLeft,
        scrollTop,
      } = computePageMetrics({
        includeBounds: true,
      });
      const pageX = Number.isFinite(event.pageX) ? event.pageX : event.clientX + scrollLeft;
      const pageY = Number.isFinite(event.pageY) ? event.pageY : event.clientY + scrollTop;
      const target = event.target;
      const targetRect =
        target && typeof target.getBoundingClientRect === 'function'
          ? target.getBoundingClientRect()
          : null;
      const targetRight = targetRect ? targetRect.right + scrollLeft : 0;
      const targetBottom = targetRect ? targetRect.bottom + scrollTop : 0;
      const pageW = Math.max(rawPageW, Math.ceil(pageX), Math.ceil(targetRight));
      const pageH = Math.max(rawPageH, Math.ceil(pageY), Math.ceil(targetBottom));

      queueHeatmapEvent({
        type: 'click',
        url: location.href,
        x: Math.round(event.clientX),
        y: Math.round(event.clientY),
        pageX: Math.round(pageX),
        pageY: Math.round(pageY),
        pageW,
        pageH,
        viewportW: window.innerWidth,
        viewportH: window.innerHeight,
      });
    };

    const onScroll = () => {
      if (scrollTimer) return;

      scrollTimer = setTimeout(() => {
        const { pct } = computeScrollPct();

        if (pct > maxScrollPct) {
          maxScrollPct = pct;
        }

        flushScroll();
        scrollTimer = null;
      }, 400);
    };

    const onUrlChange = () => {
      if (location.href === scrollUrl) return;

      flushScroll();
      scrollUrl = location.href;
      lastFlushedScrollPct = 0;

      if (replayStopFn && !replayStopped) {
        addCustomEvent('url-change', { url: scrollUrl });
      }
    };

    const hookHistory = method => {
      const original = history[method];

      history[method] = function (...args) {
        const result = original.apply(this, args);
        onUrlChange();
        return result;
      };
    };

    hookHistory('pushState');
    hookHistory('replaceState');
    window.addEventListener('popstate', onUrlChange);
    window.addEventListener('scroll', onScroll, { passive: true });
    document.addEventListener('click', onClick, { capture: true, passive: true });

    {
      const { pct } = computeScrollPct();

      if (pct > maxScrollPct) {
        maxScrollPct = pct;
      }

      flushScroll();
    }

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushScroll();
        flushHeatmap(true);
      }
    });

    window.addEventListener('beforeunload', () => {
      flushScroll();
      flushHeatmap(true);
    });
  };

  const waitForSession = (callback, attempts = 0) => {
    if (attempts > 50) return;

    if (getSessionCache()) {
      callback();
      return;
    }

    setTimeout(() => waitForSession(callback, attempts + 1), 100);
  };

  const startCaptures = () => {
    const shouldRecordReplay = replayEnabled && shouldSample(sampleRate);
    const shouldRecordHeatmap = heatmapEnabled && shouldSample(heatmapSampleRate);

    if (shouldRecordHeatmap) {
      beginHeatmapCapture();
    }

    // A visit that already showed human input records from the first event, and lost chunks go first.
    if (replayEnabled) {
      restoreReplay();
    }

    if (shouldRecordReplay) {
      beginReplayCapture();
    }

    if (!shouldRecordHeatmap && !shouldRecordReplay && !replayPending.size) {
      return;
    }

    const onPageExit = () => {
      flushReplay(true);
      if (replayEnabled) persistReplay();
    };

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        onPageExit();
      }
    });

    window.addEventListener('pagehide', onPageExit);
    window.addEventListener('beforeunload', onPageExit);
  };

  const bootstrap = async () => {
    try {
      const response = await fetch(configEndpoint, { credentials: 'omit' });

      if (!response.ok) return;

      const data = await response.json();

      if (!data?.enabled) return;

      replayEnabled = data.replayEnabled === true;
      heatmapEnabled = data.heatmapEnabled === true;

      if (typeof data.sampleRate === 'number') sampleRate = data.sampleRate;
      if (typeof data.heatmapSampleRate === 'number') heatmapSampleRate = data.heatmapSampleRate;
      if (typeof data.maskLevel === 'string') maskLevel = data.maskLevel;
      if (typeof data.maxDuration === 'number') maxDuration = data.maxDuration;
      if (typeof data.blockSelector === 'string') blockSelector = data.blockSelector;
    } catch {
      return;
    }

    if (!replayEnabled && !heatmapEnabled) {
      return;
    }

    if (document.readyState === 'complete') {
      waitForSession(startCaptures);
    } else {
      document.addEventListener('readystatechange', () => {
        if (document.readyState === 'complete') {
          waitForSession(startCaptures);
        }
      });
    }
  };

  bootstrap();
})(window);
