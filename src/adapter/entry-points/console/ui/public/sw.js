const SHELL_CACHE = 'console-shell-v1';
const IMAGE_CACHE = 'console-image-v1';
const IMAGE_PINS_CACHE = 'console-image-pins-v1';

const createCacheOpener = (cacheName) => {
  let cachePromise;
  return () => {
    if (cachePromise === undefined) {
      const openingPromise = caches.open(cacheName);
      cachePromise = openingPromise.catch((cause) => {
        cachePromise = undefined;
        throw cause;
      });
    }
    return cachePromise;
  };
};

const openImageCache = createCacheOpener(IMAGE_CACHE);
const openImagePinsCache = createCacheOpener(IMAGE_PINS_CACHE);

const VIDEO_RANGE_CACHE = 'console-video-range-v1';
const VIDEO_RANGE_CHUNK_SIZE = 256 * 1024;
const VIDEO_RANGE_CHUNK_PATH = '/__console-video-range';
const VIDEO_RANGE_CHUNK_KEY_PARAMETER = 'cacheKey';
const VIDEO_RANGE_CHUNK_START_PARAMETER = 'start';
const videoRangeConversionPromises = new Map();
const MAX_UNPROTECTED_IMAGE_ENTRIES = 300;
const IMAGE_CACHE_SNAPSHOT_REFRESH_PUTS = 100;
const ANONYMOUS_CLIENT_ID = 'anonymous-client';
const IMAGE_PROTECT_MESSAGE_TYPE = 'console-image-protect';
const CONSOLE_PREFETCH_ID_HEADER = 'x-console-prefetch-id';
const CONSOLE_PREFETCH_ABORT_MESSAGE_TYPE = 'abort-console-prefetch';
const PRESERVED_CACHES = [
  SHELL_CACHE,
  'console-list-v1',
  'console-api-v1',
  IMAGE_CACHE,
  VIDEO_RANGE_CACHE,
  IMAGE_PINS_CACHE,
];
const RETIRED_AIRPLANE_CACHE = 'tdpm-airplane-v1';
const SHELL_DOCUMENT_URL = '/';
const CONSOLE_TOKEN_QUERY_PARAMETER = 'k';
const NAVIGATION_NETWORK_TIMEOUT_MS = 1500;
const CACHED_SHELL_REFRESH_RESPONSE_BUDGET_MS = 50;
const IMAGE_NETWORK_TIMEOUT_MS = 20000;
const isContentHashedAssetPathname = (pathname) =>
  /^\/assets\/[^/]+-[A-Za-z0-9_-]{8}\.[a-z0-9]+(?:\.[a-z0-9]+)*$/.test(
    pathname,
  );
const SHELL_BUNDLE_REFERENCE = /(?:src|href)="(\/assets\/[^"]+)"/g;

const RASTER_IMAGE_CONTENT_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
]);

const isRasterImageResponse = (response) => {
  const contentType = response.headers.get('content-type');
  return (
    contentType !== null &&
    RASTER_IMAGE_CONTENT_TYPES.has(
      contentType.split(';', 1)[0].trim().toLowerCase(),
    )
  );
};

const LEGACY_GITHUB_ASSETS_PATH =
  /^\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/assets\/[0-9]+\/[A-Za-z0-9_-]+$/;

const isImmutableImageUrl = (value) => {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  return (
    parsed.protocol === 'https:' &&
    ((parsed.hostname === 'github.com' &&
      (parsed.pathname.startsWith('/user-attachments/') ||
        LEGACY_GITHUB_ASSETS_PATH.test(parsed.pathname))) ||
      parsed.hostname === 'user-images.githubusercontent.com' ||
      parsed.hostname === 'private-user-images.githubusercontent.com')
  );
};

const isVideoResponse = (response) => {
  const contentType = response.headers.get('content-type');
  return (
    contentType !== null &&
    contentType.split(';', 1)[0].trim().toLowerCase().startsWith('video/')
  );
};

const isGithubusercontentImageUrl = (value) => {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  return (
    parsed.protocol === 'https:' &&
    parsed.hostname.endsWith('.githubusercontent.com')
  );
};

const repositoryFromItemUrl = (value) => {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (
    parsed === null ||
    parsed.protocol !== 'https:' ||
    parsed.hostname !== 'github.com'
  ) {
    return null;
  }
  const match = parsed.pathname.match(
    /^\/([^/]+)\/([^/]+)\/(?:issues|pull)\/\d+$/,
  );
  return match === null ? null : `${match[1]}/${match[2]}`;
};

const buildImageCacheKey = (imageUrl, itemUrl, endpointPath = '/api/img') => {
  if (
    imageUrl === null ||
    (!isImmutableImageUrl(imageUrl) && !isGithubusercontentImageUrl(imageUrl))
  ) {
    return null;
  }
  const repository = repositoryFromItemUrl(itemUrl);
  if (repository === null) return null;
  return new URL(
    `${endpointPath}?url=${encodeURIComponent(imageUrl)}&repo=${encodeURIComponent(repository)}`,
    self.location.origin,
  ).href;
};

const mediaCacheKeyOfRequest = (request) => {
  if (request.method !== 'GET') return null;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return null;
  }
  if (url.origin !== self.location.origin || url.pathname !== '/api/media') {
    return null;
  }
  return buildImageCacheKey(
    url.searchParams.get('url'),
    url.searchParams.get('itemUrl'),
    '/api/media',
  );
};

const resolveByteRange = (rangeHeader, total) => {
  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.split(',', 1)[0].trim());
  if (match === null || (match[1] === '' && match[2] === '')) return null;
  const start =
    match[1] === '' ? Math.max(0, total - Number(match[2])) : Number(match[1]);
  const end =
    match[1] === '' || match[2] === ''
      ? total - 1
      : Math.min(Number(match[2]), total - 1);
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start >= total ||
    start > end
  ) {
    return null;
  }
  return { start, end };
};

const videoRangeCacheKey = (cacheKey, start) =>
  `${self.location.origin}${VIDEO_RANGE_CHUNK_PATH}?${VIDEO_RANGE_CHUNK_KEY_PARAMETER}=${encodeURIComponent(cacheKey)}&${VIDEO_RANGE_CHUNK_START_PARAMETER}=${start}`;

