const vm = require('node:vm');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { DOMParser } = require('linkedom');
const { indexedDB, IDBKeyRange } = require('fake-indexeddb');
const { webcrypto } = require('node:crypto');
const root = require('node:path').resolve(__dirname, '../app/src/main/assets') + '/';
const row = (stamp, attrs = '', name = 'Jóga &amp; Test') => `<tr class="chartlist-row" ${attrs}><td class="chartlist-name"><a href="/music/Bjork/_/Joga" title="${name}">Short name</a></td><td class="chartlist-artist"><a>Björk</a></td><td class="chartlist-timestamp">${stamp}</td></tr>`;
const html = (rows, zone = 'UTC', pages = '', extra = '') => `<!doctype html><html><head><title>Scrobbles — tester | Last.fm</title></head><body><h1 class="header-title">tester</h1>${extra}<table>${rows}</table><div class="footer-timezone"><strong>${zone}</strong></div><nav class="pagination">${pages}</nav></body></html>`;
const context = vm.createContext({ DOMParser, URL, Intl, Date, console, setTimeout, clearTimeout, indexedDB, IDBKeyRange, structuredClone, crypto: webcrypto });
vm.runInContext(fs.readFileSync(root + 'history-parser.js', 'utf8') + '\nglobalThis.parser = LastFmHistoryParser;', context);
let count = 0;
async function check(label, fn) { await fn(); count++; console.log('PASS', label); }

