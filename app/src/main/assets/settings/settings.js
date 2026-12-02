/* ════════════════════════════════════════════════════════════
   settings.js — Settings screen logic  ·  Material You
   ════════════════════════════════════════════════════════════ */

'use strict';

// ─────────────────────────────────────────────────────────────
//  Color-wheel ephemeral state
// ─────────────────────────────────────────────────────────────
let _cwHue        = 0;
let _cwSat        = 0.70;
let _cwDragging   = false;
let _cwCtx        = null;
let _cwBound      = false;

// ── Cached wheel bitmap + RAF throttle ───────────────────────
// The static HSL disc is rendered ONCE into _cwWheelCache.
// Every drag frame: clearRect → blit cache (O(1) GPU copy) → draw cursor.
// clearRect is MANDATORY — without it, cursor strokes outside the disc's
// alpha coverage leave ghost rings across frames.
let _cwWheelCache = null;
let _cwAnimFrame  = null;
let _cwLastX      = 0;
let _cwLastY      = 0;
let _cwDragRect   = null;   // getBoundingClientRect cached during drag

// Geometry constants (CSS px — multiplied by DPR at draw time).
// _CW_EDGE_PAD must be ≥ _CW_CURSOR_R + half max stroke width so the
// ring is always fully within the canvas buffer (no clipping).
const _CW_CURSOR_R = 10;   // cursor ring radius (CSS px)
const _CW_EDGE_PAD = 16;   // inset from canvas edge to wheel rim (CSS px)

// ═════════════════════════════════════════════════════════════
//  SCREEN ENTRY POINT
// ═════════════════════════════════════════════════════════════
window.screen_settings = function () {
  // Register hardware-back handler so the Android back button
  // and any navigation pop returns via the history stack.
  // No top back button is injected and the bottom nav stays visible.
  window._lwScreenBackHandlers['settings'] = function () {
    _goBack();
    return true;
  };

  const elUser   = document.getElementById('settingsUsername');
  const elKey    = document.getElementById('settingsApiKey');
  const elSecret = document.getElementById('settingsApiSecret');
  const importUser = document.getElementById('historyImportUsername');
  if (elUser)   elUser.value   = state.username   || '';
  if (elKey)    elKey.value    = state.apiKey      || '';
  if (elSecret) elSecret.value = state.apiSecret   || '';
  if (importUser) importUser.value = state.username || '';

  _refreshToggles();
  _refreshPaletteActive();
  _refreshSeenCount();
  _refreshApiSection();
  _refreshHistoryImportCount();
};

// ─────────────────────────────────────────────────────────────
//  Back navigation
// ─────────────────────────────────────────────────────────────
function _goBack() {
  document.body.classList.remove('settings-open');
  delete window._lwScreenBackHandlers['settings'];
  _stopScrobbleDayTicker();
  // Pop nav history stack if possible, otherwise fall back to home
  if (typeof _navHistory !== 'undefined' && _navHistory.length > 0) {
    const prev = _navHistory.pop();
    navigateTo(prev, { isBack: true });
  } else {
    navigateTo('home', { isBack: true });
  }
}

// ─────────────────────────────────────────────────────────────
//  Refresh helpers
// ─────────────────────────────────────────────────────────────
function _refreshToggles() {
  _setToggle('amoledToggle',        document.body.classList.contains('amoled-mode'));
  _setToggle('dynamicThemeToggle',  state.accentMode === 'dynamic');
  _setToggle('itunesArtworkToggle', localStorage.getItem('lw_use_itunes') !== '0');
  _setToggle('lbzArtworkToggle',    localStorage.getItem('lw_use_lbz')    !== '0');
}

function _setToggle(id, active) {
  const el = document.getElementById(id);
  if (el) el.classList.toggle('active', !!active);
}

function _refreshPaletteActive() {
  document.querySelectorAll('.palette-card').forEach(c => c.classList.remove('active'));
  const mode = state.accentMode;
  if (mode === 'monochrome') {
    const mono = document.getElementById('paletteMono');
    if (mono) mono.classList.add('active');
    return;
  }
  if (mode === 'custom') {
    const custom = document.getElementById('paletteCustom');
    if (custom) custom.classList.add('active');
    return;
  }
  if (mode === 'dynamic') return;
  if (state.accentColor) {
    const { h } = _settHexToHsl(state.accentColor);
    let bestCard = null, bestDiff = 999;
    document.querySelectorAll('.palette-card[data-hue]').forEach(card => {
      const hue  = parseInt(card.dataset.hue, 10);
      const diff = Math.min(Math.abs(hue - h), 360 - Math.abs(hue - h));
      if (diff < bestDiff) { bestDiff = diff; bestCard = card; }
    });
    if (bestCard && bestDiff < 30) bestCard.classList.add('active');
  }
}

function _refreshSeenCount() {
  const sc = document.getElementById('seenCount');
  if (sc) sc.textContent = getSeenTracksCount().toLocaleString();
}

// ─────────────────────────────────────────────────────────────
//  API section — show inputs OR logged-in state
// ─────────────────────────────────────────────────────────────
function _refreshApiSection() {
  const loggedIn   = !!(state.username && state.apiKey && state.apiSecret);
  const inputsEl   = document.getElementById('apiInputsSection');
  const loggedInEl = document.getElementById('apiLoggedInSection');
  const headerEl   = document.getElementById('apiConfigHeader');
  const userLabel  = document.getElementById('apiLoggedInUser');
  if (inputsEl)   inputsEl.classList.toggle('hidden', loggedIn);
  if (loggedInEl) loggedInEl.classList.toggle('hidden', !loggedIn);
  if (headerEl)   headerEl.classList.toggle('hidden', loggedIn);
  if (userLabel)  userLabel.textContent = state.username || '';

  if (loggedIn) {
    _refreshScrobblingDuration();
    _startScrobbleDayTicker();
  } else {
    _stopScrobbleDayTicker();
    const scrobEl = document.getElementById('apiSignedInScrobbling');
    if (scrobEl) scrobEl.textContent = '';
  }
}

// ─────────────────────────────────────────────────────────────
//  "Scrobbling for N days" — live day count under the username
//
//  The Last.fm registration date never changes, so it's fetched via
//  user.getInfo AT MOST ONCE per username and cached indefinitely in
//  localStorage. Every subsequent render (including the once-an-hour
//  tick that keeps the day count current) recomputes the day count
//  from that cached timestamp — no repeat network requests.
// ─────────────────────────────────────────────────────────────
const LW_SCROBBLE_CACHE_KEY = 'lw_registered_cache';
let _scrobbleDayTicker = null;

function _readScrobbleCache() {
  try { return JSON.parse(localStorage.getItem(LW_SCROBBLE_CACHE_KEY) || 'null'); }
  catch { return null; }
}

function _renderScrobblingDays(registeredUnixtime) {
  const el = document.getElementById('apiSignedInScrobbling');
  if (!el) return;
  if (!registeredUnixtime) { el.textContent = ''; return; }
  const days = Math.max(0, Math.floor((Date.now() - registeredUnixtime * 1000) / 86400000));
  el.textContent = `Scrobbling for ${days.toLocaleString()} day${days === 1 ? '' : 's'}`;
}