const videoRangeChunkResponse = (body, contentType, total) =>
  new Response(body, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Content-Length': String(body.byteLength),
      'X-Console-Video-Size': String(total),
    },
  });

const storeVideoRangeChunks = async (cache, cacheKey, response) => {
  const contentType = response.headers.get('content-type') ?? 'video/mp4';
  const contentLength = Number(response.headers.get('content-length'));
  const totalSize =
    Number.isSafeInteger(contentLength) && contentLength > 0
      ? contentLength
      : null;
  const reader = response.body?.getReader();
  if (reader === undefined) {
    const body = await response.arrayBuffer();
    for (
      let start = 0;
      start < body.byteLength;
      start += VIDEO_RANGE_CHUNK_SIZE
    ) {
      await cache.put(
        videoRangeCacheKey(cacheKey, start),
        videoRangeChunkResponse(
          body.slice(start, start + VIDEO_RANGE_CHUNK_SIZE),
          contentType,
          totalSize ?? body.byteLength,
        ),
      );
    }
    return;
  }
  let total = 0;
  let start = 0;
  let pending = new Uint8Array(0);
  const writeChunk = async (body) => {
    await cache.put(
      videoRangeCacheKey(cacheKey, start),
      videoRangeChunkResponse(body, contentType, totalSize ?? 0),
    );
    start += body.byteLength;
  };
  while (true) {
    const next = await reader.read();
    if (next.done) break;
    total += next.value.byteLength;
    const body = new Uint8Array(pending.byteLength + next.value.byteLength);
    body.set(pending);
    body.set(next.value, pending.byteLength);
    pending = body;
    while (pending.byteLength >= VIDEO_RANGE_CHUNK_SIZE) {
      await writeChunk(pending.slice(0, VIDEO_RANGE_CHUNK_SIZE));
      pending = pending.slice(VIDEO_RANGE_CHUNK_SIZE);
    }
  }
  if (pending.byteLength > 0) await writeChunk(pending);
  if (totalSize !== null && total !== totalSize) {
    throw new Error(`Cached video size mismatch for ${cacheKey}`);
  }
};

const deleteStoredVideoRangeChunks = async (cache, cacheKey) => {
  for (
    let start = 0;
    await cache.delete(videoRangeCacheKey(cacheKey, start));
    start += VIDEO_RANGE_CHUNK_SIZE
  );
};

const ensureVideoRangeChunks = (cacheKey, response) => {
  const existing = videoRangeConversionPromises.get(cacheKey);
  if (existing !== undefined) return existing;
  const promise = caches
    .open(VIDEO_RANGE_CACHE)
    .then((cache) =>
      storeVideoRangeChunks(cache, cacheKey, response).catch(async (cause) => {
        await deleteStoredVideoRangeChunks(cache, cacheKey);
        throw cause;
      }),
    )
    .finally(() => videoRangeConversionPromises.delete(cacheKey));
  videoRangeConversionPromises.set(cacheKey, promise);
  return promise;
};

const readResponseByteRange = async (response, start, end) => {
  if (response.body === null) {
    return (await response.arrayBuffer()).slice(start, end + 1);
  }
  const reader = response.body.getReader();
  const chunks = [];
  let position = 0;
  let remaining = end - start + 1;
  try {
    while (remaining > 0) {
      const next = await reader.read();
      if (next.done) break;
      const chunkStart = Math.max(start - position, 0);
      const chunkEnd = Math.min(next.value.byteLength, end + 1 - position);
      if (chunkEnd > chunkStart) {
        chunks.push(next.value.slice(chunkStart, chunkEnd));
        remaining -= chunkEnd - chunkStart;
      }
      position += next.value.byteLength;
    }
  } finally {
    await reader.cancel();
  }
  const body = new Uint8Array(end - start + 1 - remaining);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
};

const answerMediaRangeFromCache = (event, request, rangeHeader, cacheKey) =>
  openImageCache().then(async (cache) => {
    const cached = await cache.match(cacheKey);
    if (cached === undefined || !isVideoResponse(cached)) {
      return fetchImageWithTimeout(request);
    }
    const rangeCache = await caches.open(VIDEO_RANGE_CACHE);
    const contentLength = Number(cached.headers.get('content-length'));
    const firstChunk = await rangeCache.match(videoRangeCacheKey(cacheKey, 0));
    const chunkTotal = Number(firstChunk?.headers.get('x-console-video-size'));
    const total =
      Number.isSafeInteger(chunkTotal) && chunkTotal > 0
        ? chunkTotal
        : Number.isSafeInteger(contentLength) && contentLength > 0
          ? contentLength
          : (await cached.clone().blob()).size;
    const range = resolveByteRange(rangeHeader, total);
    if (range === null) {
      return new Response(null, {
        status: 416,
        headers: { 'Content-Range': `bytes */${total}` },
      });
    }
    const rangeChunkStart =
      Math.floor(range.start / VIDEO_RANGE_CHUNK_SIZE) * VIDEO_RANGE_CHUNK_SIZE;
    const rangeChunk = await rangeCache.match(
      videoRangeCacheKey(cacheKey, rangeChunkStart),
    );
    if (rangeChunk === undefined) {
      event.waitUntil(
        ensureVideoRangeChunks(cacheKey, cached.clone()).catch((cause) => {
          console.warn('Failed to store cached video ranges:', cause);
        }),
      );
    }
    const responseEnd = Math.min(
      range.end,
      rangeChunkStart + VIDEO_RANGE_CHUNK_SIZE - 1,
    );
    const body =
      rangeChunk === undefined
        ? await readResponseByteRange(cached, range.start, responseEnd)
        : await rangeChunk
            .arrayBuffer()
            .then((value) =>
              value.slice(
                range.start - rangeChunkStart,
                responseEnd - rangeChunkStart + 1,
              ),
            );
    return new Response(body, {
      status: 206,
      headers: {
        'Content-Type': cached.headers.get('content-type') ?? 'video/mp4',
        'Content-Length': String(responseEnd - range.start + 1),
        'Content-Range': `bytes ${range.start}-${responseEnd}/${total}`,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'private, max-age=300',
      },
    });
  });

