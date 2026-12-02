/* Public Last.fm library HTML is parsed as inert data in the app's origin. */
'use strict';

const LastFmHistoryParser = (() => {
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

  function localParts(timestamp, timeZone) {
    const formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    });
    const parts = {};
    formatter.formatToParts(new Date(timestamp)).forEach(part => {
      if (part.type !== 'literal') parts[part.type] = Number(part.value);
    });
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour % 24, parts.minute, parts.second);
  }

  function publicTimestamp(value, timeZone) {
    // Public pages display English wall times, not UTC Unix timestamps.
    // Never let Date.parse silently interpret those in the device's timezone.
    const match = String(value).trim().match(/^(?:[A-Za-z]+\s+)?(\d{1,2})\s+([A-Za-z]+)\s+(\d{4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?$/i);
    if (!match) throw new Error('Last.fm returned an unfamiliar timestamp. Use a CSV, JSON or XML export to preserve your history.');
    const month = months.indexOf(match[2].slice(0, 3).toLowerCase());
    let hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = Number(match[6] || 0);
    if (month < 0 || Number(match[1]) < 1 || Number(match[1]) > 31 || minute > 59 || second > 59
        || (match[7] ? hour < 1 || hour > 12 : hour > 23)) {
      throw new Error('Last.fm returned an invalid timestamp.');
    }
    if (match[7]) hour = hour % 12 + (match[7].toLowerCase() === 'pm' ? 12 : 0);
    if (!timeZone) throw new Error('Last.fm did not provide its display timezone. Try again or import an export file.');
    const wall = Date.UTC(Number(match[3]), month, Number(match[1]), hour, minute, second);
    const calendar = new Date(wall);
    if (calendar.getUTCFullYear() !== Number(match[3]) || calendar.getUTCMonth() !== month
        || calendar.getUTCDate() !== Number(match[1])) throw new Error('Last.fm returned an invalid timestamp.');
    let instant = wall;
    try {
      for (let i = 0; i < 3; i++) instant += wall - localParts(instant, timeZone);
      if (localParts(instant, timeZone) !== wall) throw new Error('Invalid wall time');
      // During a clock change, the displayed time alone cannot identify which play it was.
      if (localParts(instant - 3600000, timeZone) === wall || localParts(instant + 3600000, timeZone) === wall) {
        throw new Error('Ambiguous wall time');
      }
    } catch (error) {
      throw new Error('Last.fm’s displayed timezone or clock-change timestamp cannot be read safely. Import an export file for this history.');
    }
    return { timestamp: Math.floor(instant / 1000), precision: match[6] ? 'second' : 'minute' };
  }

  function parse(html, username, page) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const title = (doc.title || '').toLowerCase();
    const bodyText = doc.body?.textContent || '';
    if (/challenge|just a moment|captcha|verify your/.test(title)) {
      throw new Error('Complete Last.fm’s browser verification to continue.');
    }
    if (/page not found|user not found|404.*last\.fm/i.test(title)) throw new Error('That Last.fm username could not be found.');
    if (/library is private|library (?:has been|is set to) private|recent tracks are private|listening history is private/i.test(bodyText)) {
      throw new Error('This Last.fm listening history is private.');
    }

    const timeZone = (doc.querySelector('.footer-timezone strong')?.textContent || '').trim();
    const rawRows = [...doc.querySelectorAll('.chartlist-row')];
    const tracks = [];
    rawRows.forEach(row => {
      if (row.classList.contains('chartlist-row--now-scrobbling') || row.querySelector('.chartlist-now-scrobbling')) return;
      const trackLink = row.querySelector('.chartlist-name a');
      const artistLink = row.querySelector('.chartlist-artist a');
      if (!trackLink || !artistLink) return;
      const stamp = row.querySelector('.chartlist-timestamp');
      const unix = row.getAttribute('data-timestamp') || stamp?.getAttribute('data-timestamp')
        || row.querySelector('[data-timestamp]')?.getAttribute('data-timestamp');
      const dateTime = stamp?.querySelector('time[datetime]')?.getAttribute('datetime');
      const display = stamp?.querySelector('[title]')?.getAttribute('title');
      let parsed;
      if (unix && /^\d{9,10}$/.test(unix)) parsed = { timestamp: Number(unix), precision: 'second' };
      else if (dateTime && /(?:Z|[+-]\d{2}:?\d{2})$/.test(dateTime) && Number.isFinite(Date.parse(dateTime))) {
        parsed = { timestamp: Math.floor(Date.parse(dateTime) / 1000), precision: /T\d{2}:\d{2}:\d{2}/.test(dateTime) ? 'second' : 'minute' };
      } else if (display) parsed = publicTimestamp(display, timeZone);
      else if (row.querySelector('.chartlist-now-scrobbling, .chartlist-timestamp--now')) return;
      else throw new Error('A scrobble has no readable timestamp. Use an export file to avoid losing plays.');

      const name = (trackLink.getAttribute('title') || trackLink.textContent || '').trim();
      const artist = (artistLink.getAttribute('title') || artistLink.textContent || '').trim();
      if (!name || !artist) return;
      const trackUrl = new URL(trackLink.getAttribute('href') || '', 'https://www.last.fm');
      tracks.push({
        name, artist, album: (row.querySelector('.chartlist-album a')?.textContent || '').trim(),
        timestamp: parsed.timestamp, timestampPrecision: parsed.precision, source: 'lastfm-website',
        url: trackUrl.origin === 'https://www.last.fm' ? trackUrl.toString() : ''
      });
    });

    if (!tracks.length && rawRows.length) throw new Error('Last.fm’s page layout could not be read. Try an export file instead.');
    if (!rawRows.length && !doc.querySelector('h1.header-title')) {
      throw new Error('Last.fm did not return a public library page. Try again or import an export file.');
    }
    let totalPages = page;
    let hasNext = false;
    doc.querySelectorAll('.pagination a[href]').forEach(link => {
      const url = new URL(link.getAttribute('href'), `https://www.last.fm/user/${encodeURIComponent(username)}/library`);
      if (url.origin !== 'https://www.last.fm'
          || url.pathname.toLowerCase() !== `/user/${encodeURIComponent(username)}/library`.toLowerCase()) return;
      const number = Number(url.searchParams.get('page') || 1);
      if (Number.isSafeInteger(number) && number > 0 && number <= 1000000) {
        totalPages = Math.max(totalPages, number);
        if (number > page) hasNext = true;
      }
    });
    return { track: tracks, '@attr': { totalPages }, hasNext, timeZone };
  }

  return { parse };
})();
