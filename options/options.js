const apiKeyInput = document.getElementById('api-key');
const saveBtn = document.getElementById('btn-save');
const saveStatus = document.getElementById('save-status');
const topicsContainer = document.getElementById('topics-container');
const topicsStatus = document.getElementById('topics-status');
const topicSearch = document.getElementById('topic-search');
const noResults = document.getElementById('no-results');
const btnSelectAll = document.getElementById('btn-select-all');
const btnSelectNone = document.getElementById('btn-select-none');
const btnRefresh = document.getElementById('btn-refresh-topics');
const btnClearCache = document.getElementById('btn-clear-cache');

let allTopics = [];
let enabledTopics = new Set();
const collapsedCategories = new Set();

// ---------------------------------------------------------------------------
// Load saved prefs
// ---------------------------------------------------------------------------

async function loadPrefs() {
  const prefs = await chrome.storage.sync.get({
    apiKey: '',
    enabledTopics: [],
    warningMode: 'specific',
  });

  apiKeyInput.value = prefs.apiKey;
  enabledTopics = new Set(prefs.enabledTopics);

  for (const radio of document.querySelectorAll('input[name="warning-mode"]')) {
    radio.checked = radio.value === prefs.warningMode;
  }
}

// ---------------------------------------------------------------------------
// Topics
// ---------------------------------------------------------------------------

async function loadTopics(forceRefresh = false) {
  topicsStatus.textContent = 'Loading…';
  topicsContainer.innerHTML = '';

  if (forceRefresh) {
    allTopics = (await sendMessage({ type: 'REFRESH_TOPICS' }))?.topics ?? [];
  } else {
    allTopics = (await sendMessage({ type: 'GET_TOPICS' }))?.topics ?? [];
    if (allTopics.length === 0) {
      allTopics = (await sendMessage({ type: 'REFRESH_TOPICS' }))?.topics ?? [];
    }
  }

  if (allTopics.length === 0) {
    topicsStatus.textContent = '';
    topicsContainer.innerHTML =
      '<p style="color:#999;font-size:13px">No topics yet. Visit a title on Amazon Prime Video first — the extension will populate this list automatically.</p>';
    return;
  }

  topicsStatus.textContent = `${allTopics.length} topics`;
  renderTopics();
}

function renderTopics() {
  topicsContainer.innerHTML = '';

  const categories = new Map();
  for (const topic of allTopics) {
    if (topic.isVisible === false) continue;
    const cat = topic.TopicCategory?.name ?? 'Other';
    if (!categories.has(cat)) categories.set(cat, []);
    categories.get(cat).push(topic);
  }

  const sortedCats = [...categories.keys()].sort((a, b) => {
    if (a === 'Other') return 1;
    if (b === 'Other') return -1;
    return a.localeCompare(b);
  });

  for (const catName of sortedCats) {
    collapsedCategories.add(catName);
    const topics = categories.get(catName);
    topicsContainer.appendChild(buildCategorySection(catName, topics));
  }

  applySearch(topicSearch.value);
}

function buildCategorySection(catName, topics) {
  const section = document.createElement('div');
  section.className = 'topic-category';
  section.dataset.category = catName;

  const header = document.createElement('div');
  header.className = 'category-header';

  const titleSpan = document.createElement('span');
  titleSpan.className = 'category-title';
  titleSpan.textContent = catName;

  const meta = document.createElement('span');
  meta.className = 'category-meta';

  const countSpan = document.createElement('span');
  countSpan.className = 'category-count';
  countSpan.textContent = topics.length;

  const chevron = document.createElement('span');
  chevron.className = 'category-chevron';
  chevron.textContent = '▾';
  if (collapsedCategories.has(catName)) chevron.classList.add('collapsed');

  meta.appendChild(countSpan);
  meta.appendChild(chevron);
  header.appendChild(titleSpan);
  header.appendChild(meta);

  const itemsDiv = document.createElement('div');
  itemsDiv.className = 'category-items';
  if (collapsedCategories.has(catName)) itemsDiv.classList.add('collapsed');

  header.addEventListener('click', () => {
    const isCollapsed = collapsedCategories.has(catName);
    if (isCollapsed) {
      collapsedCategories.delete(catName);
      itemsDiv.classList.remove('collapsed');
      chevron.classList.remove('collapsed');
    } else {
      collapsedCategories.add(catName);
      itemsDiv.classList.add('collapsed');
      chevron.classList.add('collapsed');
    }
  });

  for (const topic of topics) {
    itemsDiv.appendChild(buildTopicItem(topic));
  }

  section.appendChild(header);
  section.appendChild(itemsDiv);
  return section;
}