const answerMediaFromCacheOrNetwork = (event, cacheKey) => {
  return openImageCache().then(async (cache) => {
    const cached = await cache.match(cacheKey);
    if (cached !== undefined && isVideoResponse(cached)) {
      return cached;
    }
    const response = await fetchImageWithTimeout(event.request);
    if (response.ok && isVideoResponse(response)) {
      const wholeVideo = response.clone();
      const videoRanges = response.clone();
      const storePromise = cache.put(cacheKey, wholeVideo);
      event.waitUntil(
        storePromise
          .then(() => trimImageCache(cache, cacheKey))
          .catch((cause) => {
            console.warn('Failed to store cached video:', cause);
          }),
      );
      event.waitUntil(
        storePromise
          .then(() => ensureVideoRangeChunks(cacheKey, videoRanges))
          .catch((cause) => {
            console.warn('Failed to store cached video ranges:', cause);
          }),
      );
    }
    return response;
  });
};

const deleteVideoRangeChunks = async (cacheKey) => {
  await Promise.allSettled([videoRangeConversionPromises.get(cacheKey)]);
  await deleteStoredVideoRangeChunks(
    await caches.open(VIDEO_RANGE_CACHE),
    cacheKey,
  );
};

const buildImageCacheKeyFromProxyUrl = (proxyUrl) => {
  let parsed;
  try {
    parsed = new URL(proxyUrl, self.location.origin);
  } catch {
    return null;
  }
  return buildImageCacheKey(
    parsed.searchParams.get('url'),
    parsed.searchParams.get('itemUrl'),
    parsed.pathname === '/api/media' ? '/api/media' : '/api/img',
  );
};

const IMAGE_PIN_CLIENT_SEPARATOR = '&pinClient=';

const buildImagePinUrl = (clientId, imageKey) =>
  clientId === ANONYMOUS_CLIENT_ID
    ? imageKey
    : `${imageKey}${IMAGE_PIN_CLIENT_SEPARATOR}${encodeURIComponent(clientId)}`;

const parseImagePinRequest = (request) => {
  const separatorIndex = request.url.lastIndexOf(IMAGE_PIN_CLIENT_SEPARATOR);
  if (separatorIndex === -1) {
    return {
      request,
      clientId: ANONYMOUS_CLIENT_ID,
      imageKey: request.url,
    };
  }
  return {
    request,
    clientId: decodeURIComponent(
      request.url.slice(separatorIndex + IMAGE_PIN_CLIENT_SEPARATOR.length),
    ),
    imageKey: request.url.slice(0, separatorIndex),
  };
};

const readLiveClientIds = async (senderClientId) => {
  const clients = await self.clients.matchAll({
    includeUncontrolled: true,
    type: 'window',
  });
  const liveClientIds = new Set(clients.map((client) => client.id));
  liveClientIds.add(ANONYMOUS_CLIENT_ID);
  liveClientIds.add(senderClientId);
  return liveClientIds;
};

const readImagePins = async (pins) =>
  (await pins.keys()).map(parseImagePinRequest).filter((pin) => pin !== null);

const dropPinsOfNonLiveClients = async (pins, liveClientIds) => {
  const allPins = await readImagePins(pins);
  const livePins = allPins.filter((pin) => liveClientIds.has(pin.clientId));
  await Promise.all(
    allPins
      .filter(
        (pin) =>
          !liveClientIds.has(pin.clientId) && !isBoardPinGroupId(pin.clientId),
      )
      .map((pin) => pins.delete(pin.request)),
  );
  return livePins;
};

const isBoardPinGroupId = (pinClientId) =>
  pinClientId.startsWith(BOARD_PIN_GROUP_PREFIX);

const protectedKeysByClient = new Map();
let protectedKeysVersion = 0;

const hydrateProtectedKeysFromPinsOnce = async () => {
  const pins = await openImagePinsCache();
  const liveClientIds = await readLiveClientIds(ANONYMOUS_CLIENT_ID);
  const livePins = await dropPinsOfNonLiveClients(pins, liveClientIds);
  const boardPins = (await readImagePins(pins)).filter((pin) =>
    isBoardPinGroupId(pin.clientId),
  );
  for (const pin of [...livePins, ...boardPins]) {
    if (!protectedKeysByClient.has(pin.clientId)) {
      protectedKeysByClient.set(pin.clientId, new Set());
    }
    protectedKeysByClient.get(pin.clientId).add(pin.imageKey);
  }
};

let protectedKeysHydration = null;

const hydrateProtectedKeysFromPins = () => {
  if (protectedKeysHydration === null) {
    protectedKeysHydration = hydrateProtectedKeysFromPinsOnce().catch(
      (cause) => {
        protectedKeysHydration = null;
        throw cause;
      },
    );
  }
  return protectedKeysHydration;
};

const forgetDepartedClients = async () => {
  if (Array.from(protectedKeysByClient.keys()).every(isBoardPinGroupId)) {
    return;
  }
  const liveClientIds = await readLiveClientIds(ANONYMOUS_CLIENT_ID);
  for (const clientId of Array.from(protectedKeysByClient.keys())) {
    if (!liveClientIds.has(clientId) && !isBoardPinGroupId(clientId)) {
      protectedKeysByClient.delete(clientId);
      protectedKeysVersion += 1;
    }
  }
};

const isImageKeyProtected = (imageKey) => {
  for (const keys of protectedKeysByClient.values()) {
    if (keys.has(imageKey)) {
      return true;
    }
  }
  return false;
};

const replaceClientImagePins = async (clientId, keys) => {
  const pins = await openImagePinsCache();
  const liveClientIds = await readLiveClientIds(clientId);
  const livePins = await dropPinsOfNonLiveClients(pins, liveClientIds);
  const ownPins = livePins.filter((pin) => pin.clientId === clientId);
  const ownImageKeys = new Set(ownPins.map((pin) => pin.imageKey));
  await Promise.all(
    ownPins
      .filter((pin) => !keys.has(pin.imageKey))
      .map((pin) => pins.delete(pin.request)),
  );
  await Promise.all(
    Array.from(keys)
      .filter((key) => !ownImageKeys.has(key))
      .map((key) =>
        pins.put(buildImagePinUrl(clientId, key), new Response(null)),
      ),
  );
};

