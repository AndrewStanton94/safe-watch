const API_BASE = 'https://www.doesthedogdie.com';
const REMOTE_PATTERNS_URL =
  'https://raw.githubusercontent.com/AndrewStanton94/safe-watch/main/patterns/patterns.json';

const CACHE_TTL_API = 7 * 24 * 60 * 60 * 1000;      // 7 days
const CACHE_TTL_TOPICS = 7 * 24 * 60 * 60 * 1000;   // 7 days
const CACHE_TTL_PATTERNS = 24 * 60 * 60 * 1000;      // 1 day

function log(...args) {
  console.log('[SafeWatch SW]', ...args);
}
function logWarn(...args) {
  console.warn('[SafeWatch SW]', ...args);
}
function logError(...args) {
  console.error('[SafeWatch SW]', ...args);
}

// ---------------------------------------------------------------------------
// Startup / install
// ---------------------------------------------------------------------------

chrome.runtime.onInstalled.addListener(() => {
  log('Extension installed/updated');
  bootstrapTopics();
});
chrome.runtime.onStartup.addListener(() => {
  log('Browser started — checking topics cache');
  bootstrapTopics();
});

chrome.alarms.create('refreshPatterns', { periodInMinutes: 1440 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'refreshPatterns') {
    log('Daily patterns refresh triggered');
    refreshPatterns();
  }
});

// ---------------------------------------------------------------------------
// Message routing
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === 'CHECK_TITLE') {
    checkTitle(msg.title, msg.tabId).then(sendResponse);
    return true; // keep channel open for async response
  }
  if (msg.type === 'GET_PREFS') {
    getPrefs().then(sendResponse);
    return true;
  }
  if (msg.type === 'GET_TOPICS') {
    getCachedTopics().then(sendResponse);
    return true;
  }
  if (msg.type === 'REFRESH_TOPICS') {
    fetchAndCacheTopics().then(sendResponse);
    return true;
  }
  if (msg.type === 'OPEN_OPTIONS') {
    chrome.runtime.openOptionsPage();
    return false;
  }
  if (msg.type === 'GET_TAB_ID') {
    sendResponse({ tabId: _sender.tab?.id });
    return false;
  }
});

// ---------------------------------------------------------------------------
// Prefs
// ---------------------------------------------------------------------------

async function getPrefs() {
  return chrome.storage.sync.get({
    apiKey: '',
    enabledTopics: [],
    warningMode: 'specific',
  });
}

// ---------------------------------------------------------------------------
// Title check — search + media fetch
// ---------------------------------------------------------------------------

async function checkTitle(rawTitle, tabId) {
  log(`CHECK_TITLE: "${rawTitle}" (tab ${tabId})`);

  const { apiKey } = await chrome.storage.sync.get({ apiKey: '' });
  if (!apiKey) {
    logWarn('No API key set');
    return { found: false, error: 'NO_API_KEY' };
  }

  const normalised = normaliseTitle(rawTitle);
  const cached = await getCachedResult(normalised);
  if (cached) {
    log(`Cache hit for "${normalised}" → matched "${cached.matchedTitle}", ${cached.triggers?.length ?? 0} topics`);
    if (tabId) await storeTabResult(tabId, cached);
    return cached;
  }

  log(`Cache miss — searching API for "${rawTitle}"`);
  let searchData;
  try {
    searchData = await apiFetch(`/dddsearch?q=${encodeURIComponent(rawTitle)}`, apiKey);
  } catch (err) {
    logError('Search request failed:', err.message);
    return { found: false, error: err.message };
  }

  const items = searchData?.items ?? [];
  log(`Search returned ${items.length} result(s)`);

  if (items.length === 0) {
    log('No results — caching negative result');
    const result = { found: false, matchedTitle: null, triggers: [] };
    await cacheResult(normalised, result);
    return result;
  }

  // Auto-pick: highest numRatings = most community-verified match
  const best = [...items].sort((a, b) => (b.numRatings ?? 0) - (a.numRatings ?? 0))[0];
  log(`Auto-picked "${best.name}" (${best.releaseYear}, ${best.itemType?.name}, id=${best.id}, ${best.numRatings} ratings)`);

  // Fetch full topic details
  log(`Fetching media details for id=${best.id}`);
  let mediaData;
  try {
    mediaData = await apiFetch(`/media/${best.id}`, apiKey);
  } catch (err) {
    logError('Media request failed:', err.message);
    return { found: false, error: err.message };
  }

  const rawStats = mediaData?.topicItemStats ?? [];
  log(`Media response has ${rawStats.length} topicItemStats entries`);

  const topicItemStats = rawStats
    .filter((t) => t.topic?.isVisible !== false && t.yesSum > 0)
    .map((t) => ({
      topicId: t.TopicId,
      name: t.topic?.name ?? '',
      doesName: t.topic?.doesName ?? t.topic?.name ?? '',
      notName: t.topic?.notName ?? '',
      isSpoiler: t.topic?.isSpoiler ?? false,
      yesSum: t.yesSum ?? 0,
      noSum: t.noSum ?? 0,
      categoryName: t.TopicCategory?.name ?? t.topic?.TopicCategory?.name ?? '',
    }));

  const positiveCount = topicItemStats.filter((t) => t.yesSum > 0).length;
  log(`Processed ${topicItemStats.length} visible topics, ${positiveCount} have yesSum > 0`);

  const result = {
    found: true,
    mediaId: best.id,
    matchedTitle: best.name,
    releaseYear: best.releaseYear,
    itemTypeName: best.itemType?.name ?? '',
    triggers: topicItemStats,
  };

  await cacheResult(normalised, result);
  log(`Result cached under key "${normalised}"`);
  if (tabId) await storeTabResult(tabId, result);

  // Seed topics cache from this response (only source of topic metadata)
  await seedTopicsFromMedia(rawStats);

  return result;
}