(async () => {
  await check('English timestamp, timezone, entities and pagination', () => {
    const result = context.parser.parse(html(row('<span title="Sunday 1 Mar 2026, 12:34pm">yesterday</span>'), 'Asia/Kolkata', '<a href="?page=2">2</a><a href="/user/tester/library?page=10">10</a><a href="https://example.com/user/tester/library?page=999">999</a>'), 'tester', 1);
    assert.equal(result.track[0].name, 'Jóga & Test');
    assert.equal(result.track[0].timestamp, Date.parse('2026-03-01T07:04:00Z') / 1000);
    assert.equal(result.track[0].timestampPrecision, 'minute');
    assert.equal(result['@attr'].totalPages, 10);
    assert.equal(result.hasNext, true);
  });
  await check('Unix timestamps preserve exact seconds', () => {
    const track = context.parser.parse(html(row('', 'data-timestamp="1700000007"'), ''), 'tester', 1).track[0];
    assert.equal(track.timestamp, 1700000007);
    assert.equal(track.timestampPrecision, 'second');
  });
  await check('ISO timestamps preserve timezone and precision', () => {
    const track = context.parser.parse(html(row('<time datetime="2026-03-01T12:34:56+05:30"></time>'), ''), 'tester', 1).track[0];
    assert.equal(track.timestamp, Date.parse('2026-03-01T07:04:56Z') / 1000);
    assert.equal(track.timestampPrecision, 'second');
    assert.equal(context.parser.parse(html(row('<time datetime="2026-03-01T12:34Z"></time>'), ''), 'tester', 1).track[0].timestampPrecision, 'minute');
  });
  await check('Browser verification is rejected as history', () => {
    assert.throws(() => context.parser.parse('<html><head><title>Client Challenge</title></head><body>Please enable JavaScript to proceed.</body></html>', 'tester', 1), /browser verification/);
  });
  await check('Unknown page layout and private history fail explicitly', () => {
    assert.throws(() => context.parser.parse('<html><title>Unavailable</title><body>No data</body></html>', 'tester', 1), /did not return a public library/);
    assert.throws(() => context.parser.parse(html('', 'UTC', '', "This user's recent tracks are private"), 'tester', 1), /private/);
  });
  await check('Missing timezone is never guessed', () => {
    assert.throws(() => context.parser.parse(html(row('<span title="Sunday 1 Mar 2026, 12:34pm"></span>'), ''), 'tester', 1), /display timezone/);
  });
  await check('Invalid calendar dates are rejected', () => {
    assert.throws(() => context.parser.parse(html(row('<span title="31 Feb 2026, 12:34pm"></span>')), 'tester', 1), /invalid timestamp/);
  });
  await check('Native browser snapshot retains import data and bounds transport size', () => {
    const java = fs.readFileSync(root + '../java/com/lastwave/app/LastFmHistoryBrowser.java', 'utf8');
    const declaration = java.match(/PAGE_SNAPSHOT_SCRIPT = ([\s\S]*?);\n/)[1];
    const script = [...declaration.matchAll(/"(?:[^"\\]|\\.)*"/g)].map(match => JSON.parse(match[0])).join('');
    const runSnapshot = source => {
      const document = new DOMParser().parseFromString(source, 'text/html');
      document.implementation = { createHTMLDocument(title) {
        const doc = new DOMParser().parseFromString('<html><head><title></title></head><body></body></html>', 'text/html');
        doc.title = title;
        return doc;
      } };
      return JSON.parse(vm.runInNewContext(script, { document, location: { href: 'https://www.last.fm/user/tester/library?page=1' } }));
    };
    const snapshot = runSnapshot(html(row('<span title="1 Mar 2026, 12:34pm"></span>'), 'UTC', '<a href="?page=2">2</a>', '<script>' + 'x'.repeat(400000) + '</script>'));
    assert.equal(snapshot.tooLarge, false);
    assert.ok(snapshot.html.length < 70000);
    const parsed = context.parser.parse(snapshot.html, 'tester', 1);
    assert.equal(parsed.track.length, 1);
    assert.equal(parsed.hasNext, true);
    assert.throws(() => context.parser.parse(runSnapshot(html('', 'UTC', '', 'Listening history is private')).html, 'tester', 1), /private/);
    const oversized = runSnapshot(html(row('', 'data-timestamp="1700000007"').repeat(2000)));
    assert.equal(oversized.tooLarge, true);
    assert.equal(oversized.html, '');
  });
  await check('Ambiguous daylight saving time is rejected', () => {
    assert.throws(() => context.parser.parse(html(row('<span title="Sunday 1 Nov 2026, 1:30am"></span>'), 'America/New_York'), 'tester', 1), /clock-change/);
  });
  await check('Midnight and noon are distinct', () => {
    const midnight = context.parser.parse(html(row('<span title="Sunday 1 Mar 2026, 12:00am"></span>')), 'tester', 1).track[0];
    const noon = context.parser.parse(html(row('<span title="Sunday 1 Mar 2026, 12:00pm"></span>')), 'tester', 1).track[0];
    assert.equal(noon.timestamp - midnight.timestamp, 43200);
  });
  await check('Now playing rows are excluded', () => {
    const result = context.parser.parse(html(row('<span class="chartlist-now-scrobbling">Now playing</span>') + row('', 'data-timestamp="1700000007"')), 'tester', 1);
    assert.equal(result.track.length, 1);
  });
  await check('Final page has no next page', () => {
    const result = context.parser.parse(html(row('', 'data-timestamp="1700000007"'), 'UTC', '<a href="?page=1">1</a>'), 'tester', 2);
    assert.equal(result.hasNext, false);
  });
  await check('Relative pagination links stay in the user library', () => {
    const result = context.parser.parse(html(row('', 'data-timestamp="1700000007"'), 'UTC', '<a href="?page=2">Next</a>'), 'tester', 1);
    assert.equal(result.hasNext, true);
    assert.equal(result['@attr'].totalPages, 2);
  });

  const elements = new Map();
  const classList = { toggle() {}, remove() {}, add() {} };
  for (const [id, value] of Object.entries({ historyImportUsername: 'tester', historyImportSource: 'website', historyImportListenBrainzToken: '' })) {
    elements.set(id, { value, classList });
  }
  elements.set('historyImportListenBrainz', { checked: false, classList });
  elements.set('historyImportProgress', { textContent: '', classList });
  context.document = { getElementById: id => elements.get(id) || null };
  context.window = { indexedDB };
  context.state = { username: '', apiKey: '' };
  context.showToast = () => {};
  let apiKeyReads = 0;
  let publicReads = [];
  let apiRequests = 0;
  context.Platform = {
    getLastFmImportApiKey() { apiKeyReads++; return ''; },
    async readPublicLastFmHistoryPage(username, page) {
      publicReads.push(page);
      if (page === 1) return html(row('<span title="Sunday 1 Mar 2026, 12:34pm"></span>') + row('<span title="Sunday 1 Mar 2026, 12:34pm"></span>'), 'UTC', '<a href="?page=2">2</a>');
      return html(row('', 'data-timestamp="1700000007"'), 'UTC', '<a href="?page=1">1</a>');
    },
    closePublicLastFmHistoryBrowser() {}
  };
  context.fetch = async () => { apiRequests++; throw new Error('Unexpected network API request'); };
  context.LASTFM_BASE = 'https://ws.audioscrobbler.com/2.0/';
  vm.runInContext(fs.readFileSync(root + 'settings/settings.js', 'utf8'), context);
  await check('CSV, XML and both exporter JSON shapes preserve scrobble data', () => {
    const exported = { name: 'Song, "One"', artist: { '#text': 'Artist' }, album: { '#text': 'Album' }, date: { uts: '1700000007' } };
    const files = [
      ['history.json', JSON.stringify([[exported]])],
      ['history.json', JSON.stringify([{ track: [exported] }])],
      ['history.csv', 'uts,utc_time,artist,artist_mbid,album,album_mbid,track,track_mbid\r\n1700000007,,Artist,,Album,,"Song, ""One""",\r\n'],
      ['history.xml', '<lfm><recenttracks><track><name>Song, &quot;One&quot;</name><artist>Artist</artist><album>Album</album><date uts="1700000007">ignored</date></track></recenttracks></lfm>']
    ];
    for (const [name, text] of files) {
      const tracks = context._normaliseHistoryTracks(context._parseHistoryFile({ name }, text), 'tester');
      assert.equal(tracks.length, 1, name);
      assert.equal(tracks[0].track, 'Song, "One"', name);
      assert.equal(tracks[0].artist, 'Artist', name);
      assert.equal(tracks[0].album, 'Album', name);
      assert.equal(tracks[0].timestamp, 1700000007, name);
    }
  });
  await check('Username-only website import saves every page without API access', async () => {
    await context.importLastFmHistoryByUsername();
    assert.deepEqual(publicReads, [1, 2], elements.get('historyImportProgress').textContent);
    assert.equal(apiRequests, 0);
    assert.equal(apiKeyReads, 0);
    const saved = await context._readAllImportedHistory();
    assert.equal(saved.length, 3);
    assert.equal(saved.filter(track => track.timestampPrecision === 'minute').length, 2);
    assert.notEqual(saved[1].id, saved[2].id);
    assert.match(elements.get('historyImportProgress').textContent, /3 saved/);
  });
  await check('Re-import skips saved plays and preserves same-minute repeats', async () => {
    publicReads = [];
    await context.importLastFmHistoryByUsername();
    assert.equal((await context._readAllImportedHistory()).length, 3);
    assert.match(elements.get('historyImportProgress').textContent, /0 saved, 3 duplicates skipped/);
  });
  await check('Stop import keeps completed pages', async () => {
    await context._replaceImportedHistory([]);
    context.Platform.readPublicLastFmHistoryPage = async (username, page) => {
      if (page === 1) return html(row('', 'data-timestamp="1700000007"'), 'UTC', '<a href="?page=2">2</a>');
      context.cancelHistoryImport();
      return html(row('', 'data-timestamp="1700000010"'));
    };
    await context.importLastFmHistoryByUsername();
    assert.equal((await context._readAllImportedHistory()).length, 1);
    assert.match(elements.get('historyImportProgress').textContent, /Import cancelled/);
  });
  await check('ListenBrainz receives historical listens and marks successful syncs', async () => {
    await context._replaceImportedHistory([]);
    const tracks = context._normaliseHistoryTracks([{ name: 'Test', artist: 'Artist', timestamp: 1700000007 }], 'tester');
    await context._saveHistoryBatch(tracks, 'tester');
    elements.get('historyImportListenBrainzToken').value = 'test-user-token';
    context.fetch = async (url, options) => {
      assert.equal(url, 'https://api.listenbrainz.org/1/submit-listens');
      const body = JSON.parse(options.body);
      assert.equal(body.listen_type, 'import');
      assert.equal(body.payload.length, 1);
      assert.equal(body.payload[0].listened_at, 1700000007);
      assert.equal(options.headers.Authorization, 'Token test-user-token');
      return { ok: true, json: async () => ({ status: 'ok' }) };
    };
    await context.syncImportedHistoryToListenBrainz();
    assert.equal((await context._nextUnsyncedHistoryBatch()).length, 0);
  });
  await check('Saved history is browsable offline in chronological pages', async () => {
    await context._replaceImportedHistory([]);
    const records = context._normaliseHistoryTracks(Array.from({ length: 40 }, (_, i) => ({ name: `Track ${i}`, artist: 'Artist', timestamp: 1700000000 + i })), 'tester');
    await context._saveHistoryBatch(records, 'tester');
    context.document = new DOMParser().parseFromString('<html><body><div id="savedListeningHistory" class="hidden"><div id="savedListeningHistoryList"></div><button id="savedHistoryNewer"></button><button id="savedHistoryOlder"></button></div></body></html>', 'text/html');
    context.fetch = async () => { throw new Error('Offline viewer must not make network requests'); };
    await context.showSavedListeningHistory();
    const doc = context.document;
    assert.equal(doc.querySelectorAll('.saved-history-row').length, 25);
    assert.equal(doc.querySelector('.saved-history-track').textContent, 'Track 39');
    assert.equal(doc.getElementById('savedHistoryNewer').disabled, true);
    assert.equal(doc.getElementById('savedHistoryOlder').disabled, false);
    await context.showSavedListeningHistory(1);
    assert.equal(doc.querySelectorAll('.saved-history-row').length, 15);
    assert.equal(doc.querySelector('.saved-history-track').textContent, 'Track 14');
    assert.equal(doc.getElementById('savedHistoryOlder').disabled, true);
  });
  await check('IndexedDB history can be cleared', async () => {
    await context._deleteImportedHistory();
    assert.equal((await context._readAllImportedHistory()).length, 0);
    await context._deleteImportedHistory();
  });
  await check('Existing version-1 history survives the timestamp-index upgrade', async () => {
    await new Promise((resolve, reject) => {
      const request = indexedDB.open('lastwave-listening-history', 1);
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore('plays', { keyPath: 'id' });
        store.createIndex('lbzSynced', 'lbzSynced', { unique: false });
        store.add({ id: 'old-play', timestamp: 1700000007, artist: 'Artist', track: 'Existing play', lbzSynced: 1 });
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => { request.result.close(); resolve(); };
    });
    const records = await context._readAllImportedHistory();
    assert.equal(records.length, 1);
    assert.equal(records[0].track, 'Existing play');
    assert.equal(records[0].lbzSynced, 1);
    const db = await context._openHistoryDb();
    assert.equal(db.transaction('plays', 'readonly').objectStore('plays').indexNames.contains('timestamp'), true);
    await context._deleteImportedHistory();
  });
  console.log(`${count} parser, import, storage, cancellation and sync checks passed.`);
})().catch(error => { console.error(error); process.exitCode = 1; });
