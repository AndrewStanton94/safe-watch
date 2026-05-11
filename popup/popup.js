const statusDot = document.getElementById('status-dot');
const statusText = document.getElementById('status-text');
const titleText = document.getElementById('title-text');
const triggerCount = document.getElementById('trigger-count');
const openOptions = document.getElementById('open-options');

openOptions.addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
  window.close();
});

async function render() {
  const { apiKey } = await chrome.storage.sync.get({ apiKey: '' });

  if (!apiKey) {
    setStatus('missing', 'No API key set');
    return;
  }

  // Get the active tab
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    setStatus('idle', 'Not on a supported page');
    return;
  }

  const isSupported =
    tab.url?.includes('amazon.com/video/detail') ||
    tab.url?.includes('amazon.co.uk/video/detail') ||
    tab.url?.includes('amazon.com/gp/video/detail') ||
    tab.url?.includes('amazon.co.uk/gp/video/detail');

  if (!isSupported) {
    setStatus('idle', 'Not on a supported page');
    return;
  }

  // Read last result for this tab from local cache
  const { tabResults = {} } = await chrome.storage.local.get('tabResults');
  const entry = tabResults[String(tab.id)];

  if (!entry) {
    setStatus('idle', 'Waiting for title detection…');
    return;
  }

  const result = entry.result;

  if (!result.found) {
    setStatus('ok', 'No results for this title');
    return;
  }

  const { enabledTopics = [] } = await chrome.storage.sync.get({ enabledTopics: [] });
  const enabledSet = new Set(enabledTopics);
  const matching = (result.triggers ?? []).filter((t) => enabledSet.has(t.topicId));

  titleText.textContent = result.matchedTitle ?? 'Unknown title';
  titleText.style.display = 'block';

  if (matching.length === 0) {
    setStatus('ok', 'No flagged triggers found');
    triggerCount.style.display = 'none';
  } else {
    setStatus('warn', `${matching.length} trigger${matching.length > 1 ? 's' : ''} flagged`);
    triggerCount.textContent = matching.map((t) => t.name).join(' · ');
    triggerCount.style.display = 'block';
  }
}

function setStatus(type, text) {
  statusDot.className = 'status-dot';
  if (type === 'ok') statusDot.classList.add('dot-ok');
  else if (type === 'warn') statusDot.classList.add('dot-warn');
  else if (type === 'missing') statusDot.classList.add('dot-missing');
  else statusDot.classList.add('dot-idle');
  statusText.textContent = text;
}

render();