// ---------------------------------------------------------------------------
// Cache helpers
// ---------------------------------------------------------------------------

function normaliseTitle(title) {
  return title.toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
}

async function getCachedResult(normalisedTitle) {
  const { apiCache = {} } = await chrome.storage.local.get('apiCache');
  const entry = apiCache[normalisedTitle];
  if (!entry) return null;
  const ageMs = Date.now() - entry.timestamp;
  if (ageMs > CACHE_TTL_API) {
    log(`Cache entry for "${normalisedTitle}" expired (${Math.round(ageMs / 3600000)}h old)`);
    return null;
  }
  return entry.data;
}

async function cacheResult(normalisedTitle, data) {
  const { apiCache = {} } = await chrome.storage.local.get('apiCache');
  apiCache[normalisedTitle] = { data, timestamp: Date.now() };
  await chrome.storage.local.set({ apiCache });
}

async function storeTabResult(tabId, result) {
  const { tabResults = {} } = await chrome.storage.local.get('tabResults');
  tabResults[String(tabId)] = { result, timestamp: Date.now() };
  await chrome.storage.local.set({ tabResults });
}

// ---------------------------------------------------------------------------
// Topics
// ---------------------------------------------------------------------------

async function getCachedTopics() {
  const { topicsCache } = await chrome.storage.local.get('topicsCache');
  if (!topicsCache) return { topics: [] };
  if (Date.now() - topicsCache.timestamp > CACHE_TTL_TOPICS) return { topics: [] };
  return { topics: topicsCache.topics };
}

// The DTDD API has no standalone /api/topics endpoint.
// Topics are seeded into the cache from media responses as titles are checked.
// bootstrapTopics is a no-op for now; kept as a hook for future use.
async function bootstrapTopics() {
  const { topics } = await getCachedTopics();
  log(`Topics cache: ${topics.length} topics available`);
}

async function fetchAndCacheTopics() {
  // No standalone topics endpoint exists — return whatever has been seeded so far.
  log('fetchAndCacheTopics called — returning seeded cache');
  return getCachedTopics();
}

async function seedTopicsFromMedia(topicItemStats) {
  const { topicsCache } = await chrome.storage.local.get('topicsCache');
  const existing = new Set((topicsCache?.topics ?? []).map((t) => t.id));

  const newTopics = topicItemStats
    .filter((t) => t.topic && !existing.has(t.topic.id))
    .map((t) => t.topic);

  if (newTopics.length === 0) {
    log('seedTopicsFromMedia: no new topics to add');
    return;
  }

  const merged = [...(topicsCache?.topics ?? []), ...newTopics];
  await chrome.storage.local.set({
    topicsCache: { topics: merged, timestamp: topicsCache?.timestamp ?? Date.now() },
  });
  log(`seedTopicsFromMedia: added ${newTopics.length} new topics (total now ${merged.length})`);
}

// ---------------------------------------------------------------------------
// Remote patterns refresh
// ---------------------------------------------------------------------------

async function refreshPatterns() {
  log(`Fetching remote patterns from ${REMOTE_PATTERNS_URL}`);
  try {
    const res = await fetch(REMOTE_PATTERNS_URL);
    if (!res.ok) {
      logWarn(`Remote patterns fetch failed: HTTP ${res.status}`);
      return;
    }
    const data = await res.json();
    if (typeof data.version !== 'number' || typeof data.sites !== 'object') {
      logWarn('Remote patterns response has unexpected shape — ignoring', data);
      return;
    }
    await chrome.storage.local.set({
      patternsCache: { ...data, timestamp: Date.now() },
    });
    log(`Remote patterns cached (version ${data.version})`);
  } catch (err) {
    logWarn('Remote patterns fetch threw — keeping existing patterns:', err.message);
  }
}

// ---------------------------------------------------------------------------
// API fetch helper
// ---------------------------------------------------------------------------

async function apiFetch(path, apiKey) {
  const url = `${API_BASE}${path}`;
  log(`→ GET ${url}`);
  const res = await fetch(url, {
    headers: {
      'X-API-KEY': apiKey,
      Accept: 'application/json',
    },
  });
  log(`← ${res.status} ${res.statusText} for ${url}`);
  if (!res.ok) throw new Error(`API error ${res.status} for ${url}`);
  return res.json();
}