let boardImagePinsIndex = null;

const loadBoardImagePinsIndex = async (pins) => {
  if (boardImagePinsIndex !== null) {
    return boardImagePinsIndex;
  }
  const index = new Map();
  for (const pin of await readImagePins(pins)) {
    if (!isBoardPinGroupId(pin.clientId)) {
      continue;
    }
    if (!index.has(pin.clientId)) {
      index.set(pin.clientId, new Set());
    }
    index.get(pin.clientId).add(pin.imageKey);
  }
  boardImagePinsIndex = index;
  return index;
};

const writeBoardImagePins = async (pinGroupId, addKeys, releasedKeys) => {
  const releaseKeys = new Set(
    [...releasedKeys].filter((key) => !addKeys.has(key)),
  );
  const pins = await openImagePinsCache();
  const index = await loadBoardImagePinsIndex(pins);
  const groupImageKeys = index.get(pinGroupId) ?? new Set();
  const keysToDelete = [...groupImageKeys].filter((key) =>
    releaseKeys.has(key),
  );
  const keysToPut = [...addKeys].filter((key) => !groupImageKeys.has(key));
  const operations = [
    ...keysToDelete.map((key) => ({
      key,
      type: 'delete',
      promise: Promise.resolve().then(() =>
        pins.delete(buildImagePinUrl(pinGroupId, key)),
      ),
    })),
    ...keysToPut.map((key) => ({
      key,
      type: 'put',
      promise: Promise.resolve().then(() =>
        pins.put(buildImagePinUrl(pinGroupId, key), new Response(null)),
      ),
    })),
  ];
  const results = await Promise.allSettled(
    operations.map((operation) => operation.promise),
  );
  operations.forEach((operation, position) => {
    if (results[position].status !== 'fulfilled') {
      return;
    }
    if (operation.type === 'delete') {
      groupImageKeys.delete(operation.key);
    } else {
      groupImageKeys.add(operation.key);
    }
  });
  const firstFailure = results.find((result) => result.status === 'rejected');
  if (firstFailure !== undefined) {
    boardImagePinsIndex = null;
    throw firstFailure.reason;
  }
  index.set(pinGroupId, groupImageKeys);
};

let protectedImageKeysWriteChain = Promise.resolve();

const enqueuePinsWrite = (write) => {
  const written = protectedImageKeysWriteChain.then(write);
  protectedImageKeysWriteChain = written.catch(() => undefined);
  return written;
};

let imageCacheUrlSnapshot = null;
let putsSinceImageCacheUrlSnapshot = 0;
let imageTrimRunning = null;
let imageTrimDirty = false;
let imageTrimCache = null;
let imageTrimAddedUrl = null;
let imageTrimPendingUrls = [];

const readImageCacheUrls = async (cache, addedUrl) => {
  putsSinceImageCacheUrlSnapshot += 1;
  if (
    imageCacheUrlSnapshot === null ||
    putsSinceImageCacheUrlSnapshot >= IMAGE_CACHE_SNAPSHOT_REFRESH_PUTS
  ) {
    putsSinceImageCacheUrlSnapshot = 0;
    imageCacheUrlSnapshot = (await cache.keys())
      .map((request) => request.url)
      .filter(
        (url) =>
          new URL(url, self.location.origin).pathname !==
          VIDEO_RANGE_CHUNK_PATH,
      );
  } else if (!imageCacheUrlSnapshot.includes(addedUrl)) {
    imageCacheUrlSnapshot.push(addedUrl);
  }
  for (const pendingUrl of imageTrimPendingUrls) {
    if (!imageCacheUrlSnapshot.includes(pendingUrl)) {
      imageCacheUrlSnapshot.push(pendingUrl);
    }
  }
  imageTrimPendingUrls = [];
  return imageCacheUrlSnapshot.slice();
};

const runImageCacheTrim = async (cache, addedUrl) => {
  await protectedImageKeysWriteChain;
  const urls = await readImageCacheUrls(cache, addedUrl);
  if (urls.length <= MAX_UNPROTECTED_IMAGE_ENTRIES) {
    return;
  }
  await hydrateProtectedKeysFromPins();
  await forgetDepartedClients();
  const evictedUrls = new Set();
  const countUnprotectedRemaining = () => {
    let count = 0;
    for (const url of urls) {
      if (!evictedUrls.has(url) && !isImageKeyProtected(url)) {
        count += 1;
      }
    }
    return count;
  };
  let countedVersion = protectedKeysVersion;
  let unprotectedRemaining = countUnprotectedRemaining();
  for (const url of urls) {
    if (countedVersion !== protectedKeysVersion) {
      countedVersion = protectedKeysVersion;
      unprotectedRemaining = countUnprotectedRemaining();
    }
    if (unprotectedRemaining <= MAX_UNPROTECTED_IMAGE_ENTRIES) {
      break;
    }
    if (isImageKeyProtected(url)) {
      continue;
    }
    evictedUrls.add(url);
    unprotectedRemaining -= 1;
    const evictedResponse = cache.match(url);
    await cache.delete(url);
    const restorable = await evictedResponse;
    if (restorable && isImageKeyProtected(url)) {
      await cache.put(url, restorable);
      evictedUrls.delete(url);
    } else if (new URL(url, self.location.origin).pathname === '/api/media') {
      await deleteVideoRangeChunks(url);
    }
  }
  if (imageCacheUrlSnapshot !== null) {
    imageCacheUrlSnapshot = imageCacheUrlSnapshot.filter(
      (url) => !evictedUrls.has(url),
    );
  }
};

const trimImageCache = (cache, addedUrl) => {
  imageTrimCache = cache;
  imageTrimAddedUrl = addedUrl;
  if (imageTrimRunning !== null) {
    imageTrimDirty = true;
    imageTrimPendingUrls.push(addedUrl);
    return imageTrimRunning;
  }
  imageTrimRunning = (async () => {
    do {
      imageTrimDirty = false;
      await runImageCacheTrim(imageTrimCache, imageTrimAddedUrl);
    } while (imageTrimDirty);
  })().finally(() => {
    imageTrimRunning = null;
  });
  return imageTrimRunning;
};