async function _refreshScrobblingDuration() {
  const el = document.getElementById('apiSignedInScrobbling');
  if (!el || !state.username) return;

  const cache = _readScrobbleCache();
  if (cache && cache.username === state.username && cache.registeredUnixtime) {
    _renderScrobblingDays(cache.registeredUnixtime);
    return; // already cached — no API call needed
  }

  // No valid cache for this username yet — fetch once, then cache forever.
  try {
    const data = await lfmCall({ method: 'user.getinfo', user: state.username });
    const ts = parseInt(data?.user?.registered?.unixtime, 10);
    if (ts && !isNaN(ts)) {
      localStorage.setItem(LW_SCROBBLE_CACHE_KEY, JSON.stringify({ username: state.username, registeredUnixtime: ts }));
      _renderScrobblingDays(ts);
    }
  } catch (e) {
    // Secondary stat — fail silently, no toast, keep the UI clean.
    console.warn('[Settings] Could not load scrobbling duration:', e.message);
  }
}

function _startScrobbleDayTicker() {
  _stopScrobbleDayTicker();
  // Hourly is plenty to catch the local-midnight day rollover without
  // ever making a repeat network request — the tick just re-reads cache.
  _scrobbleDayTicker = setInterval(() => {
    const cache = _readScrobbleCache();
    if (cache && cache.username === state.username && cache.registeredUnixtime) {
      _renderScrobblingDays(cache.registeredUnixtime);
    }
  }, 60 * 60 * 1000);
}

function _stopScrobbleDayTicker() {
  if (_scrobbleDayTicker) {
    clearInterval(_scrobbleDayTicker);
    _scrobbleDayTicker = null;
  }
}

function logoutApiCredentials() {
  showModal(
    'Remove API Credentials?',
    'This will clear your username, API key and secret. Playlists and history are kept.',
    () => {
      state.username  = '';
      state.apiKey    = '';
      state.apiSecret = '';
      localStorage.removeItem('lw_username');
      localStorage.removeItem('lw_apikey');
      localStorage.removeItem('lw_apisecret');
      localStorage.removeItem(LW_SCROBBLE_CACHE_KEY);
      const elUser   = document.getElementById('settingsUsername');
      const elKey    = document.getElementById('settingsApiKey');
      const elSecret = document.getElementById('settingsApiSecret');
      if (elUser)   elUser.value   = '';
      if (elKey)    elKey.value    = '';
      if (elSecret) elSecret.value = '';
      _refreshApiSection();
      showToast('Credentials removed', 'success');
    }
  );
}

window.screen_settings_refreshAuth = function () {
  if (state.currentPage !== 'settings') return;
  _refreshToggles();
  _refreshPaletteActive();
};

// ═════════════════════════════════════════════════════════════
//  PUBLIC HANDLERS
// ═════════════════════════════════════════════════════════════

function saveApiCredentials() {
  const u  = (document.getElementById('settingsUsername')?.value  || '').trim();
  const ak = (document.getElementById('settingsApiKey')?.value    || '').trim();
  const as = (document.getElementById('settingsApiSecret')?.value || '').trim();
  if (!u)  { showToast('Username is required',    'error'); return; }
  if (!ak) { showToast('API Key is required',     'error'); return; }
  if (!as) { showToast('API Secret is required',  'error'); return; }
  state.username   = u;
  state.apiKey     = ak;
  state.apiSecret  = as;
  localStorage.setItem('lw_username',  u);
  localStorage.setItem('lw_apikey',    ak);
  localStorage.setItem('lw_apisecret', as);
  showToast('API credentials saved \u2713', 'success');
  _refreshApiSection();
}

function toggleAmoled() {
  const isOn = document.body.classList.toggle('amoled-mode');
  localStorage.setItem('lw_amoled', isOn ? '1' : '0');
  _setToggle('amoledToggle', isOn);
  if (state.accentMode === 'monochrome') {
    _applyMonochromeScheme();
  } else {
    applyAccent(state.accentColor, state.accentLight, false);
  }
}

function toggleDynamicTheme() {
  if (state.accentMode === 'dynamic') {
    state.accentMode = 'manual';
    localStorage.setItem('lw_accentMode', 'manual');
    applyAccent(state.accentColor, state.accentLight, false);
    _setToggle('dynamicThemeToggle', false);
    _refreshPaletteActive();
  } else {
    const ok = applyDynamicAccent(/*save=*/true);
    _setToggle('dynamicThemeToggle', ok);
    if (ok) _refreshPaletteActive();
  }
}

function toggleItunesArtwork() {
  const wasOn = localStorage.getItem('lw_use_itunes') !== '0';
  const next  = !wasOn;
  localStorage.setItem('lw_use_itunes', next ? '1' : '0');
  _setToggle('itunesArtworkToggle', next);
}

function toggleLbzArtwork() {
  const wasOn = localStorage.getItem('lw_use_lbz') !== '0';
  const next  = !wasOn;
  localStorage.setItem('lw_use_lbz', next ? '1' : '0');
  _setToggle('lbzArtworkToggle', next);
}

function setPaletteAccent(hue) {
  const hex  = _settHslToHex(hue, 0.65, 0.52);
  const hexL = _settHslToHex(hue, 0.65, 0.72);
  state.accentMode = 'manual';
  applyAccent(hex, hexL, /*save=*/true);
  _refreshPaletteActive();
}

function setMonochromeAccent() {
  state.accentMode = 'monochrome';
  localStorage.setItem('lw_accentMode', 'monochrome');
  _applyMonochromeScheme();
  _refreshPaletteActive();
  _setToggle('dynamicThemeToggle', false);
}

function clearSeenTracksUI() {
  clearSeenTracks();
  _refreshSeenCount();
}

function clearAllData() {
  if (_historyImportRunning) { showToast('Stop the history import before clearing data', 'error'); return; }
  showModal(
    'Clear All Data',
    'This will remove your credentials, playlists, imported listening history, and all cached data. Are you sure?',
    () => {
      localStorage.clear();
      _deleteImportedHistory().then(() => _refreshHistoryImportCount()).catch(() => {});
      state.username   = '';
      state.apiKey     = '';
      state.apiSecret  = '';
      state.sessionKey = '';
      loadSettings();
      _stopScrobbleDayTicker();
      const elUser   = document.getElementById('settingsUsername');
      const elKey    = document.getElementById('settingsApiKey');
      const elSecret = document.getElementById('settingsApiSecret');
      const elScrob  = document.getElementById('apiSignedInScrobbling');
      if (elUser)   elUser.value   = '';
      if (elKey)    elKey.value    = '';
      if (elSecret) elSecret.value = '';
      if (elScrob)  elScrob.textContent = '';
      _refreshToggles();
      _refreshPaletteActive();
      _refreshSeenCount();
      showToast('All data cleared', 'success');
    }
  );
}

// ═════════════════════════════════════════════════════════════
//  LISTENING HISTORY IMPORT
//  Public website pages require no API key. An optional API source is
//  available for eligible keys. Plays are saved in IndexedDB and can
//  be sent to ListenBrainz in historical batches.
// ═════════════════════════════════════════════════════════════

const LW_HISTORY_DB_NAME = 'lastwave-listening-history';
const LW_HISTORY_STORE = 'plays';
const LW_HISTORY_BATCH_SIZE = 200;
let _historyDbPromise = null;
let _historyImportRunning = false;
let _historyImportCancelled = false;
let _savedHistoryPage = 0;

