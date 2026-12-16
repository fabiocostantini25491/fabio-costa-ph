/* mpimport.js — portare in mappa i posti già salvati su Google Maps.
   Lo zip di Google Takeout, o un singolo CSV, si legge qui sul dispositivo: il file non esce di qui,
   e i punti finiscono fra i posti personali, che restano su questo dispositivo come tutti gli altri.

   Due cose rendono il lavoro meno ovvio di quanto sembri:
   — metà dei link di Google non contiene le coordinate, ma solo il codice della scheda del luogo,
     e per quelli il punto va ritrovato cercando il nome;
   — l'esportazione non ha date, ma è in ordine dal più recente al più vecchio: è l'unico appiglio
     per distinguere i punti appena salvati da quelli di anni fa, quindi l'ordine del file si rispetta. */
window.MyImport = (() => {
  "use strict";

  const T = s => (window.I18N ? I18N.t(s) : s);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const nf = n => n.toLocaleString(document.documentElement.lang || "en");

  /* ---------- lo zip, senza librerie ---------- */
  async function inflate(bytes) {
    if (typeof DecompressionStream === "undefined") throw new Error("noinflate");
    const s = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(s).arrayBuffer());
  }

  async function readZip(buf) {
    const dv = new DataView(buf), u8 = new Uint8Array(buf);
    let eo = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 66000); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eo = i; break; }
    }
    if (eo < 0) throw new Error("nozip");
    const n = dv.getUint16(eo + 10, true);
    let off = dv.getUint32(eo + 16, true);
    const out = [];
    for (let k = 0; k < n && off + 46 <= u8.length; k++) {
      if (dv.getUint32(off, true) !== 0x02014b50) break;
      const method = dv.getUint16(off + 10, true);
      const csize = dv.getUint32(off + 20, true);
      const nlen = dv.getUint16(off + 28, true);
      const elen = dv.getUint16(off + 30, true);
      const clen = dv.getUint16(off + 32, true);
      const lho = dv.getUint32(off + 42, true);
      const name = new TextDecoder().decode(u8.subarray(off + 46, off + 46 + nlen));
      off += 46 + nlen + elen + clen;
      if (!/\.csv$/i.test(name) || csize === 0xffffffff) continue;
      const lnlen = dv.getUint16(lho + 26, true), lelen = dv.getUint16(lho + 28, true);
      const start = lho + 30 + lnlen + lelen;
      const raw = u8.subarray(start, start + csize);
      const data = method === 0 ? raw : await inflate(raw);
      out.push({ name: name.split("/").pop().replace(/\.csv$/i, ""), text: new TextDecoder("utf-8").decode(data) });
    }
    return out;
  }

  /* ---------- il CSV, con le note che vanno a capo dentro le virgolette ---------- */
  function parseCsv(text) {
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    const rows = []; let row = [], f = "", q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; }
        else f += c;
      } else if (c === '"') q = true;
      else if (c === ",") { row.push(f); f = ""; }
      else if (c === "\n") { row.push(f); f = ""; rows.push(row); row = []; }
      else if (c !== "\r") f += c;
    }
    if (f !== "" || row.length) { row.push(f); rows.push(row); }
    return rows;
  }

  /* ---------- le coordinate, quando il link le porta con sé ---------- */
  const RX = [
    /\/maps\/search\/(-?\d{1,3}\.\d+),\s*(-?\d{1,3}\.\d+)/,
    /!3d(-?\d{1,3}\.\d+)!4d(-?\d{1,3}\.\d+)/,
    /\/@(-?\d{1,3}\.\d+),(-?\d{1,3}\.\d+)/,
    /[?&]q=(-?\d{1,3}\.\d+),\s*(-?\d{1,3}\.\d+)/,
    /[?&]ll=(-?\d{1,3}\.\d+),\s*(-?\d{1,3}\.\d+)/
  ];
  function coordsOf(url) {
    for (const rx of RX) {
      const m = rx.exec(url);
      if (!m) continue;
      const lat = +m[1], lon = +m[2];
      if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && (lat || lon)) return { lat, lon };
    }
    return null;
  }

  /* Il link di una scheda di Google porta il codice del luogo: è la prova migliore che due righe
     sono lo stesso posto, meglio del nome e meglio delle coordinate. */
  const ID_RX = /!1s(0x[0-9a-f]+:0x[0-9a-f]+|ChIJ[A-Za-z0-9_-]+)/i;
  const idOf = url => (ID_RX.exec(url) || ["", ""])[1];

  const k4 = (lat, lon) => `${lat.toFixed(4)},${lon.toFixed(4)}`;
  const norm = s => String(s).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();

  /* ---------- da righe a punti, nell'ordine del file ---------- */
  function pointsFrom(text) {
    const rows = parseCsv(text).filter(r => r.some(c => c.trim()));
    if (rows.length < 2) return [];
    const head = rows[0].map(h => h.trim().toLowerCase());
    const col = (...names) => head.findIndex(h => names.includes(h));
    const iT = col("titolo", "title"), iN = col("nota", "note"), iU = col("url", "link");
    if (iU < 0) return [];
    const out = [];
    for (const r of rows.slice(1)) {
      const url = (r[iU] || "").trim();
      if (!url) continue;
      const title = (iT >= 0 ? r[iT] : "").trim(), note = (iN >= 0 ? r[iN] : "").trim();
      // un segnaposto piantato a mano si chiama «55°26'23.0"N 2°02'20.1"W»: il nome vero, se c'è, sta nella nota
      const dms = /^\s*\d{1,3}\s*°/.test(title);
      const name = (dms ? (note || title) : (title || note)) || T("Pinned point");
      const c = coordsOf(url);
      out.push({ name: name.slice(0, 60), lat: c ? c.lat : null, lon: c ? c.lon : null, q: dms ? "" : title, gid: idOf(url), dms });
    }
    return out;
  }

  /* ---------- i doppioni: dentro al file, e contro quello che è già in mappa ---------- */
  function sift(pts) {
    const mine = (window.MyPlaces?.all() || []);
    const hereG = new Set(mine.map(p => p.gid).filter(Boolean));
    const hereC = new Set(mine.map(p => k4(p.lat, p.lon)));
    const hereN = new Set(mine.map(p => norm(p.name)).filter(Boolean));

    /* Un nome si può usare come prova solo se distingue. «Segnaposto inserito» è il titolo che Google
       mette a ogni punto piantato a mano e nel file compare centinaia di volte: fidarsi del nome
       cancellerebbe centinaia di posti veri. Lo stesso vale per «Parcheggio» o «Punto panoramico».
       Quindi un nome che ricorre più di due volte nel file non vale come prova di niente. */
    const freq = new Map();
    for (const p of pts) { const n = norm(p.name); if (n) freq.set(n, (freq.get(n) || 0) + 1); }
    const tells = p => { const n = norm(p.name); return n && !p.dms && freq.get(n) <= 2 ? n : ""; };

    const seenG = new Set(), seenC = new Set(), seenN = new Set();
    const keep = [];
    let dupFile = 0, dupMap = 0;
    for (const p of pts) {
      const gk = p.gid || "";
      const ck = p.lat != null ? k4(p.lat, p.lon) : "";
      const nk = tells(p);
      const was = s => (s === "map" ? (gk && hereG.has(gk)) || (ck && hereC.has(ck)) || (nk && hereN.has(nk))
                                   : (gk && seenG.has(gk)) || (ck && seenC.has(ck)) || (nk && seenN.has(nk)));
      if (was("map")) { dupMap++; continue; }
      if (gk || ck || nk) {
        if (was("file")) { dupFile++; continue; }
        if (gk) seenG.add(gk);
        if (ck) seenC.add(ck);
        if (nk) seenN.add(nk);
      }
      keep.push(p);
    }
    return { keep, dupFile, dupMap };
  }

  /* ---------- cercare per nome quello che il link non dice ---------- */
  let stop = false;

  /* Cercare «Parcheggio» o «Punto panoramico» nel mondo intero dà un risultato a caso. Ma l'elenco è
     in ordine di salvataggio, quindi i vicini di riga stanno quasi sempre nella stessa zona: si prende
     il punto con coordinate più vicino nell'elenco e lo si usa come ancora della ricerca. */
  function anchors(list) {
    const n = list.length, L = new Array(n).fill(-1), R = new Array(n).fill(-1);
    let k = -1;
    for (let i = 0; i < n; i++) { if (list[i].lat != null) k = i; L[i] = k; }
    k = -1;
    for (let i = n - 1; i >= 0; i--) { if (list[i].lat != null) k = i; R[i] = k; }
    return list.map((_, i) => {
      const l = L[i], r = R[i];
      if (l < 0 && r < 0) return null;
      if (l < 0) return list[r];
      if (r < 0) return list[l];
      return (i - l) <= (r - i) ? list[l] : list[r];
    });
  }

  async function locate(list, onStep) {
    const anc = anchors(list);
    for (let i = 0; i < list.length; i++) {
      if (stop) break;
      const p = list[i];
      if (p.lat != null || !p.q) { onStep(i + 1, list.length); continue; }
      try {
        const a = anc[i];
        const bias = a ? `&lat=${a.lat.toFixed(3)}&lon=${a.lon.toFixed(3)}` : "";
        const r = await fetch(`https://photon.komoot.io/api?limit=1&q=${encodeURIComponent(p.q)}${bias}`);
        const f = (await r.json())?.features?.[0];
        const c = f?.geometry?.coordinates;
        if (Array.isArray(c) && Number.isFinite(+c[0]) && Number.isFinite(+c[1])) { p.lon = +c[0]; p.lat = +c[1]; p.guessed = true; }
      } catch {}
      onStep(i + 1, list.length);
      await new Promise(r => setTimeout(r, 140));
    }
  }

  /* ---------- la finestra ---------- */
  let dlg = null, lists = [], pts = [], chosen = "";

  const head = inner => `<header class="wz-head">
      <div><span class="eyebrow">${T("On this device")}</span><h2>${T("Import from Google Maps")}</h2></div>
      <button class="dialog-close" type="button" data-mix aria-label="${T("Close")}">✕</button>
    </header>${inner}`;

  function paint(inner) {
    dlg.innerHTML = head(inner);
    dlg.querySelector("[data-mix]").addEventListener("click", () => dlg.close());
  }

  function open() {
    if (!dlg) {
      dlg = document.createElement("dialog");
      dlg.id = "mpImport"; dlg.className = "wz-dialog mp-dialog mi-dialog";
      document.body.appendChild(dlg);
    }
    stop = false; lists = []; pts = []; chosen = "";
    showPick();
    if (!dlg.open) dlg.showModal();
  }

  function showPick() {
    paint(`<div class="wz-body">
      <p class="mi-lead">${T("Google can hand you your saved places as a file. Choose it here and the places land on the map.")}</p>
      <ol class="mi-steps">
        <li>${T("Open takeout.google.com and press Deselect all.")}</li>
        <li>${T("Tick only Saved, then create the export.")}</li>
        <li>${T("Choose the .zip you receive, or a single .csv from inside it.")}</li>
      </ol>
      <label class="mi-drop">
        <input type="file" id="miFile" accept=".zip,.csv,application/zip,text/csv">
        <span>${T("Choose the file")}</span>
      </label>
      <p class="mp-note">${T("The file is read on this device and is not sent anywhere.")}</p>
    </div>`);
    dlg.querySelector("#miFile").addEventListener("change", async e => {
      const f = e.target.files?.[0];
      if (!f) return;
      paint(`<div class="wz-body"><p class="mp-load">${T("Reading the file…")}</p></div>`);
      try {
        if (/\.zip$/i.test(f.name)) lists = await readZip(await f.arrayBuffer());
        else lists = [{ name: f.name.replace(/\.csv$/i, ""), text: await f.text() }];
      } catch (err) {
        return showError(String(err.message) === "noinflate"
          ? T("This browser cannot open a .zip here. Unzip it and choose one .csv instead.")
          : T("This file does not look like a Google Takeout export."));
      }
      lists = lists.map(l => ({ ...l, pts: pointsFrom(l.text) })).filter(l => l.pts.length);
      if (!lists.length) return showError(T("No saved places found in this file."));
      if (lists.length === 1) { chosen = lists[0].name; pts = lists[0].pts; return showConfirm(); }
      showLists();
    });
  }

  function showError(msg) {
    paint(`<div class="wz-body"><p class="mi-err">${esc(msg)}</p>
      <p class="mp-acts"><button type="button" class="outline-link" data-miback>${T("Choose another file")}</button></p></div>`);
    dlg.querySelector("[data-miback]").addEventListener("click", showPick);
  }

  function showLists() {
    const rows = lists.map((l, i) => {
      const gps = l.pts.filter(p => p.lat != null).length;
      return `<li><button type="button" class="mi-list" data-mil="${i}">
        <b>${esc(l.name)}</b>
        <em>${nf(l.pts.length)} ${T(l.pts.length === 1 ? "place" : "places")} · ${nf(gps)} ${T("with coordinates")}</em>
      </button></li>`;
    }).join("");
    paint(`<div class="wz-body">
      <p class="mi-lead">${T("Your export holds more than one list. Which one?")}</p>
      <ul class="mi-lists">${rows}</ul>
    </div>`);
    dlg.querySelectorAll("[data-mil]").forEach(b => b.addEventListener("click", () => {
      const l = lists[+b.dataset.mil]; chosen = l.name; pts = l.pts; showConfirm();
    }));
  }

  function showConfirm() {
    const { keep, dupFile, dupMap } = sift(pts);
    if (!keep.length) {
      return showError(T("Every place in this list is already on your map."));
    }
    const gps = keep.filter(p => p.lat != null).length;
    const named = keep.length - gps;
    const def = Math.min(25, keep.length);
    const facts = [
      `${nf(gps)} ${T("have coordinates in the link, and go straight on the map")}`,
      named ? `${nf(named)} ${T("are Google place cards: the point has to be looked up by name")}` : "",
      dupFile ? `${nf(dupFile)} ${T("saved twice in the file")}` : "",
      dupMap ? `${nf(dupMap)} ${T("already on your map")}` : ""
    ].filter(Boolean).map(s => `<li>${s}</li>`).join("");

    paint(`<div class="wz-body">
      <p class="mi-lead"><b>${esc(chosen)}</b> — ${nf(keep.length)} ${T("places, newest first.")}</p>
      <ul class="mi-facts">${facts}</ul>
      <label class="mi-howmany">${T("Import the most recent")}
        <input type="range" id="miN" min="1" max="${keep.length}" value="${def}">
        <output id="miOut">${nf(def)}</output>
      </label>
      <p class="mi-quick">${[10, 25, 50, 100, keep.length].filter((v, i, a) => v <= keep.length && a.indexOf(v) === i)
        .map(v => `<button type="button" class="text-link" data-miq="${v}">${v === keep.length ? T("all") : v}</button>`).join("")}</p>
      ${named ? `<label class="mi-opt"><input type="checkbox" id="miGeo" checked>
        <span>${T("Look up the ones Google stored as a link")} <em id="miSec"></em></span></label>` : ""}
      <p class="mp-note">${T("Above a few hundred the map gets crowded: you can always import more later.")}</p>
      <p class="mp-acts"><button type="button" class="outline-link" id="miGo">${T("Import")}</button></p>
    </div>`);

    const rng = dlg.querySelector("#miN"), out = dlg.querySelector("#miOut");
    const sec = dlg.querySelector("#miSec");
    const howLong = n => (n < 90 ? `${n} ${T("seconds")}` : `${Math.round(n / 60)} ${T("minutes")}`);
    const sync = () => {
      const n = +rng.value;
      out.textContent = nf(n);
      if (!sec) return;
      const miss = keep.slice(0, n).filter(p => p.lat == null && p.q).length;
      sec.textContent = miss ? `— ${nf(miss)} ${T("of them, about")} ${howLong(Math.max(1, Math.round(miss * 0.2)))}` : "";
    };
    rng.addEventListener("input", sync);
    dlg.querySelectorAll("[data-miq]").forEach(b => b.addEventListener("click", () => { rng.value = b.dataset.miq; sync(); }));
    dlg.querySelector("#miGo").addEventListener("click", () => run(keep.slice(0, +rng.value), !!dlg.querySelector("#miGeo")?.checked));
  }

  async function run(list, geo) {
    stop = false;
    const total = list.length;
    paint(`<div class="wz-body">
      <p class="mp-load" id="miProg">${T("Putting them on the map…")}</p>
      <p class="mp-acts"><button type="button" class="text-link" data-mistop>${T("Stop")}</button></p>
    </div>`);
    dlg.querySelector("[data-mistop]").addEventListener("click", () => { stop = true; });
    const prog = dlg.querySelector("#miProg");

    if (geo) {
      await locate(list, (i, n) => { if (prog) prog.textContent = `${T("Looking up the places…")} ${nf(i)}/${nf(n)}`; });
    }

    const ready = list.filter(p => p.lat != null);
    const base = Date.now();
    const made = ready.map((p, i) => ({
      id: `g${(base - i).toString(36)}${i.toString(36)}`,
      name: p.name, lat: p.lat, lon: p.lon, at: base - i * 1000,
      // il codice della scheda si conserva: è quello che impedisce a un secondo import di rifare tutto
      src: "gmaps", gid: p.gid || undefined, guessed: p.guessed ? 1 : undefined
    }));
    const added = window.MyPlaces?.putMany(made) ?? 0;
    if (added < 0) {
      return showError(T("There is no room left on this device for all of these. Import a smaller batch."));
    }
    window.fcTrack?.("SpotFolk: places imported");

    const missed = total - made.length;
    const guessed = made.filter(p => p.guessed).length;
    paint(`<div class="wz-body">
      <p class="mi-lead"><b>${nf(made.length)}</b> ${T(made.length === 1 ? "place is on your map." : "places are on your map.")}</p>
      ${guessed ? `<p class="mp-note">${nf(guessed)} ${T("of them were found by name, so give those a look: a point called Parking can land on the wrong one.")}</p>` : ""}
      ${missed ? `<p class="mp-note">${nf(missed)} ${T("were left out: Google stored only a link, and the name found nothing.")}</p>` : ""}
      <p class="mp-acts">
        <button type="button" class="outline-link" data-mipanel>${T("See them")}</button>
        <button type="button" class="text-link" data-miback>${T("Import another list")}</button>
      </p>
    </div>`);
    dlg.querySelector("[data-mipanel]").addEventListener("click", () => { dlg.close(); window.MyPlaces?.panel(); });
    dlg.querySelector("[data-miback]").addEventListener("click", () => { stop = false; lists.length > 1 ? showLists() : showPick(); });
  }

  return { open, _parseCsv: parseCsv, _coordsOf: coordsOf, _pointsFrom: pointsFrom, _readZip: readZip, _sift: sift };
})();