const pruneStaleHashedBundles = async (cache, referencedPathnames) => {
  const cachedRequests = await cache.keys();
  await Promise.all(
    cachedRequests
      .filter((request) => {
        const pathname = new URL(request.url, self.location.origin).pathname;
        return (
          isContentHashedAssetPathname(pathname) &&
          !referencedPathnames.has(pathname)
        );
      })
      .map((request) => cache.delete(request)),
  );
};

const cacheMissingHashedBundles = async (cache, referencedPathnames) => {
  await Promise.all(
    Array.from(referencedPathnames).map(async (pathname) => {
      if ((await cache.match(pathname)) !== undefined) {
        return;
      }
      try {
        const bundle = await fetch(pathname, { cache: 'no-store' });
        if (bundle.ok) {
          await cache.put(pathname, bundle);
        }
      } catch (cause) {
        console.warn('Shell bundle cache failed:', cause);
      }
    }),
  );
};

const precacheAppShell = async () => {
  const cache = await caches.open(SHELL_CACHE);
  const response = await fetch(SHELL_DOCUMENT_URL, { cache: 'no-store' });
  if (!response.ok) {
    throw new Error(`shell document responded ${response.status}`);
  }
  const html = await response.clone().text();
  const bundleUrls = new Set(
    Array.from(html.matchAll(SHELL_BUNDLE_REFERENCE), (match) => match[1]),
  );
  const bundleResults = await Promise.all(
    Array.from(bundleUrls, async (url) => {
      try {
        const bundle = await fetch(url, { cache: 'no-store' });
        if (!bundle.ok) {
          throw new Error(`${url} responded ${bundle.status}`);
        }
        return { url, bundle };
      } catch (cause) {
        console.warn('Shell bundle precache failed:', cause);
        return { url, cause };
      }
    }),
  );
  const bundles = bundleResults.filter((result) => 'bundle' in result);
  if (bundles.length !== bundleResults.length) {
    const previousShell = await cache.match?.(SHELL_DOCUMENT_URL);
    const hasPreviousShell =
      previousShell !== undefined ||
      (await cache.keys()).some(
        (request) =>
          new URL(request.url, self.location.origin).pathname ===
          SHELL_DOCUMENT_URL,
      );
    if (hasPreviousShell) {
      return;
    }
  }
  const cacheBundlesBeforeShell =
    self.__CONSOLE_FEATURE_FLAGS__?.consoleCachedFirstNavigation === true;
  if (cacheBundlesBeforeShell) {
    for (const { url, bundle } of bundles) {
      await cache.put(url, bundle);
    }
  }
  await cache.put(SHELL_DOCUMENT_URL, response);
  if (!cacheBundlesBeforeShell) {
    for (const { url, bundle } of bundles) {
      await cache.put(url, bundle);
    }
  }
  await pruneStaleHashedBundles(cache, bundleUrls);
};

const refreshAppShell = async () => {
  const cache = await caches.open(SHELL_CACHE);
  const response = await fetch(SHELL_DOCUMENT_URL, { cache: 'no-store' });
  if (!response.ok) {
    throw new Error(`shell document responded ${response.status}`);
  }
  const html = await response.clone().text();
  const storedShell = await cache.match(SHELL_DOCUMENT_URL);
  const storedHtml =
    storedShell === undefined ? null : await storedShell.clone().text();
  if (storedHtml === html) {
    return { updated: false, current: true };
  }
  const bundleUrls = new Set(
    Array.from(html.matchAll(SHELL_BUNDLE_REFERENCE), (match) => match[1]),
  );
  const bundles = [];
  let everyBundleFetched = true;
  await Promise.all(
    Array.from(bundleUrls, async (url) => {
      try {
        const bundle = await fetch(new URL(url, self.location.origin).href, {
          cache: 'no-store',
        });
        if (!bundle.ok) {
          throw new Error(`${url} responded ${bundle.status}`);
        }
        bundles.push({ url, bundle });
      } catch (cause) {
        everyBundleFetched = false;
        console.warn('Shell bundle refresh failed:', cause);
      }
    }),
  );
  if (!everyBundleFetched) {
    return { updated: false, current: false };
  }
  for (const { url, bundle } of bundles) {
    await cache.put(url, bundle);
  }
  await cache.put(SHELL_DOCUMENT_URL, response);
  const bundlesOfStoredShell = new Set(
    storedHtml === null
      ? []
      : Array.from(
          storedHtml.matchAll(SHELL_BUNDLE_REFERENCE),
          (match) => match[1],
        ),
  );
  await pruneStaleHashedBundles(
    cache,
    new Set([...bundleUrls, ...bundlesOfStoredShell]),
  );
  return { updated: true, current: true };
};

let shellRefreshRunning = null;

const refreshShellOnce = () => {
  if (shellRefreshRunning === null) {
    shellRefreshRunning = refreshAppShell()
      .catch((cause) => {
        console.warn('Shell refresh failed:', cause);
        return { updated: false, current: false };
      })
      .finally(() => {
        shellRefreshRunning = null;
      });
  }
  return shellRefreshRunning;
};

self.addEventListener('install', (event) => {
  event.waitUntil(precacheAppShell());
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .delete(RETIRED_AIRPLANE_CACHE)
      .then(() => caches.keys())
      .then((names) =>
        Promise.all(
          names
            .filter((name) => !PRESERVED_CACHES.includes(name))
            .map((name) => caches.delete(name)),
        ),
      ),
  );
  self.clients.claim();
});

const keysFromProxyUrls = (proxyUrls) =>
  new Set(
    proxyUrls
      .filter((proxyUrl) => typeof proxyUrl === 'string')
      .map(buildImageCacheKeyFromProxyUrl)
      .filter((key) => key !== null),
  );

const BOARD_PIN_GROUP_PREFIX = 'board:';

