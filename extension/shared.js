// Browser Utils – gemeinsame Definitionen für Content-Scripts und Popup.
var BU = (typeof BU !== 'undefined') ? BU : {
  FORMATS: [
    { value: 'mp4', label: 'MP4', kind: 'video' },
    { value: 'webm', label: 'WebM', kind: 'video' },
    { value: 'mp3', label: 'MP3', kind: 'audio' },
    { value: 'm4a', label: 'M4A', kind: 'audio' }
  ],
  QUALITIES: {
    video: [
      { value: 'low', label: 'Tief', hint: '360p' },
      { value: 'medium', label: 'Mittel', hint: '720p' },
      { value: 'high', label: 'Hoch', hint: 'bis 4K' }
    ],
    audio: [
      { value: 'low', label: 'Tief', hint: '128 kbit/s' },
      { value: 'medium', label: 'Mittel', hint: '192 kbit/s' },
      { value: 'high', label: 'Hoch', hint: '320 kbit/s' }
    ]
  },
  DEFAULTS: { format: 'mp4', quality: 'high', showBar: true, allSites: false, shortcuts: true, botcheck: true, autoUpdate: true, popupTab: 'audio', sponsorSkip: true, dislikes: true, hideShorts: false, autoPoints: true, adblock: true, twitchSwap: true },

  // 75 -> "1:15", 3725 -> "1:02:05"
  fmtTime(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    const pad = n => String(n).padStart(2, '0');
    return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  },

  fmtSize(bytes) {
    if (bytes > 1e9) return (bytes / 1e9).toFixed(2) + ' GB';
    if (bytes > 1e6) return (bytes / 1e6).toFixed(1) + ' MB';
    return Math.round(bytes / 1e3) + ' KB';
  },

  // "1:20" / "80" / "1:02:03" -> Sekunden; leer -> null; ungültig -> NaN
  parseTime(str) {
    str = String(str || '').trim().replace(',', '.');
    if (!str) return null;
    if (!/^\d+(:\d{1,2}){0,2}(\.\d+)?$/.test(str)) return NaN;
    return str.split(':').reduce((acc, p) => acc * 60 + parseFloat(p), 0);
  },

  // Liefert {start, end} | null (kein Ausschnitt) | {error}
  parseSection(fromStr, toStr) {
    const start = this.parseTime(fromStr), end = this.parseTime(toStr);
    if (Number.isNaN(start) || Number.isNaN(end)) return { error: 'Zeit bitte als 1:20 oder 80 eingeben.' };
    if (start == null && end == null) return null;
    if (end != null && end <= (start || 0)) return { error: '„Bis“ muss nach „Von“ liegen.' };
    return { start: start || 0, end };
  },

  // Seiten, auf denen die Download-Leiste erscheint (sonst nur mit Option "alle Seiten").
  KNOWN_HOSTS: [
    'youtube.com', 'twitch.tv', 'tiktok.com', 'vimeo.com', 'dailymotion.com', 'twitter.com', 'x.com',
    'reddit.com', 'instagram.com', 'facebook.com', 'soundcloud.com', 'kick.com', 'bilibili.com',
    'rumble.com', 'odysee.com', 'streamable.com', 'ardmediathek.de', 'zdf.de', 'arte.tv'
  ],

  kindOf(format) {
    const f = this.FORMATS.find(x => x.value === format);
    return f ? f.kind : 'video';
  },

  qualityLabel(format, quality) {
    const q = this.QUALITIES[this.kindOf(format)].find(x => x.value === quality);
    return q ? `${q.label} · ${q.hint}` : quality;
  },

  fillSelect(select, items, selected, withHint) {
    select.textContent = '';
    for (const it of items) {
      const o = document.createElement('option');
      o.value = it.value;
      o.textContent = withHint && it.hint ? `${it.label} (${it.hint})` : it.label;
      if (it.value === selected) o.selected = true;
      select.appendChild(o);
    }
  },

  async getSettings() {
    try {
      return Object.assign({}, this.DEFAULTS, await chrome.storage.sync.get(this.DEFAULTS));
    } catch (e) {
      return Object.assign({}, this.DEFAULTS);
    }
  },

  saveSettings(patch) {
    try { chrome.storage.sync.set(patch); } catch (e) { /* ignorieren */ }
  },

  isKnownHost(hostname) {
    return this.KNOWN_HOSTS.some(h => hostname === h || hostname.endsWith('.' + h));
  }
};
