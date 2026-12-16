/* myplaces.js — i posti di chi guarda la mappa.
   Chiunque, anche senza iscrizione, può appoggiare un punto dove vuole: resta sul suo dispositivo
   e si porta dietro il suo bollettino (alba, tramonto, ora blu, via lattea, cielo dei prossimi giorni).
   È la parte che funziona con un solo utente: nessun altro deve aver fatto niente perché serva.

   Niente di tutto questo tocca il database: i punti stanno in localStorage, le previsioni in cache. */
window.MyPlaces = (() => {
  "use strict";
  const KEY = "fcph-my-places";
  const SKY = "fcph-my-sky";          // meteo, qualche ora
  const ELEV = "fcph-my-elev";        // quote, per sempre (un punto non cambia altezza)
  const DAY = 864e5, STEP = 10 * 60000, SKY_TTL = 3 * 36e5;

  const $ = (s, r = document) => r.querySelector(s);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const T = s => (window.I18N ? I18N.t(s) : s);
  const num = v => (Number.isFinite(+v) ? +v : null);

  /* ---------- quello che sta sul dispositivo ---------- */
  const read = k => { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch { return null; } };
  const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };

  function all() {
    const l = read(KEY);
    return Array.isArray(l) ? l.filter(p => p && Number.isFinite(+p.lat) && Number.isFinite(+p.lon))
      .map(p => ({ ...p, lat: +p.lat, lon: +p.lon })) : [];
  }
  const listeners = new Set();
  const emit = () => listeners.forEach(f => { try { f(all()); } catch {} });
  function put(p) {
    const l = all();
    const i = l.findIndex(x => x.id === p.id);
    if (i >= 0) l[i] = p; else l.push(p);
    write(KEY, l); emit();
    return p;
  }
  function remove(id) { write(KEY, all().filter(p => p.id !== id)); emit(); }

  /* Tanti punti in una volta: una scrittura sola, e si dice quanti ne sono entrati davvero,
     perché lo spazio sul dispositivo è finito e un rifiuto va raccontato, non ingoiato. */
  function putMany(list) {
    if (!Array.isArray(list) || !list.length) return 0;
    const l = all(), before = l.length;
    const by = new Map(l.map((x, i) => [x.id, i]));
    for (const p of list) {
      if (!p || !Number.isFinite(+p.lat) || !Number.isFinite(+p.lon)) continue;
      const i = by.get(p.id);
      const row = { ...p, lat: +p.lat, lon: +p.lon };
      if (i >= 0) l[i] = row; else { by.set(p.id, l.length); l.push(row); }
    }
    // se la scrittura non passa, in memoria resta intatto quello di prima: non si è rotto niente
    if (!write(KEY, l)) return -1;
    emit();
    return l.length - before;
  }

  /* ---------- il cielo, calcolato qui sul telefono ---------- */
  const noonOf = (d = new Date()) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12, 0, 0, 0).getTime();

  function sun(p, base) {
    if (typeof Astro === "undefined") return {};
    const t = Astro.sunTimes(base, p.lat, p.lon, [-0.833, -6]);
    return { rise: t["-0.833"]?.rise ?? null, set: t["-0.833"]?.set ?? null, blueEnd: t["-6"]?.set ?? null };
  }

  /* la notte che comincia stasera: buio vero (sole sotto −18° e luna giù) e finestra del centro galattico.
     La luna può spezzare la notte in due tronconi: si tiene il più lungo, non il primo e l'ultimo istante. */
  const MIN_DARK = 40 * 60000;

  function night(p, base) {
    if (typeof Astro === "undefined") return {};
    const from = base, to = base + DAY;
    const illum = Astro.moonIllum(from + DAY / 2).fraction;
    let best = null, run = null;
    for (let t = from; t <= to; t += STEP) {
      const dark = t < to
        && Astro.sunAlt(t, p.lat, p.lon) < -18
        && (illum < 0.05 || Astro.moonAlt(t, p.lat, p.lon) < -0.5);
      if (dark) {
        if (!run) run = { from: t, to: t, coreFrom: null, coreTo: null };
        run.to = t;
        if (Astro.coreAlt(t, p.lat, p.lon) > 10) { if (run.coreFrom == null) run.coreFrom = t; run.coreTo = t; }
      } else if (run) {
        if (!best || run.to - run.from > best.to - best.from) best = run;
        run = null;
      }
    }
    if (!best || (best.to - best.from) < MIN_DARK) return { illum, darkFrom: null, darkTo: null, coreFrom: null, coreTo: null };
    return { illum, darkFrom: best.from, darkTo: best.to, coreFrom: best.coreFrom, coreTo: best.coreTo };
  }

  /* ---------- quota e cielo dei prossimi giorni (una sola chiamata per tutti i posti) ---------- */
  const key4 = p => `${p.lat.toFixed(3)},${p.lon.toFixed(3)}`;

  /* open-meteo accetta un centinaio di coordinate per chiamata, non di più:
     oltre quella soglia l'URL viene rifiutato e il bollettino tornava vuoto senza dirlo. */
  const BATCH = 100;
  const chunks = (l, n = BATCH) => { const o = []; for (let i = 0; i < l.length; i += n) o.push(l.slice(i, i + n)); return o; };

  async function elevations(list) {
    const cache = read(ELEV) || {};
    const need = list.filter(p => !(key4(p) in cache));
    for (const part of chunks(need)) {
      try {
        const r = await fetch(`https://api.open-meteo.com/v1/elevation?latitude=${part.map(p => p.lat.toFixed(4)).join(",")}&longitude=${part.map(p => p.lon.toFixed(4)).join(",")}`);
        const j = await r.json();
        (j.elevation || []).forEach((e, i) => { if (Number.isFinite(+e) && part[i]) cache[key4(part[i])] = Math.round(+e); });
      } catch {}
    }
    if (need.length) write(ELEV, cache);
    return cache;
  }

  async function sky(list) {
    const sig = list.map(p => p.id).join("|");
    const c = read(SKY);
    if (c && Date.now() - c.at < SKY_TTL && c.sig === sig) return c.by || {};
    const by = {};
    for (const part of chunks(list)) {
      try {
        const lat = part.map(p => p.lat.toFixed(4)).join(","), lon = part.map(p => p.lon.toFixed(4)).join(",");
        const r = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}`
          + `&daily=weather_code,cloud_cover_mean,precipitation_sum&forecast_days=5&timezone=auto`);
        const j = await r.json();
        const rows = Array.isArray(j) ? j : [j];
        rows.forEach((row, i) => {
          const d = row?.daily; if (!d || !part[i]) return;
          by[part[i].id] = (d.time || []).map((day, k) => ({
            day,
            cloud: num(d.cloud_cover_mean?.[k]),
            code: num(d.weather_code?.[k]),
            rain: num(d.precipitation_sum?.[k])
          }));
        });
      } catch {}
    }
    if (Object.keys(by).length) write(SKY, { at: Date.now(), sig, by });
    return by;
  }

  /* un giorno è «buono» se il cielo è in gran parte libero e non piove */
  function clear(d) {
    if (!d) return false;
    if (d.cloud != null) return d.cloud <= 40 && (d.rain == null || d.rain < 1);
    if (d.code != null) return d.code <= 2 && (d.rain == null || d.rain < 1);   // 0–2: sereno o poco nuvoloso
    return false;
  }

  /* ---------- il bollettino di un posto ---------- */
  function brief(p, days, elev) {
    const base = noonOf();
    const s = sun(p, base), n = night(p, base);
    const known = Array.isArray(days) && days.length > 0;      // senza previsioni non si dice niente del cielo
    const good = known ? days.findIndex(clear) : -1;
    return {
      p, elev: elev?.[key4(p)] ?? null, sun: s, night: n, days: known ? days : [], known,
      goodIn: good,                                   // −1: nessun giorno sereno fra quelli noti
      next: good >= 0 ? (s.set != null ? s.set + good * DAY : base + good * DAY) : null
    };
  }

  /* ---------- i posti di Fabio intorno a questo punto ----------
     Un punto che uno si appoggia da solo è una coordinata; se Fabio ha fotografato lì accanto,
     diventa un posto con una storia. Qui si cerca il suo posto più vicino e si offre la sua foto,
     la guida dove racconta come l'ha scattata, e il modo di chiederglielo. */
  const FAB_HERE = 1.5, FAB_AREA = 25;      // km: «qui» e «in zona»
  const fmtKm = d => d < 1 ? `${Math.round(d * 1000 / 50) * 50} m` : d < 10 ? `${d.toFixed(1)} km` : `${Math.round(d)} km`;

  let fabList = null, fabAt = 0;            // l'elenco si ricostruisce da capo a ogni chiamata: una volta basta
  function fabAll() {
    if (fabList && Date.now() - fabAt < 30000) return fabList;
    try { fabList = typeof fabPlaces === "function" ? fabPlaces() : []; } catch { fabList = []; }
    fabAt = Date.now();
    return fabList;
  }

  function fabNear(p) {
    if (typeof distKm !== "function") return null;
    let best = null;
    try { fabAll().forEach(x => { const d = distKm(p, x); if (!best || d < best.d) best = { x, d }; }); }
    catch { return null; }
    return best && best.d <= FAB_AREA ? best : null;
  }

  function fabHtml(p) {
    const n = fabNear(p);
    if (!n) return "";
    const { x, d } = n;
    const ph = typeof fabPinPhoto === "function" ? fabPinPhoto(x) : null;
    const name = typeof fabName === "function" ? fabName(x) : "";
    const g = (x.guides || [])[0];
    const shot = (x.items || [])[0];
    return `<div class="mp-fab">
      ${ph ? `<img class="mp-fab-th" src="${esc(ph.thumb)}" alt="" loading="lazy" data-full="${esc(ph.full)}">` : ""}
      <div class="mp-fab-txt">
        <p class="mp-fab-k">★ ${d <= FAB_HERE ? T("Fabio shot here") : `${T("Fabio shot")} ${fmtKm(d)} ${T("from here")}`}</p>
        ${name ? `<p class="mp-fab-n">${esc(name)}</p>` : ""}
        <p class="mp-fab-a">
          ${shot ? `<button type="button" class="text-link" data-fabfor="${esc(p.id || "")}">${T("See the photo")}</button>` : ""}
          ${g ? `<a class="text-link" href="#g-${esc(g.g.slug)}" data-mpnav>${T("How I shot it")}</a>` : ""}
          <a class="text-link" href="#about" data-mpnav>${T("Ask Fabio")}</a>
        </p>
      </div>
    </div>`;
  }

  /* i collegamenti dentro le finestre: chiudere prima di navigare, se no la pagina cambia sotto */
  function wireFab(box, close) {
    box.querySelectorAll("[data-mpnav]").forEach(a => a.addEventListener("click", () => close()));
    box.querySelectorAll(".mp-fab-th").forEach(i => i.addEventListener("error", () => { if (i.dataset.full) { i.src = i.dataset.full; i.dataset.full = ""; } }));
    box.querySelectorAll("[data-fabfor]").forEach(b => b.addEventListener("click", () => {
      const p = all().find(x => x.id === b.dataset.fabfor), n = p && fabNear(p), first = n && (n.x.items || [])[0];
      if (!first || typeof openPhoto !== "function") return;
      close();
      openPhoto(first.id, n.x.items);
    }));
  }

  /* ---------- come si scrive ---------- */
  const fmtT = ms => ms == null ? "—" : new Intl.DateTimeFormat(window.I18N?.locale || "en-GB",
    { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(ms));
  const dayName = i => i === 0 ? T("tonight") : i === 1 ? T("tomorrow")
    : new Intl.DateTimeFormat(window.I18N?.locale || "en-GB", { weekday: "long" }).format(new Date(Date.now() + i * DAY));

  function cardHtml(b) {
    const { p, sun: s, night: n } = b;
    const core = n.coreFrom != null && n.coreTo != null && n.coreTo - n.coreFrom > 45 * 60000;
    const sky = !b.known ? ""
      : b.goodIn < 0
        ? `<p class="mp-sky"><span class="mp-bad">${T("No clear sky in the next few days")}</span></p>`
        : `<p class="mp-sky"><span class="mp-good">${T("Clear")} ${esc(dayName(b.goodIn))}</span></p>`;
    return `<li class="mp-item" data-mp="${esc(p.id)}">
      <div class="mp-top">
        <h4>${esc(p.name)}</h4>
        ${b.elev != null ? `<span class="mp-elev">${b.elev} m</span>` : ""}
      </div>
      ${sky}
      <ul class="mp-facts">
        <li><b>${T("Sunrise")}</b> ${fmtT(s.rise)}</li>
        <li><b>${T("Sunset")}</b> ${fmtT(s.set)}</li>
        ${s.blueEnd != null ? `<li><b>${T("Blue hour")}</b> ${T("until")} ${fmtT(s.blueEnd)}</li>` : ""}
        ${core ? `<li class="mp-core"><b>${T("Milky Way")}</b> ${fmtT(n.coreFrom)}–${fmtT(n.coreTo)}</li>`
               : n.darkFrom != null ? `<li><b>${T("Dark sky")}</b> ${fmtT(n.darkFrom)}–${fmtT(n.darkTo)}</li>` : ""}
      </ul>
      ${fabHtml(p)}
      <details class="mp-pulse" data-mppulse="${esc(p.id)}">
        <summary>${T("Conditions and light")}</summary>
        <div class="mp-pulse-in">
          <div class="pc-cond" data-cond></div>
          <div class="pc-wx" data-wx hidden></div>
          <div class="pc-wx pc-sea" data-sea hidden></div>
          <div class="pc-cams" data-cams hidden></div>
          <div data-photopulse><p class="pc-empty">${T("Loading…")}</p></div>
        </div>
      </details>
      <p class="mp-acts">
        <button type="button" class="text-link" data-mpgo="${esc(p.id)}">${T("Show on the map")}</button>
        <a class="text-link" href="https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lon}" target="_blank" rel="noopener">${T("Directions")}</a>
        <button type="button" class="text-link mp-del" data-mpdel="${esc(p.id)}">${T("Remove")}</button>
      </p>
    </li>`;
  }

  const emptyHtml = () => `<div class="mp-empty">
      <p class="mp-empty-t">${T("Drop your first point")}</p>
      <p>${T("Search for a place, hold your finger on the map where you want to shoot, give it a name. That is all.")}</p>
      <p class="mp-empty-s">${T("It stays on this device, yours alone.")}</p>
      <button type="button" class="outline-link" id="mpAddHere">${T("Add a place")}</button>
      <p class="mp-empty-i"><button type="button" class="text-link" data-mpimp>${T("Or bring in the places you saved on Google Maps")}</button></p>
    </div>`;

  /* ---------- il pannello ---------- */
  let dlg = null;

  /* Il pannello mostra una finestra di punti, non tutti: con qualche migliaio di posti importati
     il bollettino di ognuno sarebbe migliaia di calcoli e una pila di richieste per niente. */
  const PANEL_N = 100;

  async function panel(limit = PANEL_N) {
    const everything = all().slice().sort((a, b) => (b.at || 0) - (a.at || 0));
    const list = everything.slice(0, limit);
    const more = everything.length - list.length;
    if (!dlg) {
      dlg = document.createElement("dialog");
      dlg.id = "mpDialog"; dlg.className = "wz-dialog mp-dialog";
      document.body.appendChild(dlg);
    }
    const head = n => `<header class="wz-head">
        <div><span class="eyebrow">${T("On this device")}</span><h2>${T("My places")}</h2></div>
        <button class="dialog-close" type="button" data-mpclose aria-label="${T("Close")}">✕</button>
      </header>${n}`;

    dlg.innerHTML = head(`<div class="wz-body"><p class="mp-load">${T("Reading the sky…")}</p></div>`);
    if (!dlg.open) dlg.showModal();
    dlg.querySelector("[data-mpclose]").addEventListener("click", () => dlg.close());

    if (!list.length) {
      dlg.innerHTML = head(`<div class="wz-body">${emptyHtml()}</div>`);
      dlg.querySelector("[data-mpclose]").addEventListener("click", () => dlg.close());
      dlg.querySelector("#mpAddHere")?.addEventListener("click", () => { dlg.close(); addHere(); });
      dlg.querySelector("[data-mpimp]")?.addEventListener("click", () => { dlg.close(); window.MyImport?.open(); });
      return;
    }

    const elev = await elevations(list);
    const days = await sky(list);
    const briefs = list.map(p => brief(p, days[p.id], elev))
      .sort((a, b) => (a.goodIn < 0) - (b.goodIn < 0) || (a.goodIn - b.goodIn) || a.p.name.localeCompare(b.p.name));
    const goodN = briefs.filter(b => b.goodIn >= 0 && b.goodIn <= 3).length;
    const anySky = briefs.some(b => b.known);
    const headline = !anySky
      ? `${T("Your places, with the light of each one.")}`
      : goodN
        ? `<b>${goodN}</b> ${T(goodN === 1 ? "of your places is good in the next few days" : "of your places are good in the next few days")}`
        : T("None of your places has a clear sky in the next few days.");

    dlg.innerHTML = head(`<div class="wz-body">
      <p class="mp-count">${headline}</p>
      <ul class="mp-list">${briefs.map(cardHtml).join("")}</ul>
      ${more > 0 ? `<p class="mp-more"><button type="button" class="outline-link" data-mpmore>${T("Show more")}</button>
        <span>${T("Showing")} ${list.length} ${T("of")} ${everything.length}</span></p>` : ""}
      <p class="mp-foot">${T("These places are kept on this device only.")}
        <button type="button" class="text-link" data-mpimp>${T("Import from Google Maps")}</button></p>
    </div>`);
    dlg.querySelector("[data-mpclose]").addEventListener("click", () => dlg.close());
    dlg.querySelector("[data-mpmore]")?.addEventListener("click", () => panel(limit + PANEL_N));
    dlg.querySelector("[data-mpimp]")?.addEventListener("click", () => { dlg.close(); window.MyImport?.open(); });
    dlg.querySelectorAll("[data-mpdel]").forEach(b => b.addEventListener("click", () => {
      if (b.dataset.sure !== "1") { b.dataset.sure = "1"; b.textContent = T("Confirm"); return; }
      remove(b.dataset.mpdel); panel(limit);
    }));
    dlg.querySelectorAll("[data-mpgo]").forEach(b => b.addEventListener("click", () => {
      const p = all().find(x => x.id === b.dataset.mpgo);
      dlg.close();
      if (p) focus(p);
    }));
    wireFab(dlg, () => dlg.close());
    // Place pulse e Photo pulse: si montano alla prima apertura, non prima (sono chiamate di rete)
    dlg.querySelectorAll("[data-mppulse]").forEach(dt => dt.addEventListener("toggle", () => {
      if (!dt.open || dt.dataset.on) return;
      dt.dataset.on = "1";
      const p = all().find(x => x.id === dt.dataset.mppulse);
      if (p) window.SpotsPulse?.mount(dt, p);
    }));
  }

  /* ---------- aggiungere un punto: una sola domanda ---------- */
  let adlg = null;
  function add(lat, lon, suggested = "") {
    lat = num(lat); lon = num(lon);
    if (lat == null || lon == null) return;
    if (!adlg) {
      adlg = document.createElement("dialog");
      adlg.id = "mpAdd"; adlg.className = "wz-dialog mp-add";
      document.body.appendChild(adlg);
    }
    adlg.innerHTML = `<form method="dialog" class="mp-form">
      <header class="wz-head"><div><span class="eyebrow">${T("Yours only")}</span><h2>${T("Name this place")}</h2></div>
        <button class="dialog-close" type="button" data-mpx aria-label="${T("Close")}">✕</button></header>
      <div class="wz-body">
        <label class="mp-label">${T("Name")}
          <input type="text" id="mpName" maxlength="60" autocomplete="off" value="${esc(suggested).slice(0, 60)}" placeholder="${T("e.g. The bend above the village")}">
        </label>
        <p class="mp-coord">${lat.toFixed(5)}, ${lon.toFixed(5)}</p>
        ${fabHtml({ id: "", lat, lon })}
        <p class="mp-note">${T("It stays on this device, and nobody else sees it.")}</p>
      </div>
      <footer class="wz-foot"><span></span><button type="button" class="outline-link" id="mpSave">${T("Save")}</button></footer>
    </form>`;
    if (!adlg.open) adlg.showModal();
    const input = adlg.querySelector("#mpName");
    setTimeout(() => { input?.focus(); input?.select(); }, 60);
    adlg.querySelector("[data-mpx]").addEventListener("click", () => adlg.close());

    // un nome di cortesia, se il posto ne ha uno: resta modificabile, e se il campo è vuoto vale come nome
    let guess = "";
    fetch(`https://photon.komoot.io/reverse?lat=${lat}&lon=${lon}&limit=1`)
      .then(r => r.json())
      .then(j => {
        const f = j?.features?.[0]?.properties;
        const nm = (f?.name || "").trim(), city = (f?.city || f?.town || f?.village || f?.county || "").trim();
        // il comune si aggiunge solo se il nome è corto: «Istituto per la storia del Risorgimento Italiano · Roma» non sta da nessuna parte
        guess = nm && city && nm.length + city.length <= 32 ? `${nm} · ${city}` : (nm || city);
        if (guess && input && !input.value) input.placeholder = guess;
      }).catch(() => {});

    const done = () => {
      const name = (input?.value || "").trim() || guess.trim() || T("My place");
      const p = put({ id: `m${Date.now().toString(36)}`, name: name.slice(0, 60), lat, lon, at: Date.now() });
      adlg.close();
      window.fcTrack?.("SpotFolk: own place added");
      draw();
      if (api.map) pins.get(p.id)?.openPopup();
    };
    adlg.querySelector("#mpSave").addEventListener("click", done);
    wireFab(adlg, () => adlg.close());
    input?.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); done(); } });
  }

  const addHere = () => { if (api.map) { const c = api.map.getCenter(); add(c.lat, L.Util.wrapNum(c.lng, [-180, 180], true)); } };

  /* ---------- i pin sulla mappa ---------- */
  const api = { map: null };
  let layer = null;
  const pins = new Map();

  const ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h12v18l-6-5-6 5z"/></svg>`;

  function popupHtml(p) {
    const base = noonOf(), s = sun(p, base), n = night(p, base);
    const core = n.coreFrom != null && n.coreTo != null && n.coreTo - n.coreFrom > 45 * 60000;
    return `<div class="mp-pop">
      <p class="mp-pop-k">${T("Your place")}</p>
      <h3>${esc(p.name)}</h3>
      <ul class="mp-facts">
        <li><b>${T("Sunrise")}</b> ${fmtT(s.rise)}</li>
        <li><b>${T("Sunset")}</b> ${fmtT(s.set)}</li>
        ${core ? `<li class="mp-core"><b>${T("Milky Way")}</b> ${fmtT(n.coreFrom)}–${fmtT(n.coreTo)}</li>` : ""}
      </ul>
      ${fabHtml(p)}
      <p class="mp-acts">
        <button type="button" class="text-link" data-mppanel>${T("My places")}</button>
        <button type="button" class="text-link mp-del" data-mpdelp="${esc(p.id)}">${T("Remove")}</button>
      </p>
    </div>`;
  }

  /* Con molti punti non si disegna tutto: si disegna quello che si vede, e si ridisegna quando la mappa si sposta.
     Mille segnaposti tutti insieme bloccano il telefono, e nove su dieci sarebbero comunque fuori schermo. */
  const DRAW_CAP = 400;
  function onScreen() {
    const l = all();
    if (l.length <= DRAW_CAP || !api.map) return l;
    try {
      const b = api.map.getBounds().pad(0.3);
      const inside = l.filter(p => b.contains([p.lat, p.lon]));
      return inside.length > DRAW_CAP ? inside.slice(0, DRAW_CAP) : inside;
    } catch { return l.slice(0, DRAW_CAP); }
  }

  function draw() {
    if (!api.map || typeof L === "undefined") return;
    if (!layer) layer = L.layerGroup().addTo(api.map);
    layer.clearLayers(); pins.clear();
    onScreen().forEach(p => {
      const m = L.marker([p.lat, p.lon], { title: p.name, riseOnHover: true,
        icon: L.divIcon({ className: "", iconSize: [30, 30], iconAnchor: [15, 15], popupAnchor: [0, -14],
          html: `<div class="mp-pin" title="${esc(p.name)}">${ICON}</div>` }) })
        .addTo(layer)
        .bindTooltip(esc(p.name), { direction: "top" })
        // su telefono 260 px non bastano al riquadro con la miniatura: il testo andava a capo a ogni parola
        .bindPopup(() => popupHtml(p), { className: "fab-pop mp-pop-wrap", minWidth: 236,
          maxWidth: Math.max(236, Math.min(320, (window.innerWidth || 360) - 72)),
          maxHeight: Math.max(240, Math.round((window.innerHeight || 640) * 0.55)) });
      m.on("popupopen", e => {
        const el = e.popup.getElement();
        el?.querySelector("[data-mppanel]")?.addEventListener("click", () => { api.map.closePopup(); panel(); });
        el?.querySelector("[data-mpdelp]")?.addEventListener("click", ev => {
          const b = ev.currentTarget;
          if (b.dataset.sure !== "1") { b.dataset.sure = "1"; b.textContent = T("Confirm"); return; }
          api.map.closePopup(); remove(p.id); draw();
        });
        if (el) wireFab(el, () => api.map.closePopup());
      });
      pins.set(p.id, m);
    });
  }

  /* Andare su un punto: la mappa si sposta, si ridisegna (il segnaposto potrebbe non essere ancora
     sullo schermo) e solo allora si apre il riquadro. */
  function focus(p) {
    if (!api.map || !p) return;
    let done = false;
    const go = () => { if (done) return; done = true; draw(); pins.get(p.id)?.openPopup(); };
    api.map.once("moveend", go);
    api.map.setView([p.lat, p.lon], Math.max(api.map.getZoom(), 13));
    setTimeout(go, 500);
  }

  function mount(map) {
    api.map = map;
    draw();
    map.on("moveend", () => { if (all().length > DRAW_CAP) draw(); });
    map.on("unload", () => { layer = null; pins.clear(); });
  }

  listeners.add(() => draw());

  return { all, add, addHere, remove, panel, mount, draw, putMany, focus,
    count: () => all().length, onChange: f => listeners.add(f) };
})();