const applyBoardImagePins = (pinGroupId, addKeys, releasedKeys) => {
  const releaseKeys = new Set(
    [...releasedKeys].filter((key) => !addKeys.has(key)),
  );
  const next = new Set(
    [...(protectedKeysByClient.get(pinGroupId) ?? []), ...addKeys].filter(
      (key) => !releaseKeys.has(key),
    ),
  );
  protectedKeysByClient.set(pinGroupId, next);
  protectedKeysVersion += 1;
  return enqueuePinsWrite(() =>
    writeBoardImagePins(pinGroupId, addKeys, releaseKeys),
  );
};

self.addEventListener('message', (event) => {
  const data = event.data;
  if (data?.type === 'refresh-console-shell') {
    if (self.__CONSOLE_FEATURE_FLAGS__?.consoleCachedFirstNavigation !== true) {
      event.ports[0]?.postMessage({ updated: false, current: true });
      return;
    }
    event.waitUntil(
      refreshShellOnce().then((result) => {
        event.ports[0]?.postMessage(result);
      }),
    );
    return;
  }
  if (data?.type === 'console-window-count') {
    event.waitUntil(
      self.clients
        .matchAll({ type: 'window', includeUncontrolled: true })
        .then((clients) => {
          event.ports[0]?.postMessage({ count: clients.length });
        }),
    );
    return;
  }
  if (data?.type === CONSOLE_PREFETCH_ABORT_MESSAGE_TYPE) {
    if (typeof data.id === 'string') {
      consolePrefetchControllers.get(data.id)?.abort();
      const queued = consoleMediaFetchQueue.find(
        (entry) => entry.prefetchId === data.id,
      );
      if (queued !== undefined) {
        queued.cancelled = true;
        queued.reject(new Error('Console prefetch aborted'));
        consoleMediaFetchQueue.splice(
          consoleMediaFetchQueue.indexOf(queued),
          1,
        );
      }
    }
    return;
  }
  if (!data || data.type !== IMAGE_PROTECT_MESSAGE_TYPE) {
    return;
  }
  if (Array.isArray(data.boardGroups)) {
    const writes = [];
    for (const group of data.boardGroups) {
      if (
        !group ||
        typeof group.boardKey !== 'string' ||
        !Array.isArray(group.imageProxyUrls) ||
        !Array.isArray(group.releasedImageProxyUrls)
      ) {
        continue;
      }
      writes.push(
        applyBoardImagePins(
          `${BOARD_PIN_GROUP_PREFIX}${group.boardKey}`,
          keysFromProxyUrls(group.imageProxyUrls),
          keysFromProxyUrls(group.releasedImageProxyUrls),
        ),
      );
    }
    event.waitUntil(
      Promise.all(writes).catch((error) => {
        console.warn('Failed to write console board image pins:', error);
      }),
    );
    return;
  }
  if (!Array.isArray(data.imageProxyUrls)) {
    if (!Array.isArray(data.addedImageProxyUrls)) return;
    const clientId =
      event.source && typeof event.source.id === 'string'
        ? event.source.id
        : ANONYMOUS_CLIENT_ID;
    const addedKeys = keysFromProxyUrls(data.addedImageProxyUrls);
    const keys = new Set([
      ...(protectedKeysByClient.get(clientId) ?? []),
      ...addedKeys,
    ]);
    protectedKeysByClient.set(clientId, keys);
    protectedKeysVersion += 1;
    event.waitUntil(
      enqueuePinsWrite(() => replaceClientImagePins(clientId, keys)),
    );
    return;
  }
  const clientId =
    event.source && typeof event.source.id === 'string'
      ? event.source.id
      : ANONYMOUS_CLIENT_ID;
  const keys = keysFromProxyUrls(data.imageProxyUrls);
  protectedKeysByClient.set(clientId, keys);
  protectedKeysVersion += 1;
  event.waitUntil(
    enqueuePinsWrite(() => replaceClientImagePins(clientId, keys)),
  );
});

const consolePrefetchControllers = new Map();
const CONSOLE_MEDIA_FETCH_LIMIT = 5;
const MEDIA_RANGE_MAX_BYTES = 2097152;
const consoleMediaFetchQueue = [];
let consoleMediaFetchesInFlight = 0;

const isPlaybackRequest = (request) =>
  request.destination === 'video' || request.destination === 'audio';

const boundedMediaRangeRequest = (request) => {
  const range =
    request.headers?.get?.('Range') ?? request.headers?.get?.('range');
  if (range === null || range === undefined || !range.startsWith('bytes='))
    return null;
  const match = /^bytes=(\d+)-(\d*)$/.exec(range);
  if (match === null) return null;
  const start = Number(match[1]);
  const end = match[2] === '' ? null : Number(match[2]);
  if (
    !Number.isSafeInteger(start) ||
    (end !== null && !Number.isSafeInteger(end))
  )
    return null;
  if (end !== null && end - start + 1 <= MEDIA_RANGE_MAX_BYTES) return null;
  return `bytes=${start}-${start + MEDIA_RANGE_MAX_BYTES - 1}`;
};

const releaseConsoleMediaFetch = () => {
  consoleMediaFetchesInFlight -= 1;
  startConsoleMediaFetches();
};

const responseWithCancellableBody = (response, controller, release) => {
  if (
    response.body === null ||
    response.body === undefined ||
    typeof ReadableStream !== 'function'
  ) {
    release();
    return response;
  }
  const reader = response.body.getReader();
  let cancelled = false;
  const body = new ReadableStream({
    start(stream) {
      const pump = async () => {
        let timeoutId;
        try {
          for (;;) {
            timeoutId = setTimeout(
              () => controller.abort(),
              IMAGE_NETWORK_TIMEOUT_MS,
            );
            const result = await reader.read();
            clearTimeout(timeoutId);
            if (cancelled) return;
            if (result.done) {
              stream.close();
              return;
            }
            stream.enqueue(result.value);
          }
        } catch (cause) {
          clearTimeout(timeoutId);
          if (!cancelled) stream.error(cause);
        } finally {
          release();
        }
      };
      void pump();
    },
    cancel(reason) {
      cancelled = true;
      controller.abort();
      release();
      return reader.cancel(reason);
    },
  });
  return new Response(body, response);
};