function cancelHistoryImport() {
  _historyImportCancelled = true;
  Platform.closePublicLastFmHistoryBrowser();
  _historyProgress('Stopping import. Already saved listens will be kept.');
}

function _checkHistoryImportCancelled() {
  if (_historyImportCancelled) throw new Error('Import cancelled');
}

function _openHistoryDb() {
  if (_historyDbPromise) return _historyDbPromise;
  _historyDbPromise = new Promise((resolve, reject) => {
    if (!window.indexedDB) {
      reject(new Error('This device does not support local history storage.'));
      return;
    }
    const request = indexedDB.open(LW_HISTORY_DB_NAME, 2);
    request.onupgradeneeded = () => {
      const db = request.result;
      let store;
      if (!db.objectStoreNames.contains(LW_HISTORY_STORE)) {
        store = db.createObjectStore(LW_HISTORY_STORE, { keyPath: 'id' });
        store.createIndex('lbzSynced', 'lbzSynced', { unique: false });
      } else {
        store = request.transaction.objectStore(LW_HISTORY_STORE);
      }
      if (!store.indexNames.contains('timestamp')) store.createIndex('timestamp', 'timestamp', { unique: false });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Could not open local history storage.'));
  }).catch(error => {
    _historyDbPromise = null;
    throw error;
  });
  return _historyDbPromise;
}

function _deleteImportedHistory() {
  const closeCurrent = _historyDbPromise
    ? _historyDbPromise.then(db => db.close()).catch(() => {})
    : Promise.resolve();
  _historyDbPromise = null;
  return closeCurrent.then(() => new Promise((resolve, reject) => {
    if (!window.indexedDB) { resolve(); return; }
    const request = indexedDB.deleteDatabase(LW_HISTORY_DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error || new Error('Could not clear imported history.'));
    request.onblocked = () => reject(new Error('Close other LastWave screens before clearing history.'));
  }));
}

function _historyProgress(message, isError) {
  const el = document.getElementById('historyImportProgress');
  if (!el) return;
  el.textContent = message || '';
  el.classList.toggle('hidden', !message);
  el.classList.toggle('history-import-error', !!isError);
}

function _setHistoryImportBusy(busy) {
  _historyImportRunning = !!busy;
  if (busy) _historyImportCancelled = false;
  ['historyImportUsernameButton', 'historyImportFileButton', 'historyImportSyncButton'].forEach(id => {
    const button = document.getElementById(id);
    if (button) button.disabled = !!busy;
  });
  document.getElementById('historyImportCancelButton')?.classList.toggle('hidden', !busy);
}

async function _refreshHistoryImportCount() {
  const el = document.getElementById('historyImportCount');
  if (!el) return;
  try {
    const db = await _openHistoryDb();
    const tx = db.transaction(LW_HISTORY_STORE, 'readonly');
    const store = tx.objectStore(LW_HISTORY_STORE);
    const totalRequest = store.count();
    const pendingRequest = store.index('lbzSynced').count(IDBKeyRange.only(0));
    const [total, pending] = await Promise.all([
      new Promise((resolve, reject) => {
        totalRequest.onsuccess = () => resolve(totalRequest.result);
        totalRequest.onerror = () => reject(totalRequest.error);
      }),
      new Promise((resolve, reject) => {
        pendingRequest.onsuccess = () => resolve(pendingRequest.result);
        pendingRequest.onerror = () => reject(pendingRequest.error);
      })
    ]);
    el.textContent = total
      ? `Saved on this device: ${total.toLocaleString()} listens · Waiting for ListenBrainz: ${pending.toLocaleString()}`
      : 'No imported listening history saved yet.';
  } catch (error) {
    el.textContent = error.message;
  }
}

async function showSavedListeningHistory(direction = 0) {
  const container = document.getElementById('savedListeningHistory');
  const list = document.getElementById('savedListeningHistoryList');
  if (!container || !list) return;
  _savedHistoryPage = direction ? Math.max(0, _savedHistoryPage + direction) : 0;
  const page = _savedHistoryPage;
  const pageSize = 25;
  container.classList.remove('hidden');
  list.textContent = 'Loading saved history…';
  try {
    const db = await _openHistoryDb();
    const records = await new Promise((resolve, reject) => {
      const tx = db.transaction(LW_HISTORY_STORE, 'readonly');
      const cursorRequest = tx.objectStore(LW_HISTORY_STORE).index('timestamp').openCursor(null, 'prev');
      const result = [];
      let skipped = false;
      cursorRequest.onsuccess = () => {
        const cursor = cursorRequest.result;
        if (!cursor || result.length > pageSize) { resolve(result); return; }
        if (!skipped && page > 0) { skipped = true; cursor.advance(page * pageSize); return; }
        result.push(cursor.value);
        cursor.continue();
      };
      cursorRequest.onerror = () => reject(cursorRequest.error || new Error('Could not read saved history.'));
    });
    if (page !== _savedHistoryPage) return;
    list.textContent = records.length ? '' : 'No saved listens on this page.';
    records.slice(0, pageSize).forEach(record => {
      const row = document.createElement('div');
      row.className = 'saved-history-row';
      row.setAttribute('role', 'listitem');
      const title = document.createElement('div');
      title.className = 'saved-history-track';
      title.textContent = record.track;
      const detail = document.createElement('div');
      detail.className = 'saved-history-detail';
      detail.textContent = `${record.artist} · ${new Date(record.timestamp * 1000).toLocaleString()}` +
        (record.timestampPrecision === 'minute' ? ' · minute precision' : '');
      row.appendChild(title);
      row.appendChild(detail);
      list.appendChild(row);
    });
    document.getElementById('savedHistoryNewer').disabled = page === 0;
    document.getElementById('savedHistoryOlder').disabled = records.length <= pageSize;
  } catch (error) {
    list.textContent = error.message;
  }
}

function _historyValue(value) {
  if (value == null) return '';
  if (typeof value === 'string' || typeof value === 'number') return String(value).trim();
  if (typeof value === 'object') {
    return String(value.name || value['#text'] || value.text || '').trim();
  }
  return '';
}

function _historyTimestamp(value) {
  if (value && typeof value === 'object') {
    value = value.uts || value['@uts'] || value.timestamp || value['#text'];
  }
  if (value == null || value === '') return 0;
  const numeric = Number(value);
  if (Number.isFinite(numeric) && numeric > 0) return Math.floor(numeric > 9999999999 ? numeric / 1000 : numeric);
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : 0;
}

function _normaliseHistoryTrack(raw, username) {
  if (!raw || typeof raw !== 'object' || (raw['@attr'] && raw['@attr'].nowplaying === 'true')) return null;
  const artist = _historyValue(raw.artist || raw.artist_name);
  const name = _historyValue(raw.name || raw.track || raw.recording_name);
  const timestamp = _historyTimestamp(raw.date || raw.timestamp || raw.uts || raw.listened_at);
  if (!artist || !name || !timestamp) return null;

  const album = _historyValue(raw.album || raw.release_name);
  const artistMbid = _historyValue(raw.artist?.mbid || raw.artist_mbid);
  const trackMbid = _historyValue(raw.mbid || raw.recording_mbid);
  const albumMbid = _historyValue(raw.album?.mbid || raw.album_mbid || raw.release_mbid);
  const identity = [timestamp, artist.toLowerCase(), name.toLowerCase(), album.toLowerCase()];
  if (raw.source === 'lastfm-website' && raw.timestampPrecision === 'minute') {
    identity.push('minute', Number(raw.occurrence) || 0);
  }
  const id = JSON.stringify(identity);
  return {
    id,
    username: String(username || '').trim(),
    timestamp,
    artist,
    track: name,
    album,
    artistMbid,
    trackMbid,
    albumMbid,
    url: _historyValue(raw.url),
    source: raw.source === 'lastfm-website' ? 'lastfm-website' : 'export-or-api',
    timestampPrecision: raw.timestampPrecision === 'minute' ? 'minute' : 'second',
    lbzSynced: 0
  };
}

function _normaliseHistoryTracks(rawTracks, username) {
  const unique = new Map();
  (Array.isArray(rawTracks) ? rawTracks : [rawTracks]).forEach(raw => {
    const track = _normaliseHistoryTrack(raw, username);
    if (track && !unique.has(track.id)) unique.set(track.id, track);
  });
  return [...unique.values()];
}

function _collectJsonHistoryTracks(value, result) {
  if (Array.isArray(value)) {
    value.forEach(item => _collectJsonHistoryTracks(item, result));
    return;
  }
  if (!value || typeof value !== 'object') return;
  if ((value.name || value.track || value.recording_name) && value.artist && (value.date || value.timestamp || value.uts || value.listened_at)) {
    result.push(value);
    return;
  }
  if (value.recenttracks && value.recenttracks.track) {
    _collectJsonHistoryTracks(value.recenttracks.track, result);
    return;
  }
  if (value.track) _collectJsonHistoryTracks(value.track, result);
}

function _parseHistoryJson(text) {
  const parsed = JSON.parse(text);
  const tracks = [];
  _collectJsonHistoryTracks(parsed, tracks);
  return tracks;
}

function _parseHistoryCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') { row.push(field); field = ''; }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some(cell => cell.trim())) rows.push(row);
      row = [];
    } else field += char;
  }
  if (field || row.length) { row.push(field); if (row.some(cell => cell.trim())) rows.push(row); }
  if (rows.length < 2) throw new Error('The CSV has no scrobble rows.');

  const headers = rows[0].map(value => value.trim().toLowerCase());
  const index = key => headers.indexOf(key);
  const column = (cells, key) => index(key) >= 0 ? cells[index(key)] : '';
  if (index('artist') < 0 || (index('track') < 0 && index('name') < 0)) {
    throw new Error('The CSV needs artist and track columns.');
  }
  return rows.slice(1).map(cells => {
    const uts = column(cells, 'uts');
    return {
      artist: column(cells, 'artist'),
      name: column(cells, 'track') || column(cells, 'name'),
      album: column(cells, 'album'),
      artist_mbid: column(cells, 'artist_mbid'),
      album_mbid: column(cells, 'album_mbid'),
      mbid: column(cells, 'track_mbid') || column(cells, 'mbid'),
      timestamp: uts || column(cells, 'timestamp') || column(cells, 'utc_time') || column(cells, 'date')
    };
  });
}