function buildTopicItem(topic) {
  const row = document.createElement('div');
  row.className = 'topic-item';
  row.dataset.name = (topic.doesName ?? topic.name ?? '').toLowerCase();

  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.id = `topic-${topic.id}`;
  cb.checked = enabledTopics.has(topic.id);
  cb.addEventListener('change', () => {
    if (cb.checked) enabledTopics.add(topic.id);
    else enabledTopics.delete(topic.id);
  });

  const lbl = document.createElement('label');
  lbl.htmlFor = cb.id;
  lbl.textContent = topic.doesName ?? topic.name ?? `Topic ${topic.id}`;

  row.appendChild(cb);
  row.appendChild(lbl);
  return row;
}

// ---------------------------------------------------------------------------
// Live search
// ---------------------------------------------------------------------------

function applySearch(query) {
  const q = query.trim().toLowerCase();
  let anyVisible = false;

  for (const section of topicsContainer.querySelectorAll('.topic-category')) {
    let sectionHasMatch = false;

    for (const item of section.querySelectorAll('.topic-item')) {
      const matches = !q || item.dataset.name.includes(q);
      item.classList.toggle('hidden', !matches);
      if (matches) sectionHasMatch = true;
    }

    section.style.display = sectionHasMatch ? '' : 'none';

    // While searching, expand all visible categories so results are visible
    if (q && sectionHasMatch) {
      section.querySelector('.category-items')?.classList.remove('collapsed');
      section.querySelector('.category-chevron')?.classList.remove('collapsed');
    }

    if (sectionHasMatch) anyVisible = true;
  }

  noResults.style.display = q && !anyVisible ? 'block' : 'none';
}

topicSearch.addEventListener('input', (e) => applySearch(e.target.value));

// ---------------------------------------------------------------------------
// Save
// ---------------------------------------------------------------------------

async function save() {
  saveBtn.disabled = true;
  saveStatus.textContent = '';
  saveStatus.className = '';

  const modeRadio = document.querySelector('input[name="warning-mode"]:checked');

  try {
    await chrome.storage.sync.set({
      apiKey: apiKeyInput.value.trim(),
      enabledTopics: [...enabledTopics],
      warningMode: modeRadio?.value ?? 'specific',
    });
    saveStatus.textContent = 'Saved.';
    setTimeout(() => { saveStatus.textContent = ''; }, 2000);
  } catch (err) {
    saveStatus.textContent = `Error: ${err.message}`;
    saveStatus.className = 'error';
  } finally {
    saveBtn.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function sendMessage(msg) {
  return new Promise((resolve) => chrome.runtime.sendMessage(msg, resolve));
}

function setAllChecked(checked) {
  for (const item of topicsContainer.querySelectorAll('.topic-item')) {
    if (item.classList.contains('hidden')) continue;
    const cb = item.querySelector('input[type="checkbox"]');
    cb.checked = checked;
    const topicId = parseInt(cb.id.replace('topic-', ''), 10);
    if (checked) enabledTopics.add(topicId);
    else enabledTopics.delete(topicId);
  }
}

// ---------------------------------------------------------------------------
// Wire events
// ---------------------------------------------------------------------------

saveBtn.addEventListener('click', save);
btnSelectAll.addEventListener('click', () => setAllChecked(true));
btnSelectNone.addEventListener('click', () => setAllChecked(false));
btnRefresh.addEventListener('click', () => loadTopics(true));
btnClearCache.addEventListener('click', async () => {
  await chrome.storage.local.remove('apiCache');
  saveStatus.textContent = 'Title cache cleared.';
  setTimeout(() => { saveStatus.textContent = ''; }, 2000);
});

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------

(async () => {
  await loadPrefs();
  await loadTopics(false);
})();