const startConsoleMediaFetches = () => {
  while (
    consoleMediaFetchesInFlight < CONSOLE_MEDIA_FETCH_LIMIT &&
    consoleMediaFetchQueue.length > 0
  ) {
    const prefetchIndex = consoleMediaFetchQueue.findIndex(
      (entry) => entry.prefetchId === null || entry.prefetchId === undefined,
    );
    const entry = consoleMediaFetchQueue.splice(
      prefetchIndex === -1 ? 0 : prefetchIndex,
      1,
    )[0];
    if (entry === undefined) return;
    if (entry.cancelled) {
      entry.reject(new Error('Console prefetch aborted'));
      continue;
    }
    consoleMediaFetchesInFlight += 1;
    fetchImageWithTimeoutUnqueued(entry.request, entry.prefetchId)
      .then(({ response, controller }) => {
        if (isPlaybackRequest(entry.request)) {
          if (entry.prefetchId !== null && entry.prefetchId !== undefined) {
            consolePrefetchControllers.delete(entry.prefetchId);
          }
          entry.released = true;
          releaseConsoleMediaFetch();
          entry.resolve(response);
          return;
        }
        entry.resolve(
          responseWithCancellableBody(response, controller, () => {
            if (entry.prefetchId !== null && entry.prefetchId !== undefined) {
              consolePrefetchControllers.delete(entry.prefetchId);
            }
            if (!entry.released) {
              entry.released = true;
              releaseConsoleMediaFetch();
            }
          }),
        );
      })
      .catch((cause) => {
        if (!entry.released) {
          entry.released = true;
          releaseConsoleMediaFetch();
        }
        entry.reject(cause);
      });
  }
};

const fetchImageWithTimeoutUnqueued = (request, prefetchId) => {
  const controller = new AbortController();
  if (prefetchId !== null && prefetchId !== undefined) {
    consolePrefetchControllers.set(prefetchId, controller);
  }
  let timeoutId;
  const boundedRange = boundedMediaRangeRequest(request);
  const range =
    request.headers?.get?.('Range') ?? request.headers?.get?.('range');
  const forwardedRange =
    boundedRange ?? (range?.startsWith('bytes=') ? range : null);
  const network =
    forwardedRange === null
      ? fetch(request, { signal: controller.signal })
      : fetch(request, {
          signal: controller.signal,
          mode: 'same-origin',
          headers: { Range: forwardedRange },
        });
  return new Promise((resolve, reject) => {
    timeoutId = setTimeout(() => {
      controller.abort();
      reject(new Error('Console image request timed out'));
    }, IMAGE_NETWORK_TIMEOUT_MS);
    network.then(
      (value) => {
        clearTimeout(timeoutId);
        resolve({
          response: value,
          controller,
        });
      },
      (error) => {
        clearTimeout(timeoutId);
        if (prefetchId !== null && prefetchId !== undefined) {
          consolePrefetchControllers.delete(prefetchId);
        }
        reject(error);
      },
    );
  });
};

const fetchImageWithTimeout = (request) => {
  const prefetchId = request.headers?.get?.(CONSOLE_PREFETCH_ID_HEADER);
  const promise = new Promise((resolve, reject) => {
    const entry = {
      request,
      prefetchId,
      resolve,
      reject,
      cancelled: false,
      released: false,
    };
    consoleMediaFetchQueue.push(entry);
    startConsoleMediaFetches();
  });
  promise.catch(() => undefined);
  return promise;
};

const isV2ScopedRequestUrl = (value) => {
  const parsed = new URL(value);
  return (
    parsed.origin === self.location.origin && parsed.pathname.startsWith('/v2/')
  );
};

