# LastWave

**A beautiful Last.fm companion app for Android.**

This repo totally belong to [DUXTAMI](https://github.com/duxtami)

LastWave connects to your Last.fm account to surface your scrobble history, genre analytics, and smart playlist generation — all wrapped in a clean Material You interface.

<p align="center">
  <img src="Screenshot/Home.png" width="23%" />
  <img src="Screenshot/Genres.png" width="23%" />
  <img src="Screenshot/Generator.png" width="23%" />
  <img src="Screenshot/Playlist.png" width="23%" />
</p>

---

## Features

### 🏠 Home Dashboard
Your listening life at a glance. See your total scrobble count, unique track/artist/album stats, and a live-updating track list sorted by recency or play count. A real-time listening timer shows your cumulative headphone time as it ticks up.

<p align="center">
  <img src="Screenshot/Home.png" width="30%" />
  <img src="Screenshot/Home_2.png" width="30%" />
</p>

---

### 🎸 Genre Analytics
Discover what your listening habits actually say about you. LastWave analyses the tags across your top artists and builds a ranked breakdown of your genres. Filter by the past 7 days, this month, the last 12 months, or your all-time history.

<p align="center">
  <img src="Screenshot/Genres.png" width="30%" />
  <img src="Screenshot/Genres_2.png" width="30%" />
</p>

---

### ✨ Playlist Generator
Turn your scrobble data into ready-to-use playlists. Choose from eight generation modes:

| Mode | What it does |
|---|---|
| **Top Tracks** | Your most-played tracks of all time |
| **Recent Tracks** | What you've been listening to lately |
| **Similar Tracks** | Tracks similar to one you love |
| **Similar Artists** | Discover artists like your favourites |
| **By Tag / Genre** | Browse by genre — rock, lo-fi, jazz, and more |
| **My Mix** | Smart blend of top, recent & similar |
| **My Recommendations** | 30 fresh tracks picked just for you |
| **My Library** | Re-discover the sounds of your past |

<p align="center">
  <img src="Screenshot/Generator.png" width="30%" />
  <img src="Screenshot/Create.png" width="30%" />
  <img src="Screenshot/Create_2.png" width="30%" />
</p>

---

### 💿 Playlist Manager
All your generated playlists in one place. Regenerate a fresh shuffle, swap generation modes, or export to **CSV** or **M3U** to take your playlist anywhere.

<p align="center">
  <img src="Screenshot/Playlist.png" width="30%" />
  <img src="Screenshot/Playlist_2.png" width="30%" />
  <img src="Screenshot/Playlist_3.png" width="30%" />
</p>

---

### 🔍 Search
Search across tracks, artists, and albums — all powered by the Last.fm catalogue.

<p align="center">
  <img src="Screenshot/Search.png" width="30%" />
  <img src="Screenshot/Search_2.png" width="30%" />
</p>

---

### 🎨 Themes & Personalisation
Pick from a curated set of Material You colour palettes, or dial in your own accent colour using the built-in colour wheel.

<p align="center">
  <img src="Screenshot/Settings.jpg" width="30%" />
  <img src="Screenshot/Settings_2.png" width="30%" />
  <img src="Screenshot/Colour_Wheel.png" width="30%" />
</p>

---

## Getting Started

Public listening history can be imported without a Last.fm API key or a Pro subscription. Install LastWave, open **Settings → Data Management**, enter your Last.fm username, leave **Website** selected, and tap **Import by username**. You can also import an existing CSV, JSON or XML export.

The existing live dashboard, catalogue search and playlist discovery features use the Last.fm API and remain subject to its access requirements. Configure credentials in **Settings → Last.fm Account** for those features. A Last.fm API key is not a guarantee of free API access: the service can return error 33 when its owner does not have an active Pro subscription.

### Import Last.fm listening history

**Website** import reads the user's public Last.fm library through an isolated browser in the Android app. The first page opens a normal browser view, and Last.fm may request browser verification. Complete it there if prompted. Private histories are not accessible. Public pages generally display times to the minute and may omit albums or MusicBrainz IDs; existing exports retain their original data. Website imports take longer than API imports and can stop if Last.fm changes its page layout or blocks the browser. Already imported pages are kept if an import stops.

Use one source for a history to avoid duplicates between approximate website timestamps and exact API/export timestamps. The importer preserves repeated plays within the same displayed minute locally and skips records already saved from the same source. ListenBrainz may merge identical plays with the same minute timestamp. The **Stop import** button keeps completed pages.

The optional **Last.fm API** source uses an eligible app key from `LASTFM_API_KEY` in Gradle properties, the build environment, or a Git-ignored `lastfm-import.properties` file at the repository root (`LASTFM_API_KEY=<app key>`). It can also use a key saved in Settings. No API secret is required for history import. API source access remains subject to Last.fm's subscription requirements.

Imported scrobbles are saved in on-device IndexedDB and can be browsed using **View saved listening history** without an API key or network connection. To send them to ListenBrainz, enter a ListenBrainz user token and select **Also send imported listens to ListenBrainz**. You can also sync previously imported listens later; successfully sent listens are marked locally so repeating the sync does not send them again.

---

## Requirements

- Android device
- A [Last.fm](https://www.last.fm) account
- A public Last.fm history or an existing export for history import
- Eligible Last.fm API access for live API features

---

## Building from Source

```bash
git clone https://github.com/your-username/lastwave.git
cd lastwave
./gradlew assembleDebug
```

Open the project in Android Studio, or build via the Gradle wrapper. The app targets a standard Android SDK setup with no external library dependencies beyond the Android framework.

The history importer has local checks for HTML parsing, timezones, pagination, duplicate handling, cancellation, IndexedDB and ListenBrainz request formatting. With Node.js installed, run `npm ci --prefix tests` followed by `npm test --prefix tests`. These checks use local fixtures and simulated storage/network responses; they do not verify Last.fm's live browser challenge or perform real ListenBrainz submissions.