function _xmlChildText(parent, tag) {
  const child = Array.from(parent.children || []).find(node => node.tagName.toLowerCase() === tag.toLowerCase());
  return child ? child.textContent.trim() : '';
}

function _parseHistoryXml(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('The XML file could not be read.');
  const nodes = Array.from(doc.getElementsByTagName('track'));
  return nodes.map(node => {
    const date = Array.from(node.children).find(child => child.tagName.toLowerCase() === 'date');
    const artist = Array.from(node.children).find(child => child.tagName.toLowerCase() === 'artist');
    const album = Array.from(node.children).find(child => child.tagName.toLowerCase() === 'album');
    const mbid = Array.from(node.children).find(child => child.tagName.toLowerCase() === 'mbid');
    return {
      name: _xmlChildText(node, 'name'),
      artist: artist ? artist.textContent.trim() : '',
      artist_mbid: artist?.getAttribute('mbid') || '',
      album: album ? album.textContent.trim() : '',
      album_mbid: album?.getAttribute('mbid') || '',
      mbid: mbid ? mbid.textContent.trim() : '',
      timestamp: date?.getAttribute('uts') || date?.textContent || ''
    };
  });
}

function _parseHistoryFile(file, text) {
  const trimmed = text.trimStart();
  const lowerName = file.name.toLowerCase();
  if (lowerName.endsWith('.json') || trimmed.startsWith('{') || trimmed.startsWith('[')) return _parseHistoryJson(text);
  if (lowerName.endsWith('.xml') || trimmed.startsWith('<')) return _parseHistoryXml(text);
  return _parseHistoryCsv(text);
}

function triggerHistoryImportFile() {
  const input = document.getElementById('historyImportFileInput');
  if (input) { input.value = ''; input.click(); }
}

function handleHistoryImportFileSelected(event) {
  const file = event.target.files && event.target.files[0];
  if (!file) return;
  if (file.size > 100 * 1024 * 1024) {
    showToast('Choose an export smaller than 100 MB', 'error');
    event.target.value = '';
    return;
  }
  if (_historyImportRunning) return;
  _setHistoryImportBusy(true);
  const reader = new FileReader();
  reader.onerror = () => {
    _setHistoryImportBusy(false);
    event.target.value = '';
    showToast('Could not read that export file', 'error');
  };
  reader.onload = async () => {
    try {
      const username = (document.getElementById('historyImportUsername')?.value || state.username || '').trim();
      const rawTracks = _parseHistoryFile(file, String(reader.result || ''));
      const tracks = _normaliseHistoryTracks(rawTracks, username);
      if (!tracks.length) throw new Error('No dated scrobbles were found in this file.');
      const syncWanted = !!document.getElementById('historyImportListenBrainz')?.checked;
      const token = (document.getElementById('historyImportListenBrainzToken')?.value || '').trim();
      if (syncWanted && !token) throw new Error('Enter your ListenBrainz user token, or turn off ListenBrainz sync.');
      const stats = await _importHistoryRecords(tracks, username, syncWanted ? token : '', file.name);
      _finishHistoryImport(stats, file.name);
    } catch (error) {
      _historyProgress(error.message, true);
      showToast('Import failed: ' + error.message, 'error');
    } finally {
      _setHistoryImportBusy(false);
      event.target.value = '';
      _refreshHistoryImportCount();
    }
  };
  reader.readAsText(file);
}

async function _saveHistoryBatch(records, username) {
  const db = await _openHistoryDb();
  const unique = new Map();
  records.forEach(record => unique.set(record.id, { ...record, username: record.username || username || '', lbzSynced: 0 }));
  return new Promise((resolve, reject) => {
    const tx = db.transaction(LW_HISTORY_STORE, 'readwrite');
    const store = tx.objectStore(LW_HISTORY_STORE);
    const inserted = [];
    unique.forEach(record => {
      const get = store.get(record.id);
      get.onsuccess = () => {
        if (!get.result) {
          store.add(record);
          inserted.push(record);
        }
      };
    });
    tx.oncomplete = () => resolve(inserted);
    tx.onerror = () => reject(tx.error || new Error('Could not save this history page.'));
    tx.onabort = () => reject(tx.error || new Error('Could not save this history page.'));
  });
}