self.addEventListener('fetch', (event) => {
  if (isV2ScopedRequestUrl(event.request.url)) {
    return;
  }
  if (event.request.method !== 'GET') {
    return;
  }
  const rangeHeader =
    event.request.headers?.get?.('Range') ??
    event.request.headers?.get?.('range') ??
    event.request.headers?.Range;
  if (rangeHeader !== null && rangeHeader !== undefined) {
    const cacheKey = mediaCacheKeyOfRequest(event.request);
    const rangedUrl = new URL(event.request.url);
    const isMediaRequest =
      rangedUrl.origin === self.location.origin &&
      (rangedUrl.pathname === '/api/media' ||
        rangedUrl.pathname === '/api/img');
    event.respondWith(
      cacheKey !== null && rangeHeader.startsWith('bytes=')
        ? answerMediaRangeFromCache(event, event.request, rangeHeader, cacheKey)
        : isMediaRequest
          ? fetchImageWithTimeout(event.request)
          : fetch(event.request, {}),
    );
    return;
  }
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) {
    return;
  }
  if (url.pathname.startsWith('/api/')) {
    if (url.pathname === '/api/media') {
      const cacheKey = mediaCacheKeyOfRequest(event.request);
      if (cacheKey !== null) {
        event.respondWith(answerMediaFromCacheOrNetwork(event, cacheKey));
      }
      return;
    }
    if (url.pathname === '/api/img') {
      event.respondWith(
        (() => {
          const imageUrl = url.searchParams.get('url');
          const cacheKey = buildImageCacheKey(
            imageUrl,
            url.searchParams.get('itemUrl'),
          );
          if (cacheKey === null) {
            return fetchImageWithTimeout(event.request);
          }
          const cachePromise = openImageCache();
          if (isImmutableImageUrl(imageUrl)) {
            return cachePromise.then(async (cache) => {
              const cached = await cache.match(cacheKey);
              if (cached !== undefined && isRasterImageResponse(cached)) {
                return cached;
              }
              if (cached !== undefined) {
                await cache.delete(cacheKey);
                if (imageCacheUrlSnapshot !== null) {
                  imageCacheUrlSnapshot = imageCacheUrlSnapshot.filter(
                    (snapshotUrl) => snapshotUrl !== cacheKey,
                  );
                }
              }
              let response;
              try {
                response = await fetchImageWithTimeout(event.request);
              } catch (cause) {
                const fallback = await cache.match(cacheKey);
                if (fallback !== undefined && isRasterImageResponse(fallback)) {
                  return fallback;
                }
                throw cause;
              }
              if (response.ok && isRasterImageResponse(response)) {
                event.waitUntil(
                  cache
                    .put(cacheKey, response.clone())
                    .then(() => trimImageCache(cache, cacheKey)),
                );
              }
              return response;
            });
          }
          return fetchImageWithTimeout(event.request).then(
            (response) => {
              if (response.ok && isRasterImageResponse(response)) {
                event.waitUntil(
                  cachePromise.then((cache) =>
                    cache
                      .put(cacheKey, response.clone())
                      .then(() => trimImageCache(cache, cacheKey)),
                  ),
                );
              }
              return response;
            },
            async (cause) => {
              const cache = await cachePromise;
              const cached = await cache.match(cacheKey);
              if (cached !== undefined && isRasterImageResponse(cached)) {
                return cached;
              }
              throw cause;
            },
          );
        })(),
      );
    }
    return;
  }
  if (
    url.pathname.startsWith('/projects/') &&
    event.request.mode !== 'navigate'
  ) {
    return;
  }
  if (isContentHashedAssetPathname(url.pathname)) {
    event.respondWith(
      caches.open(SHELL_CACHE).then(async (cache) => {
        const cached = await cache.match(event.request);
        if (cached !== undefined) {
          return cached;
        }
        const response = await fetch(event.request);
        if (response.ok) {
          await cache
            .put(event.request, response.clone())
            .catch((e) => console.warn('Shell cache put failed:', e));
        }
        return response;
      }),
    );
    return;
  }
  const isProjectRouteNavigation =
    event.request.mode === 'navigate' && url.pathname.startsWith('/projects/');
  const fromNetwork = () =>
    fetch(event.request).then((response) => {
      if (response.ok) {
        const responseToCache = response.clone();
        const responseToPrune = response.clone();
        const responseForShellDocument = response.clone();
        caches
          .open(SHELL_CACHE)
          .then(async (cache) => {
            await cache.put(event.request, responseToCache);
            if (url.pathname === '/' || event.request.mode === 'navigate') {
              const html = await responseToPrune.text();
              const bundleUrls = new Set(
                Array.from(
                  html.matchAll(SHELL_BUNDLE_REFERENCE),
                  (match) => match[1],
                ),
              );
              if (
                Array.from(bundleUrls).some((pathname) =>
                  isContentHashedAssetPathname(pathname),
                )
              ) {
                await pruneStaleHashedBundles(cache, bundleUrls);
              }
              await cacheMissingHashedBundles(cache, bundleUrls);
              if (isProjectRouteNavigation) {
                await cache.put(SHELL_DOCUMENT_URL, responseForShellDocument);
              }
            }
          })
          .catch((e) => console.warn('Shell cache put failed:', e));
      }
      return response;
    });
  const respondFromCache = async () => {
    if (isProjectRouteNavigation) {
      const shell = await caches.match(SHELL_DOCUMENT_URL);
      if (shell !== undefined) {
        return shell;
      }
    }
    const cached = await caches.match(event.request);
    if (cached !== undefined) {
      return cached;
    }
    if (
      event.request.destination === 'script' ||
      event.request.destination === 'style'
    ) {
      return Response.error();
    }
    const root = await caches.match('/');
    if (root !== undefined) {
      return root;
    }
    return Response.error();
  };
  const answerWithinBound = () => {
    const network = fromNetwork();
    let fallbackTimer;
    const fallbackFromCachedShell = new Promise((resolve) => {
      fallbackTimer = setTimeout(resolve, NAVIGATION_NETWORK_TIMEOUT_MS);
    }).then(async () => {
      const shell = await caches.match(SHELL_DOCUMENT_URL);
      return shell === undefined ? network : shell;
    });
    const stopFallbackTimer = () => clearTimeout(fallbackTimer);
    network.then(stopFallbackTimer, stopFallbackTimer);
    return Promise.race([network, fallbackFromCachedShell]);
  };
  const isTokenNavigation =
    event.request.mode === 'navigate' &&
    (url.pathname === '/' || isProjectRouteNavigation) &&
    url.searchParams.has(CONSOLE_TOKEN_QUERY_PARAMETER) &&
    self.__CONSOLE_FEATURE_FLAGS__?.consoleCachedFirstNavigation === true;
  const answerFromNetwork = () =>
    (isProjectRouteNavigation || isTokenNavigation
      ? answerWithinBound()
      : fromNetwork()
    ).catch(respondFromCache);
  const readCachedShell = () =>
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.match(SHELL_DOCUMENT_URL))
      .catch((cause) => {
        console.warn('Shell cache read failed:', cause);
        return undefined;
      });
  const isCachedFirstNavigation =
    event.request.mode === 'navigate' &&
    (url.pathname === '/' || isProjectRouteNavigation) &&
    !url.searchParams.has(CONSOLE_TOKEN_QUERY_PARAMETER) &&
    self.__CONSOLE_FEATURE_FLAGS__?.consoleCachedFirstNavigation === true;
  if (!isCachedFirstNavigation) {
    if (isTokenNavigation) {
      const tokenNavigationResponse = readCachedShell().then((shell) => {
        if (shell === undefined) {
          return answerFromNetwork();
        }
        const redirectUrl = new URL(event.request.url);
        redirectUrl.searchParams.delete(CONSOLE_TOKEN_QUERY_PARAMETER);
        const tokenRefresh = fetch(event.request).catch((cause) => {
          console.warn('Token navigation refresh failed:', cause);
        });
        event.waitUntil(tokenRefresh);
        return Response.redirect(redirectUrl.href, 302);
      });
      event.respondWith(tokenNavigationResponse);
      return;
    }
    event.respondWith(answerFromNetwork());
    return;
  }
  const cachedShell = readCachedShell();
  const refreshInBackground = cachedShell.then((shell) =>
    shell === undefined
      ? undefined
      : Promise.race([
          refreshShellOnce(),
          new Promise((resolve) =>
            setTimeout(resolve, CACHED_SHELL_REFRESH_RESPONSE_BUDGET_MS),
          ),
        ]),
  );
  event.waitUntil(refreshInBackground);
  event.respondWith(cachedShell.then((shell) => shell ?? answerFromNetwork()));
});
