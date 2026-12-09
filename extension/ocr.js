// Browser Utils – Text aus Bildern: Bereich aufziehen -> Windows-OCR -> Text anzeigen & kopieren.
(() => {
  if (window.top !== window || window.__buOcrLoaded) return;
  window.__buOcrLoaded = true;

  const CSS = `
    :host { all: initial; }
    .shade { position: fixed; inset: 0; z-index: 2147483646; cursor: crosshair; background: rgba(0,0,0,.35); }
    .hint { position: fixed; top: 16px; left: 50%; transform: translateX(-50%); z-index: 2147483647; pointer-events: none;
      background: #1c1c21; color: #f4f4f5; padding: 9px 16px; border-radius: 10px; font: 500 13px "Segoe UI", system-ui, sans-serif;
      box-shadow: 0 6px 24px rgba(0,0,0,.4); border: 1px solid #2e2e35; }
    .hint b { color: #a5a5ff; }
    .sel { position: fixed; z-index: 2147483647; border: 2px solid #8b8bff; border-radius: 4px; pointer-events: none;
      box-shadow: 0 0 0 9999px rgba(0,0,0,.35); background: transparent; }
    .panel { position: fixed; right: 20px; bottom: 20px; z-index: 2147483647; width: min(420px, calc(100vw - 40px));
      background: #18181c; color: #f4f4f5; border: 1px solid #2e2e35; border-radius: 14px; box-shadow: 0 12px 40px rgba(0,0,0,.5);
      font: 13px/1.45 "Segoe UI", system-ui, sans-serif; overflow: hidden; }
    .head { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 1px solid #2a2a30; font-weight: 600; }
    .head .sp { flex: 1; }
    .head svg { width: 16px; height: 16px; stroke: #a5a5ff; fill: none; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
    textarea { display: block; width: 100%; box-sizing: border-box; min-height: 120px; max-height: 50vh; resize: vertical; margin: 0;
      background: #111114; color: #f4f4f5; border: none; padding: 12px; font: 13px/1.5 Consolas, "Segoe UI", monospace; outline: none; }
    .foot { display: flex; gap: 8px; padding: 10px 12px; border-top: 1px solid #2a2a30; align-items: center; }
    .foot .msg { flex: 1; color: #a1a1aa; font-size: 12px; }
    button { font: 600 12.5px "Segoe UI", system-ui, sans-serif; border: none; border-radius: 9px; padding: 7px 14px; cursor: pointer; }
    .primary { background: #6d6df2; color: #fff; }
    .ghost { background: #26262c; color: #e4e4e7; }
    .x { background: none; color: #a1a1aa; padding: 2px 6px; font-size: 16px; }
    .loading { display: flex; align-items: center; gap: 10px; padding: 18px 14px; color: #d4d4d8; }
    .spin { width: 16px; height: 16px; border: 2px solid #3a3a44; border-top-color: #8b8bff; border-radius: 50%; animation: s 0.8s linear infinite; }
    @keyframes s { to { transform: rotate(360deg); } }
    .err { color: #f87171; padding: 14px; }
  `;

  let host = null, root = null;

  function mount() {
    if (host) host.remove();
    host = document.createElement('div');
    host.id = 'bu-ocr';
    root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${CSS}</style>`;
    for (const t of ['keydown', 'keyup', 'keypress']) host.addEventListener(t, e => e.stopPropagation());
    document.documentElement.appendChild(host);
  }

  function close() {
    if (host) host.remove();
    host = root = null;
    window.removeEventListener('keydown', onEsc, true);
  }

  function onEsc(e) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
  }

  function startSelect() {
    mount();
    const shade = document.createElement('div');
    shade.className = 'shade';
    const hint = document.createElement('div');
    hint.className = 'hint';
    hint.innerHTML = 'Bereich mit Text <b>aufziehen</b> · Esc = Abbrechen';
    root.append(shade, hint);
    window.addEventListener('keydown', onEsc, true);

    let sx = 0, sy = 0, sel = null;
    shade.addEventListener('mousedown', e => {
      e.preventDefault();
      sx = e.clientX; sy = e.clientY;
      sel = document.createElement('div');
      sel.className = 'sel';
      shade.style.background = 'transparent';
      root.appendChild(sel);
      update(e);
    });
    const update = e => {
      if (!sel) return;
      const x = Math.min(sx, e.clientX), y = Math.min(sy, e.clientY);
      Object.assign(sel.style, { left: x + 'px', top: y + 'px', width: Math.abs(e.clientX - sx) + 'px', height: Math.abs(e.clientY - sy) + 'px' });
    };
    shade.addEventListener('mousemove', update);
    shade.addEventListener('mouseup', async e => {
      if (!sel) return;
      const rect = { x: Math.min(sx, e.clientX), y: Math.min(sy, e.clientY), w: Math.abs(e.clientX - sx), h: Math.abs(e.clientY - sy) };
      close();
      if (rect.w < 8 || rect.h < 8) return;
      // Overlay muss aus dem Bild verschwunden sein, bevor der Screenshot entsteht
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 60))));
      showLoading();
      const res = await chrome.runtime.sendMessage({ cmd: 'ocr:capture', rect, dpr: devicePixelRatio }).catch(e2 => ({ ok: false, error: String(e2) }));
      showResult(res);
    });
  }

  function panel(inner) {
    mount();
    const p = document.createElement('div');
    p.className = 'panel';
    p.innerHTML = `<div class="head"><svg viewBox="0 0 24 24"><path d="M4 7V5a1 1 0 011-1h2M17 4h2a1 1 0 011 1v2M20 17v2a1 1 0 01-1 1h-2M7 20H5a1 1 0 01-1-1v-2M8 9h8M8 12h8M8 15h5"/></svg>Text aus Bild<span class="sp"></span><button class="x" title="Schließen">✕</button></div>${inner}`;
    p.querySelector('.x').addEventListener('click', close);
    root.appendChild(p);
    window.addEventListener('keydown', onEsc, true);
    return p;
  }

  function showLoading() {
    panel('<div class="loading"><div class="spin"></div>Erkenne Text…</div>');
  }

  function showResult(res) {
    if (!res || !res.ok) {
      const p = panel('<div class="err"></div>');
      p.querySelector('.err').textContent = (res && res.error) || 'Texterkennung fehlgeschlagen.';
      return;
    }
    const text = (res.text || '').trim();
    const p = panel(`<textarea spellcheck="false"></textarea>
      <div class="foot"><span class="msg"></span><button class="ghost again">Neuer Bereich</button><button class="primary copy">Kopieren</button></div>`);
    const ta = p.querySelector('textarea');
    const msg = p.querySelector('.msg');
    ta.value = text;
    if (!text) msg.textContent = 'Kein Text erkannt.';
    const copy = async () => {
      try { await navigator.clipboard.writeText(ta.value); msg.textContent = 'In die Zwischenablage kopiert ✓'; }
      catch (e) { ta.select(); document.execCommand('copy'); msg.textContent = 'Kopiert ✓'; }
    };
    p.querySelector('.copy').addEventListener('click', copy);
    p.querySelector('.again').addEventListener('click', startSelect);
    if (text) copy().catch(() => { msg.textContent = 'Zum Kopieren auf „Kopieren“ klicken.'; });
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.cmd === 'ocr:start') { startSelect(); sendResponse({ ok: true }); }
  });
})();