async function _markHistorySynced(records) {
  if (!records.length) return;
  const db = await _openHistoryDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(LW_HISTORY_STORE, 'readwrite');
    const store = tx.objectStore(LW_HISTORY_STORE);
    records.forEach(record => {
      const get = store.get(record.id);
      get.onsuccess = () => {
        if (!get.result) return;
        const saved = get.result;
        saved.lbzSynced = 1;
        store.put(saved);
      };
    });
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error || new Error('Could not update ListenBrainz sync status.'));
  });
}

async function _submitHistoryToListenBrainz(records, token) {
  const payload = records.map(record => {
    const additionalInfo = {};
    if (record.artistMbid) additionalInfo.artist_mbids = [record.artistMbid];
    if (record.trackMbid) additionalInfo.recording_mbid = record.trackMbid;
    if (record.albumMbid) additionalInfo.release_mbid = record.albumMbid;
    return {
      listened_at: record.timestamp,
      track_metadata: {
        artist_name: record.artist,
        recording_name: record.track,
        ...(record.album ? { release_name: record.album } : {}),
        ...(Object.keys(additionalInfo).length ? { additional_info: additionalInfo } : {})
      }
    };
  });
  const response = await fetch('https://api.listenbrainz.org/1/submit-listens', {
    method: 'POST',
    headers: {
      'Authorization': `Token ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ listen_type: 'import', payload })
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.status === 'error') {
    throw new Error(result.error || result.message || `ListenBrainz returned HTTP ${response.status}.`);
  }
}

async function _importHistoryRecords(tracks, username, token, label) {
  const stats = { saved: 0, duplicates: 0, synced: 0, syncError: '' };
  let syncing = !!token;
  for (let offset = 0; offset < tracks.length; offset += LW_HISTORY_BATCH_SIZE) {
    _checkHistoryImportCancelled();
    const batch = tracks.slice(offset, offset + LW_HISTORY_BATCH_SIZE);
    const inserted = await _saveHistoryBatch(batch, username);
    stats.saved += inserted.length;
    stats.duplicates += batch.length - inserted.length;
    if (syncing && inserted.length) {
      try {
        await _submitHistoryToListenBrainz(inserted, token);
        await _markHistorySynced(inserted);
        stats.synced += inserted.length;
      } catch (error) {
        stats.syncError = error.message;
        syncing = false;
      }
    }
    _historyProgress(`${label}: saved ${Math.min(offset + batch.length, tracks.length).toLocaleString()} of ${tracks.length.toLocaleString()} listens…`);
  }
  return stats;
}

function _mergeHistoryStats(target, source) {
  target.saved += source.saved;
  target.duplicates += source.duplicates;
  target.synced += source.synced;
  if (source.syncError && !target.syncError) target.syncError = source.syncError;
  return target;
}

function _finishHistoryImport(stats, label) {
  const message = `${label}: ${stats.saved.toLocaleString()} saved, ${stats.duplicates.toLocaleString()} duplicates skipped` +
    (stats.synced ? `, ${stats.synced.toLocaleString()} sent to ListenBrainz` : '');
  if (stats.syncError) {
    _historyProgress(`${message}. ListenBrainz sync stopped: ${stats.syncError}. Saved listens remain queued for sync.`, true);
    showToast('History saved locally; ListenBrainz sync needs attention', 'error');
  } else {
    _historyProgress(message);
    showToast('Listening history imported ✓', 'success');
  }
}

async function _lastFmRecentTracksPage(username, apiKey, page) {
  const url = new URL(LASTFM_BASE);
  const params = {
    method: 'user.getRecentTracks', user: username, api_key: apiKey,
    format: 'json', limit: 200, page
  };
  Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value));
  const response = await fetch(url.toString());
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) {
    if (Number(data.error) === 33) {
      throw new Error('Last.fm requires an active Pro subscription for this API key’s owner. Choose Website import or an export file instead.');
    }
    const detail = data.message || `HTTP ${response.status}`;
    throw new Error(data.error ? `Last.fm: ${detail}` : `Last.fm request failed (${detail}).`);
  }
  return data.recenttracks || {};
}

async function importLastFmHistoryByUsername() {
  if (_historyImportRunning) return;
  const username = (document.getElementById('historyImportUsername')?.value || '').trim();
  if (!username) { showToast('Enter a Last.fm username', 'error'); return; }
  const website = document.getElementById('historyImportSource')?.value !== 'api';
  const apiKey = website ? '' : (Platform.getLastFmImportApiKey() || state.apiKey || '').trim();
  if (!website && !apiKey) {
    _historyProgress('No Last.fm API key is configured. Choose Website to import public history without a key, or import an export file.', true);
    showToast('Choose Website import to continue without an API key', 'error');
    return;
  }
  const syncWanted = !!document.getElementById('historyImportListenBrainz')?.checked;
  const token = (document.getElementById('historyImportListenBrainzToken')?.value || '').trim();
  if (syncWanted && !token) { showToast('Enter your ListenBrainz user token', 'error'); return; }

  _setHistoryImportBusy(true);
  _historyProgress(`Opening Last.fm ${website ? 'public history' : 'API'} for ${username}…`);
  const stats = { saved: 0, duplicates: 0, synced: 0, syncError: '' };
  const minuteOccurrences = new Map();
  let totalPages = 1;
  let syncToken = syncWanted ? token : '';
  try {
    for (let page = 1; page <= totalPages; page++) {
      _checkHistoryImportCancelled();
      let response;
      if (website) {
        _historyProgress(`Reading Last.fm website page ${page} of ${totalPages}…`);
        const html = await Platform.readPublicLastFmHistoryPage(username, page);
        _checkHistoryImportCancelled();
        response = LastFmHistoryParser.parse(html, username, page);
      } else {
        response = await _lastFmRecentTracksPage(username, apiKey, page);
      }
      const attr = response['@attr'] || {};
      if (website || page === 1) totalPages = Math.max(totalPages, parseInt(attr.totalPages, 10) || 1);
      const raw = response.track == null ? [] : (Array.isArray(response.track) ? response.track : [response.track]);
      if (website) raw.forEach(track => {
        if (track.timestampPrecision !== 'minute') return;
        const key = JSON.stringify([track.timestamp, track.artist.toLowerCase(), track.name.toLowerCase()]);
        track.occurrence = minuteOccurrences.get(key) || 0;
        minuteOccurrences.set(key, track.occurrence + 1);
      });
      const tracks = _normaliseHistoryTracks(raw, username);
      if (!tracks.length && page === 1) throw new Error('No dated scrobbles found for that username.');
      const pageStats = await _importHistoryRecords(tracks, username, syncToken, `Last.fm page ${page}/${totalPages}`);
      _mergeHistoryStats(stats, pageStats);
      if (pageStats.syncError) syncToken = '';
      if (website && !response.hasNext) break;
      if (page < totalPages) await new Promise(resolve => setTimeout(resolve, website ? 1500 : 250));
    }
    _finishHistoryImport(stats, `Last.fm import for ${username}`);
  } catch (error) {
    _historyProgress(`Import stopped: ${error.message}. Already saved listens remain on this device.`, true);
    showToast('Last.fm import stopped: ' + error.message, 'error');
  } finally {
    if (website) Platform.closePublicLastFmHistoryBrowser();
    _setHistoryImportBusy(false);
    _refreshHistoryImportCount();
  }
}

async function _nextUnsyncedHistoryBatch() {
  const db = await _openHistoryDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(LW_HISTORY_STORE, 'readonly');
    const request = tx.objectStore(LW_HISTORY_STORE).index('lbzSynced').openCursor(IDBKeyRange.only(0));
    const records = [];
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor || records.length >= LW_HISTORY_BATCH_SIZE) { resolve(records); return; }
      records.push(cursor.value);
      cursor.continue();
    };
    request.onerror = () => reject(request.error || new Error('Could not read saved listens.'));
  });
}

async function syncImportedHistoryToListenBrainz() {
  if (_historyImportRunning) return;
  const token = (document.getElementById('historyImportListenBrainzToken')?.value || '').trim();
  if (!token) { showToast('Enter your ListenBrainz user token', 'error'); return; }
  _setHistoryImportBusy(true);
  _historyProgress('Checking locally saved listens…');
  try {
    let sent = 0;
    while (true) {
      _checkHistoryImportCancelled();
      const batch = await _nextUnsyncedHistoryBatch();
      if (!batch.length) break;
      await _submitHistoryToListenBrainz(batch, token);
      await _markHistorySynced(batch);
      sent += batch.length;
      _historyProgress(`Sent ${sent.toLocaleString()} listens to ListenBrainz…`);
    }
    _historyProgress(sent ? `ListenBrainz sync complete: ${sent.toLocaleString()} listens sent.` : 'No unsynced listens are waiting.');
    showToast(sent ? 'ListenBrainz sync complete ✓' : 'No listens waiting for sync', 'success');
  } catch (error) {
    _historyProgress(`ListenBrainz sync stopped: ${error.message}. Remaining listens are still queued.`, true);
    showToast('ListenBrainz sync stopped: ' + error.message, 'error');
  } finally {
    _setHistoryImportBusy(false);
    _refreshHistoryImportCount();
  }
}

// ═════════════════════════════════════════════════════════════
//  BACKUP / RESTORE
//
//  Backup file is a JSON snapshot of the ENTIRE localStorage —
//  The backup also includes imported listening history from IndexedDB.
//
//  File shape:
//  {
//    type: "lastwave-backup", schemaVersion: 1,
//    createdAt: "<ISO date>", appVersion: "1.0.0",
//    data: { "<localStorage key>": "<localStorage value>", ... },
//    history: [ { id, timestamp, artist, track, ... }, ... ]
//  }
// ═════════════════════════════════════════════════════════════

const LW_BACKUP_TYPE           = 'lastwave-backup';
const LW_BACKUP_SCHEMA_VERSION = 1;

async function _readAllImportedHistory() {
  const db = await _openHistoryDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(LW_HISTORY_STORE, 'readonly');
    const request = tx.objectStore(LW_HISTORY_STORE).getAll();
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error || new Error('Could not read imported history.'));
  });
}

async function _replaceImportedHistory(records) {
  const db = await _openHistoryDb();
  const clean = (Array.isArray(records) ? records : []).filter(record =>
    record && typeof record.id === 'string' && typeof record.timestamp === 'number'
      && typeof record.artist === 'string' && typeof record.track === 'string'
  );
  return new Promise((resolve, reject) => {
    const tx = db.transaction(LW_HISTORY_STORE, 'readwrite');
    const store = tx.objectStore(LW_HISTORY_STORE);
    store.clear();
    clean.forEach(record => store.put(record));
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error || new Error('Could not restore imported history.'));
    tx.onabort = () => reject(tx.error || new Error('Could not restore imported history.'));
  });
}

async function backupData() {
  try {
    const snapshot = {};
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      snapshot[key] = localStorage.getItem(key);
    }
    const importedHistory = await _readAllImportedHistory();

    const backup = {
      type: LW_BACKUP_TYPE,
      schemaVersion: LW_BACKUP_SCHEMA_VERSION,
      createdAt: new Date().toISOString(),
      appVersion: '1.0.0',
      data: snapshot,
      history: importedHistory
    };

    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const filename = `lastwave_backup_${stamp}.json`;

    Platform.saveFile(filename, JSON.stringify(backup, null, 2), 'application/json');
  } catch (e) {
    showToast('Backup failed: ' + e.message, 'error');
  }
}

function triggerRestoreData() {
  const input = document.getElementById('restoreFileInput');
  if (input) {
    input.value = ''; // allow re-selecting the same file twice in a row
    input.click();
  }
}

function handleRestoreFileSelected(event) {
  const file = event.target.files && event.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onerror = () => showToast('Could not read that file', 'error');
  reader.onload = () => {
    let parsed;
    try {
      parsed = JSON.parse(reader.result);
    } catch (e) {
      showToast('That file is not a valid backup (bad JSON)', 'error');
      return;
    }

    // ── Validate shape before ever touching localStorage ──────────
    if (!parsed || typeof parsed !== 'object'
        || parsed.type !== LW_BACKUP_TYPE
        || !parsed.data || typeof parsed.data !== 'object') {
      showToast('This file is not a recognised LastWave backup', 'error');
      return;
    }
    if (typeof parsed.schemaVersion === 'number' && parsed.schemaVersion > LW_BACKUP_SCHEMA_VERSION) {
      showToast('This backup was made with a newer version of LastWave', 'error');
      return;
    }

    if (parsed.history != null && !Array.isArray(parsed.history)) {
      showToast('This backup has an invalid listening history section', 'error');
      return;
    }
    const trackCount = Object.keys(parsed.data).length + (parsed.history?.length || 0);
    showModal(
      'Restore Data',
      `This will replace all current saved songs, playlists, preferences and settings with the contents of this backup (${trackCount} item${trackCount === 1 ? '' : 's'}). This cannot be undone. Continue?`,
      () => _applyRestore(parsed.data, parsed.history || [])
    );
  };
  reader.readAsText(file);
}

async function _applyRestore(restoredData, restoredHistory) {
  // Snapshot current data first so a mid-restore failure can be rolled
  // back — the user is never left with a half-applied or empty state.
  const previous = {};
  let previousHistory = null;
  let storageChanged = false;
  let historyChanged = false;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      previous[key] = localStorage.getItem(key);
    }
    previousHistory = await _readAllImportedHistory();

    storageChanged = true;
    localStorage.clear();
    Object.keys(restoredData).forEach(key => {
      const value = restoredData[key];
      localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
    });
    await _replaceImportedHistory(restoredHistory);
    historyChanged = true;

    showToast('Backup restored ✓ Reloading…', 'success');
    setTimeout(() => location.reload(), 900);
  } catch (e) {
    // Roll back to the pre-restore snapshot so nothing is lost.
    try {
      if (storageChanged) {
        localStorage.clear();
        Object.keys(previous).forEach(key => localStorage.setItem(key, previous[key]));
      }
      if (historyChanged && previousHistory) await _replaceImportedHistory(previousHistory);
    } catch (rollbackError) { /* best effort */ }
    showToast('Restore failed — your previous data was kept', 'error');
  }
}

// ═════════════════════════════════════════════════════════════
//  COLOR WHEEL DIALOG  —  COMPLETE REBUILD
//
//  Architecture overview:
//    • HSL disc rendered ONCE into an offscreen canvas (_cwWheelCache).
//      Edge pixels use a 1.5 px alpha feather for a smooth, anti-aliased rim.
//    • Every drag frame:
//        1. clearRect (full canvas) — erase previous cursor + any stray pixels
//        2. drawImage (blit disc cache) — O(1) GPU copy, no JS pixel loop
//        3. Draw single cursor ring at the clamped position
//    • One rAF per display frame (60 fps) — pointer coords stored on event,
//      draw scheduled via requestAnimationFrame, guard prevents double-queuing.
//    • getBoundingClientRect cached at drag-start, released at drag-end —
//      avoids forced layout on every touchmove.
//    • Cursor sat is clamped to [0,1] → cursor centre ≤ R from wheel centre,
//      ring strokes always inside canvas thanks to _CW_EDGE_PAD margin.
//    • Dialog stays centred via flex on the overlay (no translate tricks that
//      shift under backdrop-filter on Android WebView).
// ═════════════════════════════════════════════════════════════

function openColorWheel() {
  const overlay = document.getElementById('colorWheelDialog');
  if (!overlay) return;

  // ── Anchor to document.body ───────────────────────────────
  // settings.html is loaded into a [data-screen] wrapper that has
  // overflow-y:auto + position:absolute.  On Android WebView,
  // position:fixed inside ANY overflow container fixes to that
  // container — not the true viewport — so system insets (status
  // bar / nav bar) shift the overlay upward and clip the bottom.
  // Moving to document.body makes position:fixed behave correctly.
  if (overlay.parentElement !== document.body) {
    document.body.appendChild(overlay);
  }

  overlay.classList.remove('hidden');

  // ── Lock the screen scroll container ─────────────────────
  // While the color wheel is open, prevent the underlying settings
  // screen from scrolling.  Any scroll — even 1 px — shifts the
  // visual viewport and makes position:fixed elements (the overlay)
  // appear to jump.  We restore the original overflow on close.
  const _scrollEl = document.querySelector('[data-screen="settings"]');
  if (_scrollEl) {
    _scrollEl._cwSavedOverflow = _scrollEl.style.overflow;
    _scrollEl.style.overflow = 'hidden';
  }

  const canvas = document.getElementById('colorWheelCanvas');
  if (!canvas) return;

  // ── High-DPI canvas buffer ────────────────────────────────
  const dpr  = window.devicePixelRatio || 1;
  const size = 240;   // CSS display size (px)

  canvas.width        = Math.round(size * dpr);
  canvas.height       = Math.round(size * dpr);
  canvas.style.width  = size + 'px';
  canvas.style.height = size + 'px';

  _cwCtx = canvas.getContext('2d');

  // Invalidate the cached disc — buffer dimensions may have changed
  _cwWheelCache = null;

  // Cancel any dangling rAF from a previous session
  if (_cwAnimFrame) {
    cancelAnimationFrame(_cwAnimFrame);
    _cwAnimFrame = null;
  }

  // Reset drag state
  _cwDragging = false;
  _cwDragRect  = null;

  // Seed from current accent colour
  if (state.accentColor) {
    const { h, s } = _settHexToHsl(state.accentColor);
    _cwHue = h;
    _cwSat = Math.min(s / 100, 1);
  }

  _cwDraw(canvas);

  // Bind pointer events once; canvas element is stable across opens
  if (!_cwBound) {
    _cwBindEvents(canvas);
    _cwBound = true;
  }

  _cwUpdatePreview();
}

function closeColorWheel() {
  const overlay = document.getElementById('colorWheelDialog');
  if (overlay) overlay.classList.add('hidden');
  if (_cwAnimFrame) {
    cancelAnimationFrame(_cwAnimFrame);
    _cwAnimFrame = null;
  }
  _cwDragging = false;
  _cwDragRect  = null;

  // ── Restore the screen scroll container ──────────────────
  const _scrollEl = document.querySelector('[data-screen="settings"]');
  if (_scrollEl) {
    _scrollEl.style.overflow = _scrollEl._cwSavedOverflow || '';
    delete _scrollEl._cwSavedOverflow;
  }
}

function applyColorWheel() {
  const sat  = Math.max(_cwSat, 0.30);
  const hex  = _settHslToHex(_cwHue, sat, 0.52);
  const hexL = _settHslToHex(_cwHue, sat, 0.72);
  state.accentMode = 'custom';
  localStorage.setItem('lw_accentMode', 'custom');
  applyAccent(hex, hexL, /*save=*/true);
  _refreshPaletteActive();
  closeColorWheel();
}

function _cwOverlayClick(evt) {
  if (evt.target === document.getElementById('colorWheelDialog')) closeColorWheel();
}

// ── Static disc bitmap ────────────────────────────────────────
// Builds the full-resolution HSL colour wheel into an offscreen canvas.
// Called once per dialog open; subsequent draws blit via drawImage.
function _cwBuildWheelCache(W, H, R, cx, cy) {
  const oc     = document.createElement('canvas');
  oc.width     = W;
  oc.height    = H;
  const ctx    = oc.getContext('2d');
  const img    = ctx.createImageData(W, H);
  const data   = img.data;
  const FEATHER = 1.5;  // anti-alias feather width in physical pixels

  for (let py = 0; py < H; py++) {
    for (let px = 0; px < W; px++) {
      const dx   = px - cx;
      const dy   = py - cy;
      const dist = Math.sqrt(dx * dx + dy * dy);

      // Entirely outside the feather zone — leave transparent (alpha 0)
      if (dist > R + FEATHER) continue;

      const hue = ((Math.atan2(dy, dx) * 180 / Math.PI) + 360) % 360;
      const sat = Math.min(dist / R, 1.0);
      const [r, g, b] = _cwHslToRgb(hue, sat, 0.50);

      // Alpha: fully opaque inside R, ramps to 0 over the feather band
      const alpha = Math.min((R + FEATHER - dist) / FEATHER, 1.0);

      const idx      = (py * W + px) * 4;
      data[idx]     = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = Math.round(alpha * 255);
    }
  }

  ctx.putImageData(img, 0, 0);
  return oc;
}

// ── Draw function — called once on open, then once per rAF ───
function _cwDraw(canvas) {
  if (!_cwCtx) return;

  const dpr = window.devicePixelRatio || 1;
  const W   = canvas.width;
  const H   = canvas.height;
  const cx  = W / 2;
  const cy  = H / 2;
  const R   = W / 2 - _CW_EDGE_PAD * dpr;

  // Build or reuse cached disc bitmap
  if (!_cwWheelCache || _cwWheelCache.width !== W || _cwWheelCache.height !== H) {
    _cwWheelCache = _cwBuildWheelCache(W, H, R, cx, cy);
  }

  // ── 1. Full clear ─────────────────────────────────────────
  // Removes the previous cursor ring entirely — including the portion that
  // may have extended beyond R into transparent canvas corners where the
  // disc cache blit would NOT overwrite it (source-over + alpha=0 = no-op).
  _cwCtx.clearRect(0, 0, W, H);

  // ── 2. Blit cached disc (single GPU drawImage call) ───────
  _cwCtx.drawImage(_cwWheelCache, 0, 0);

  // ── 3. Draw cursor ring ───────────────────────────────────
  const angle   = (_cwHue * Math.PI) / 180;
  const dotDist = Math.min(_cwSat, 1.0) * R;  // clamped: centre ≤ R from origin
  const dotX    = cx + Math.cos(angle) * dotDist;
  const dotY    = cy + Math.sin(angle) * dotDist;
  const dotR    = _CW_CURSOR_R * dpr;

  // Drop-shadow ring (drawn slightly larger for depth illusion)
  _cwCtx.beginPath();
  _cwCtx.arc(dotX, dotY, dotR + 1.5 * dpr, 0, Math.PI * 2);
  _cwCtx.strokeStyle = 'rgba(0,0,0,0.50)';
  _cwCtx.lineWidth   = 2.5 * dpr;
  _cwCtx.stroke();

  // White selection ring
  _cwCtx.beginPath();
  _cwCtx.arc(dotX, dotY, dotR, 0, Math.PI * 2);
  _cwCtx.strokeStyle = '#ffffff';
  _cwCtx.lineWidth   = 2.5 * dpr;
  _cwCtx.stroke();
}

// ── Pointer / touch event handling ───────────────────────────
function _cwBindEvents(canvas) {

  // Maps a pointer/touch event to physical canvas pixel coordinates.
  // Uses a rect cached at drag-start to avoid forced layout on every
  // touchmove.  Falls back to a live query if no cached rect exists.
  function _posFromEvent(evt) {
    const rect   = _cwDragRect || canvas.getBoundingClientRect();
    const scaleX = canvas.width  / rect.width;
    const scaleY = canvas.height / rect.height;
    const src    = evt.touches ? evt.touches[0] : evt;
    return {
      x: (src.clientX - rect.left) * scaleX,
      y: (src.clientY - rect.top)  * scaleY,
    };
  }

  // rAF callback — executes at most once per display refresh cycle.
  function _commitPick() {
    _cwAnimFrame = null;

    const dpr = window.devicePixelRatio || 1;
    const cx  = canvas.width  / 2;
    const cy  = canvas.height / 2;
    const R   = canvas.width  / 2 - _CW_EDGE_PAD * dpr;

    const dx   = _cwLastX - cx;
    const dy   = _cwLastY - cy;
    const dist = Math.sqrt(dx * dx + dy * dy);

    // Hue derived from full angle — correct even when pointer goes outside disc
    _cwHue = ((Math.atan2(dy, dx) * 180 / Math.PI) + 360) % 360;
    // Saturation clamped to [0,1] so cursor ring stays inside the disc
    _cwSat = Math.min(dist / R, 1.0);

    _cwDraw(canvas);
    _cwUpdatePreview();
  }

  // Store pointer coords immediately (touch event objects may be recycled
  // by the browser before rAF fires).  Schedule at most one frame per cycle.
  function _scheduleFrame(evt) {
    // preventDefault() — stops the browser's built-in scroll gesture.
    // stopPropagation() — prevents the event from bubbling to the overflow
    // scroll container, which is the JS equivalent of returning true from
    // onTouchEvent and calling requestDisallowInterceptTouchEvent(true) on
    // the parent.  Without stopPropagation the scroll container receives the
    // touchmove and scrolls the page even after preventDefault is called.
    evt.preventDefault();
    evt.stopPropagation();
    const pos = _posFromEvent(evt);
    _cwLastX  = pos.x;
    _cwLastY  = pos.y;
    if (_cwAnimFrame) return;   // already queued for this frame
    _cwAnimFrame = requestAnimationFrame(_commitPick);
  }

  // Grab a reference to the settings screen scroll container once.
  // Used in _onStart / _onEnd to lock / unlock scrolling for the duration
  // of the drag — the JS equivalent of requestDisallowInterceptTouchEvent.
  const _scrollContainer = document.querySelector('[data-screen="settings"]');

  function _onStart(evt) {
    _cwDragging = true;
    // Cache rect at drag-start — avoids repeated forced layouts on touchmove
    _cwDragRect = canvas.getBoundingClientRect();

    // ── requestDisallowInterceptTouchEvent(true) equivalent ───────────────
    // Lock the parent scroll container for the entire drag gesture so it
    // cannot intercept touch events and scroll the page under the dialog.
    // overflow:hidden removes scroll ability; touch-action:none tells the
    // browser to hand ALL touch handling to our canvas listeners.
    if (_scrollContainer) {
      _scrollContainer.style.overflow   = 'hidden';
      _scrollContainer.style.touchAction = 'none';
    }

    _scheduleFrame(evt);
  }

  function _onMove(evt) {
    if (_cwDragging) _scheduleFrame(evt);
  }

  function _onEnd() {
    _cwDragging = false;
    _cwDragRect  = null;  // invalidate so next drag gets a fresh measurement

    // ── Re-enable parent scroll container ─────────────────────────────────
    // Restore overflow and touch-action so normal settings scrolling resumes
    // once the drag gesture is complete.
    if (_scrollContainer) {
      _scrollContainer.style.overflow   = '';
      _scrollContainer.style.touchAction = '';
    }
  }

  // Mouse events
  canvas.addEventListener('mousedown',  _onStart);
  canvas.addEventListener('mousemove',  _onMove);
  canvas.addEventListener('mouseup',    _onEnd);
  canvas.addEventListener('mouseleave', _onEnd);

  // Touch events — passive:false is required so that preventDefault() and
  // stopPropagation() inside _scheduleFrame are honoured by the browser.
  canvas.addEventListener('touchstart',  _onStart, { passive: false });
  canvas.addEventListener('touchmove',   _onMove,  { passive: false });
  canvas.addEventListener('touchend',    _onEnd);
  canvas.addEventListener('touchcancel', _onEnd);
}

function _cwUpdatePreview() {
  const sat    = Math.max(_cwSat, 0.30);
  const hex    = _settHslToHex(_cwHue, sat, 0.52);
  const swatch = document.getElementById('cwPreviewSwatch');
  const label  = document.getElementById('cwHexDisplay');
  if (swatch) swatch.style.background = hex;
  if (label)  label.textContent       = hex.toUpperCase();
}

// ═════════════════════════════════════════════════════════════
//  LOCAL COLOR MATH
// ═════════════════════════════════════════════════════════════

/** HSL (h 0-360, s 0-1, l 0-1) → [R, G, B] (each 0-255) */
function _cwHslToRgb(h, s, l) {
  h /= 360;
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    Math.round(_cwChann(p, q, h + 1 / 3) * 255),
    Math.round(_cwChann(p, q, h)         * 255),
    Math.round(_cwChann(p, q, h - 1 / 3) * 255),
  ];
}

function _cwChann(p, q, t) {
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

/** HSL (h 0-360, s 0-1, l 0-1) → '#rrggbb' */
function _settHslToHex(h, s, l) {
  const [r, g, b] = _cwHslToRgb(h, s, l);
  return '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
}

/** '#rrggbb' → { h: 0-360, s: 0-100, l: 0-100 } */
function _settHexToHsl(hex) {
  if (!hex || hex.length < 7) return { h: 0, s: 50, l: 50 };
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l   = (max + min) / 2;
  let h = 0, s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r: h = ((g - b) / d + (g < b ? 6 : 0)) / 6; break;
      case g: h = ((b - r) / d + 2) / 6;               break;
      case b: h = ((r - g) / d + 4) / 6;               break;
    }
  }
  return {
    h: Math.round(h * 360),
    s: Math.round(s * 100),
    l: Math.round(l * 100),
  };
}
