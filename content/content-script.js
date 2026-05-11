(() => {
  const OVERLAY_ID = 'safe-watch-overlay';
  const DEBOUNCE_MS = 1200;

  function log(...args)  { console.log('[SafeWatch]', ...args); }
  function logWarn(...args) { console.warn('[SafeWatch]', ...args); }

  let lastCheckedTitle = null;
  let debounceTimer = null;
  let patterns = null;

  // ---------------------------------------------------------------------------
  // Bootstrap
  // ---------------------------------------------------------------------------

  log('Content script loaded on', location.href);
  init();

  async function init() {
    patterns = await loadPatterns();
    log('Patterns loaded:', Object.keys(patterns?.sites ?? {}));
    scheduleTitleCheck();

    const observer = new MutationObserver(() => {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(scheduleTitleCheck, DEBOUNCE_MS);
    });
    observer.observe(document.body, { childList: true, subtree: true });

    // Also react to SPA-style URL changes (pushState / replaceState / hashchange)
    window.addEventListener('popstate', scheduleTitleCheck);
    const origPush = history.pushState.bind(history);
    const origReplace = history.replaceState.bind(history);
    history.pushState = (...args) => { origPush(...args); scheduleTitleCheck(); };
    history.replaceState = (...args) => { origReplace(...args); scheduleTitleCheck(); };
  }

  async function loadPatterns() {
    return new Promise((resolve) => {
      chrome.storage.local.get('patternsCache', ({ patternsCache }) => {
        if (patternsCache?.sites) {
          resolve(patternsCache);
        } else {
          // Fall back to bundled patterns.json
          fetch(chrome.runtime.getURL('patterns/patterns.json'))
            .then((r) => r.json())
            .then(resolve)
            .catch(() => resolve({ version: 1, sites: {} }));
        }
      });
    });
  }

  // ---------------------------------------------------------------------------
  // Title extraction
  // ---------------------------------------------------------------------------

  function extractTitle() {
    // 1. JSON-LD
    const ldScripts = document.querySelectorAll('script[type="application/ld+json"]');
    for (const script of ldScripts) {
      try {
        const data = JSON.parse(script.textContent);
        const entries = Array.isArray(data) ? data : [data];
        for (const entry of entries) {
          const name = entry.name ?? entry.headline;
          if (name && typeof name === 'string' && name.trim()) {
            log(`Title from JSON-LD: "${name.trim()}"`);
            return name.trim();
          }
        }
      } catch (_e) {
        // malformed JSON-LD — continue
      }
    }

    // 2. DOM selectors from patterns
    const sitePatterns = patterns?.sites?.amazon?.playing;
    if (sitePatterns?.selectors) {
      for (const selector of sitePatterns.selectors) {
        if (selector === 'title') continue; // handled below
        try {
          const el = document.querySelector(selector);
          // TODO: verify these selectors against a live Amazon Prime Video page.
          // The automation-id and class-based selectors may change with site updates.
          if (el?.textContent?.trim()) {
            log(`Title from selector "${selector}": "${el.textContent.trim()}"`);
            return el.textContent.trim();
          }
        } catch (_e) {
          logWarn(`Invalid selector "${selector}"`);
        }
      }
    }

    // 3. <title> tag — strip streaming service suffixes
    const titleText = document.title;
    if (titleText) {
      const cleaned = titleText
        .replace(/\s*[|\-–]\s*(Prime Video|Amazon Prime|Watch on Prime).*$/i, '')
        .replace(/\s*[|\-–]\s*Season\s+\d+.*$/i, '')
        .replace(/\s*[|\-–]\s*Episode\s+\d+.*$/i, '')
        .replace(/^Watch\s+/i, '')
        .trim();
      log(`Title from <title> tag: "${titleText}" → "${cleaned}"`);
      return cleaned;
    }

    logWarn('Could not extract title from page');
    return null;
  }

  // ---------------------------------------------------------------------------
  // Title check + overlay
  // ---------------------------------------------------------------------------

  async function scheduleTitleCheck() {
    const title = extractTitle();
    if (!title) return;
    if (title === lastCheckedTitle) {
      log(`Title unchanged ("${title}") — skipping`);
      return;
    }
    lastCheckedTitle = title;
    log(`New title detected: "${title}"`);

    removeOverlay();

    const tabId = await getTabId();
    log(`Sending CHECK_TITLE to service worker (tab ${tabId})`);
    const result = await sendMessage({ type: 'CHECK_TITLE', title, tabId });
    log('CHECK_TITLE response:', result);

    const prefs = await sendMessage({ type: 'GET_PREFS' });

    if (result?.error === 'NO_API_KEY') {
      logWarn('No API key — showing setup prompt in overlay');
      injectOverlay({ noApiKey: true });
      return;
    }

    if (!result?.found) {
      log('No DTDD result found for this title');
      return;
    }

    const enabledTopics = new Set(prefs?.enabledTopics ?? []);
    const warningMode = prefs?.warningMode ?? 'specific';

    const matchingTriggers = result.triggers.filter((t) => enabledTopics.has(t.topicId));

    log(`${result.triggers?.length} topics total, ${matchingTriggers.length} match enabled prefs with yesSum > 0`);

    if (matchingTriggers.length === 0) {
      log('No matching triggers — overlay not shown');
      return;
    }

    injectOverlay({
      matchedTitle: result.matchedTitle,
      itemTypeName: result.itemTypeName,
      triggers: matchingTriggers,
      warningMode,
    });
  }

  async function getTabId() {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage({ type: 'GET_TAB_ID' }, (res) => resolve(res?.tabId));
    });
  }

  function sendMessage(msg) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(msg, (res) => resolve(res));
    });
  }

  // ---------------------------------------------------------------------------
  // Overlay
  // ---------------------------------------------------------------------------

  function injectOverlay({ matchedTitle, itemTypeName, triggers = [], warningMode, noApiKey } = {}) {
    if (document.getElementById(OVERLAY_ID)) return;

    const panel = document.createElement('div');
    panel.id = OVERLAY_ID;

    const header = document.createElement('div');
    header.className = 'sw-header';

    const title = document.createElement('span');
    title.className = 'sw-title';
    title.textContent = 'Safe Watch';

    const dismiss = document.createElement('button');
    dismiss.className = 'sw-dismiss';
    dismiss.setAttribute('aria-label', 'Dismiss');
    dismiss.textContent = '✕';
    dismiss.addEventListener('click', removeOverlay);

    header.appendChild(title);
    header.appendChild(dismiss);
    panel.appendChild(header);

    const body = document.createElement('div');
    body.className = 'sw-body';

    if (noApiKey) {
      const msg = document.createElement('p');
      msg.className = 'sw-message';
      msg.innerHTML =
        'No API key set. <a class="sw-link" href="#" id="sw-open-options">Open settings</a>';
      body.appendChild(msg);
      panel.appendChild(body);
      document.body.appendChild(panel);
      document.getElementById('sw-open-options')?.addEventListener('click', (e) => {
        e.preventDefault();
        chrome.runtime.sendMessage({ type: 'OPEN_OPTIONS' });
      });
      return;
    }

    if (warningMode === 'binary') {
      const msg = document.createElement('p');
      msg.className = 'sw-message sw-binary';
      msg.textContent = `⚠ Contains ${triggers.length} flagged trigger${triggers.length > 1 ? 's' : ''} for "${matchedTitle}"`;
      body.appendChild(msg);
    } else {
      const subtitle = document.createElement('p');
      subtitle.className = 'sw-subtitle';
      subtitle.textContent = `Triggers for "${matchedTitle}"`;
      body.appendChild(subtitle);

      if (itemTypeName === 'TV Show') {
        const caveat = document.createElement('p');
        caveat.className = 'sw-caveat';
        caveat.textContent = 'Percentages are aggregated across all seasons.';
        body.appendChild(caveat);
      }

      const list = document.createElement('ul');
      list.className = 'sw-trigger-list';

      for (const trigger of triggers) {
        const item = buildTriggerItem(trigger);
        list.appendChild(item);
      }
      body.appendChild(list);
    }

    panel.appendChild(body);
    document.body.appendChild(panel);
  }

  function buildTriggerItem(trigger) {
    const li = document.createElement('li');
    li.className = 'sw-trigger-item' + (trigger.isSpoiler ? ' sw-spoiler' : '');

    const total = trigger.yesSum + trigger.noSum;
    const ratio = trigger.yesSum / Math.max(total, 1);
    const pct = Math.round(ratio * 100);

    const dot = document.createElement('span');
    dot.className = 'sw-dot';
    dot.style.background = ratio > 0.6 ? '#e05252' : '#e0a052';
    li.appendChild(dot);

    if (trigger.isSpoiler) {
      const spoilerWrap = document.createElement('span');
      spoilerWrap.className = 'sw-spoiler-wrap';

      const label = document.createElement('span');
      label.className = 'sw-spoiler-label';
      label.textContent = '⚠ Spoiler — ';

      const toggle = document.createElement('button');
      toggle.className = 'sw-spoiler-toggle';
      toggle.textContent = 'reveal';
      toggle.addEventListener('click', () => {
        text.classList.toggle('sw-hidden');
        toggle.textContent = text.classList.contains('sw-hidden') ? 'reveal' : 'hide';
      });

      const text = document.createElement('span');
      text.className = 'sw-hidden';
      text.textContent = trigger.name;

      spoilerWrap.appendChild(label);
      spoilerWrap.appendChild(toggle);
      spoilerWrap.appendChild(text);
      li.appendChild(spoilerWrap);
    } else {
      const text = document.createElement('span');
      text.textContent = trigger.name;
      li.appendChild(text);
    }

    const pctBadge = document.createElement('span');
    pctBadge.className = 'sw-pct';
    pctBadge.textContent = `${pct}%`;
    li.appendChild(pctBadge);

    return li;
  }

  function removeOverlay() {
    document.getElementById(OVERLAY_ID)?.remove();
  }
})();
