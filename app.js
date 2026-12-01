(function () {
  'use strict';
  var DATA = window.SKI_DATA;
  var DIFF = {
    easy:         { label: 'Blau (leicht)',   color: '#2b8cff' },
    intermediate: { label: 'Rot (mittel)',    color: '#ff4d4f' },
    advanced:     { label: 'Schwarz (schwer)', color: '#1b1f2b' },
    freeride:     { label: 'Freeride',        color: '#ff9f1a' },
    unknown:      { label: 'Unklassifiziert', color: '#8a94a6' }
  };
  var SLOPE_STOPS = [[0, '#3ddc97'], [10, '#ffd23f'], [17, '#ff7a1a'], [24, '#e5252a'], [30, '#8e24aa']];
  var mode = 'difficulty';
  var tab = 'pistes';
  var active = { easy: true, intermediate: true, advanced: true, freeride: true, unknown: true, lifts: true };
  var selected = null; // { kind, name }

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function km(m) { return (m / 1000).toFixed(1).replace('.', ',') + ' km'; }
  function fmt(n, d) { return Number(n).toFixed(d || 0).replace('.', ','); }

  var pf = DATA.pistes.features, lf = DATA.lifts.features;

  // ---------- Skigebiete (Einteilung nach Lage des Mittelpunkts, von West nach Ost) ----------
  var AREAS = ['Lermoos / Ehrwald', 'Zugspitze', 'Garmisch-Classic'];
  function areaOf(f) {
    var c = f.geometry.coordinates, lon = 0;
    c.forEach(function (p) { lon += p[0]; });
    lon /= c.length;
    return lon < 10.975 ? AREAS[0] : lon < 11.035 ? AREAS[1] : AREAS[2];
  }
  pf.concat(lf).forEach(function (f) { f.properties.area = areaOf(f); });
  function byArea(items, areaFn, rowFn) {
    var html = '';
    AREAS.forEach(function (a) {
      var rows = items.filter(function (x) { return areaFn(x) === a; });
      if (!rows.length) return;
      html += '<li class="area-h">' + esc(a) + ' <b>' + rows.length + '</b></li>' + rows.map(rowFn).join('');
    });
    return html;
  }

  // ---------- Gruppierung nach Name (eine Piste besteht oft aus mehreren OSM-Teilstuecken) ----------
  function group(features, keyFn) {
    var map = {};
    features.forEach(function (f) {
      var k = keyFn(f.properties);
      (map[k] = map[k] || []).push(f);
    });
    return Object.keys(map).map(function (k) { return { key: k, feats: map[k] }; });
  }
  var pisteGroups = group(pf, function (p) { return p.name + '|' + p.difficulty + '|' + p.area; }).map(function (g) {
    var ps = g.feats.map(function (f) { return f.properties; });
    var longest = ps.slice().sort(function (a, b) { return b.length - a.length; })[0];
    return {
      name: ps[0].name, difficulty: ps[0].difficulty, area: ps[0].area, feats: g.feats,
      length: ps.reduce(function (s, p) { return s + p.length; }, 0),
      drop: ps.reduce(function (s, p) { return s + p.drop; }, 0),
      top: Math.max.apply(null, ps.map(function (p) { return p.top; })),
      bottom: Math.min.apply(null, ps.map(function (p) { return p.bottom; })),
      maxSlope: Math.max.apply(null, ps.map(function (p) { return p.maxSlope; })),
      avgSlope: ps.reduce(function (s, p) { return s + p.avgSlope * p.length; }, 0) / Math.max(1, ps.reduce(function (s, p) { return s + p.length; }, 0)),
      profile: longest.profile
    };
  }).sort(function (a, b) { return b.length - a.length; });
  var liftList = lf.map(function (f) { return f.properties; }).sort(function (a, b) { return b.rise - a.rise; });

  // ---------- Karte ----------
  var map, geolocate = null;
  try {
    map = new maplibregl.Map({
      container: 'map',
      style: 'https://tiles.openfreemap.org/styles/liberty',
      center: [11.02, 47.44], zoom: 11.6, pitch: 35, bearing: -15, maxPitch: 70,
      attributionControl: { compact: true }
    });
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
    geolocate = new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: true }, trackUserLocation: true, showAccuracyCircle: true, fitBoundsOptions: { maxZoom: 14 } });
    map.addControl(geolocate, 'top-right');
  } catch (err) {
    // Karte nicht moeglich (z. B. WebGL aus, Bibliothek nicht geladen): Liste und Wetter sollen trotzdem laufen
    if (window.showAppError) window.showAppError('Karte konnte nicht gestartet werden (WebGL nicht verfügbar?). Pisten und Wetter stehen in der Liste. ' + String(err && err.message ? err.message : err).slice(0, 80));
    var stub = new Proxy({}, { get: function (t, k) { return k === 'getLayer' ? function () { return null; } : function () { return stub; }; } });
    map = stub;
  }

  // Umschalter Karte/Satellit (Satellit: Esri World Imagery)
  var satOn = true;
  var satBtn = document.createElement('button');
  satBtn.type = 'button';
  satBtn.className = 'sat-btn';
  function applySat() {
    if (map.getLayer('sat')) map.setLayoutProperty('sat', 'visibility', satOn ? 'visible' : 'none');
    satBtn.textContent = satOn ? 'Karte' : 'Satellit';
    satBtn.setAttribute('aria-label', satOn ? 'Zur normalen Karte wechseln' : 'Zur Satellitenansicht wechseln');
  }
  satBtn.addEventListener('click', function () { satOn = !satOn; applySat(); });
  var satCtrl = { onAdd: function () { var d = document.createElement('div'); d.className = 'maplibregl-ctrl maplibregl-ctrl-group'; d.appendChild(satBtn); return d; }, onRemove: function () {} };
  map.addControl(satCtrl, 'top-right');
  applySat();

  function colorExpr() {
    if (mode === 'slope') {
      var e = ['interpolate', ['linear'], ['get', 'maxSlope']];
      SLOPE_STOPS.forEach(function (s) { e.push(s[0], s[1]); });
      return e;
    }
    return ['match', ['get', 'difficulty'], 'easy', DIFF.easy.color, 'intermediate', DIFF.intermediate.color,
      'advanced', DIFF.advanced.color, 'freeride', DIFF.freeride.color, DIFF.unknown.color];
  }
  function pisteFilter() {
    var on = ['easy', 'intermediate', 'advanced', 'freeride', 'unknown'].filter(function (k) { return active[k]; });
    return ['in', ['get', 'difficulty'], ['literal', on]];
  }

  map.on('load', function () {
    map.addSource('pistes', { type: 'geojson', data: DATA.pistes });
    map.addSource('lifts', { type: 'geojson', data: DATA.lifts });
    map.addSource('sel', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });

    map.addSource('sat', { type: 'raster', tileSize: 256, maxzoom: 19,
      tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
      attribution: 'Satellit: Esri, Maxar, Earthstar Geographics' });
    map.addLayer({ id: 'sat', type: 'raster', source: 'sat' });
    applySat();

    map.addLayer({ id: 'pistes-casing', type: 'line', source: 'pistes', filter: pisteFilter(),
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#ffffff', 'line-opacity': 0.9, 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 3.5, 15, 9] } });
    map.addLayer({ id: 'pistes', type: 'line', source: 'pistes', filter: pisteFilter(),
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': colorExpr(), 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 2, 15, 5.5] } });
    map.addLayer({ id: 'sel', type: 'line', source: 'sel',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#00e5ff', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 4, 15, 9], 'line-opacity': 0.9 } });

    map.addLayer({ id: 'lifts-casing', type: 'line', source: 'lifts',
      paint: { 'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 3, 15, 5] } });
    map.addLayer({ id: 'lifts', type: 'line', source: 'lifts',
      paint: { 'line-color': '#111827', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1.4, 15, 2.6], 'line-dasharray': [3, 2] } });
    map.addLayer({ id: 'lifts-label', type: 'symbol', source: 'lifts', minzoom: 12.5,
      layout: { 'symbol-placement': 'line', 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': 11, 'text-offset': [0, -0.9] },
      paint: { 'text-color': '#111827', 'text-halo-color': '#ffffff', 'text-halo-width': 1.6 } });
    map.addLayer({ id: 'pistes-label', type: 'symbol', source: 'pistes', minzoom: 13.5, filter: pisteFilter(),
      layout: { 'symbol-placement': 'line', 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': 11, 'text-offset': [0, 1] },
      paint: { 'text-color': '#1f2937', 'text-halo-color': '#ffffff', 'text-halo-width': 1.6 } });

    map.fitBounds(boundsOf(pf.concat(lf)), { padding: { top: 40, bottom: 40, left: window.innerWidth > 720 ? 430 : 30, right: 60 }, maxZoom: 13, duration: 0 });

    // Standort anzeigen; liegt er weit weg vom Skigebiet, bleibt die Karte beim Skigebiet
    var areaBounds = boundsOf(pf.concat(lf));
    var firstFix = true;
    geolocate.on('geolocate', function (pos) {
      if (!firstFix) return;
      firstFix = false;
      var p = [pos.coords.longitude, pos.coords.latitude];
      var sw = areaBounds.getSouthWest(), ne = areaBounds.getNorthEast();
      if (p[0] < sw.lng - 0.1 || p[0] > ne.lng + 0.1 || p[1] < sw.lat - 0.1 || p[1] > ne.lat + 0.1) {
        map.fitBounds(areaBounds, { padding: { top: 40, bottom: 40, left: window.innerWidth > 720 ? 430 : 30, right: 60 }, maxZoom: 13, duration: 600 });
      }
    });
    setTimeout(function () { try { geolocate.trigger(); } catch (e) {} }, 800);

    map.on('click', 'pistes', function (e) { var p = e.features[0].properties; var g = findGroup(p.name, p.difficulty, p.area); if (g) selectPiste(g, false); });
    map.on('click', 'lifts', function (e) { var p = e.features[0].properties; var l = liftList.filter(function (x) { return x.id == p.id; })[0]; if (l) selectLift(l, false); });
    ['pistes', 'lifts'].forEach(function (l) {
      map.on('mouseenter', l, function () { map.getCanvas().style.cursor = 'pointer'; });
      map.on('mouseleave', l, function () { map.getCanvas().style.cursor = ''; });
    });
  });

  // ---------- Hilfen ----------
  function findGroup(name, diff, area) { return pisteGroups.filter(function (g) { return g.name === name && g.difficulty === diff && g.area === area; })[0]; }
  function boundsOf(feats) {
    var b = new maplibregl.LngLatBounds();
    feats.forEach(function (f) { f.geometry.coordinates.forEach(function (c) { b.extend(c); }); });
    return b;
  }
  function setSel(feats) {
    var s = map.getSource('sel');
    if (s) s.setData({ type: 'FeatureCollection', features: feats });
  }
  function slopeColor(v) {
    var c = SLOPE_STOPS[0][1];
    SLOPE_STOPS.forEach(function (s) { if (v >= s[0]) c = s[1]; });
    return c;
  }
  function slopeWord(v) {
    return v < 10 ? 'flach bis sanft' : v < 17 ? 'moderat' : v < 24 ? 'steil' : v < 30 ? 'sehr steil' : 'extrem steil';
  }

  // ---------- Details ----------
  function profileSvg(profile) {
    var W = 320, H = 90, pad = 4;
    var maxD = profile[profile.length - 1][0] || 1;
    var es = profile.map(function (p) { return p[1]; });
    var lo = Math.min.apply(null, es), hi = Math.max.apply(null, es);
    if (hi - lo < 10) hi = lo + 10;
    var pts = profile.map(function (p) {
      return [pad + (p[0] / maxD) * (W - 2 * pad), H - 14 - ((p[1] - lo) / (hi - lo)) * (H - 28)];
    });
    var line = pts.map(function (p, i) { return (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1); }).join(' ');
    var area = line + ' L' + pts[pts.length - 1][0].toFixed(1) + ' ' + (H - 14) + ' L' + pts[0][0].toFixed(1) + ' ' + (H - 14) + ' Z';
    return '<svg class="prof" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Höhenprofil">' +
      '<defs><linearGradient id="pg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5ab0ff" stop-opacity=".45"/><stop offset="1" stop-color="#5ab0ff" stop-opacity="0"/></linearGradient></defs>' +
      '<path d="' + area + '" fill="url(#pg)"/><path d="' + line + '" fill="none" stroke="#5ab0ff" stroke-width="2" stroke-linejoin="round"/>' +
      '<text x="' + pad + '" y="10">' + Math.round(hi) + ' m</text><text x="' + pad + '" y="' + (H - 2) + '">' + Math.round(lo) + ' m</text>' +
      '<text x="' + (W - pad) + '" y="' + (H - 2) + '" text-anchor="end">' + km(maxD) + '</text></svg>';
  }
  function stat(v, l) { return '<div class="stat"><div class="v">' + v + '</div><div class="l">' + l + '</div></div>'; }

  function showDetail(html) { var d = $('detail'); d.innerHTML = html; d.classList.remove('hidden'); }
  function closeDetail() { $('detail').classList.add('hidden'); selected = null; setSel([]); }

  function selectPiste(g, fly) {
    selected = { kind: 'piste', name: g.name };
    setSel(g.feats);
    var d = DIFF[g.difficulty];
    showDetail('<button class="close" aria-label="Schließen">×</button><span class="tag" style="background:' + d.color + '">' + d.label + '</span>' +
      '<h2>' + esc(g.name) + '</h2>' +
      '<div class="stats">' + stat(km(g.length), 'Länge') + stat(Math.round(g.drop) + ' m', 'Höhenmeter') + stat(Math.round(g.top) + ' m', 'Start') +
      stat('<span style="color:' + slopeColor(g.maxSlope) + '">' + fmt(g.maxSlope, 0) + '°</span>', 'Max. Neigung (' + Math.round(Math.tan(g.maxSlope * Math.PI / 180) * 100) + ' %)') +
      stat(fmt(g.avgSlope, 0) + '°', 'Ø Neigung') + stat(Math.round(g.bottom) + ' m', 'Ziel') + '</div>' +
      '<div class="m" style="color:var(--muted);font-size:12px">Steilste Stelle: ' + slopeWord(g.maxSlope) + '</div>' +
      profileSvg(g.profile));
    $('detail').querySelector('.close').onclick = closeDetail;
    if (fly !== false) map.fitBounds(boundsOf(g.feats), { padding: { top: 60, bottom: 60, left: window.innerWidth > 720 ? 430 : 40, right: 40 }, maxZoom: 15, duration: 900 });
    scrollDetail();
  }
  function selectLift(l, fly) {
    selected = { kind: 'lift', name: l.name };
    var f = lf.filter(function (x) { return x.properties.id === l.id; })[0];
    setSel([f]);
    var rows = stat(km(l.length), 'Länge') + stat(Math.round(l.rise) + ' m', 'Höhenunterschied') + stat(Math.round(l.top) + ' m', 'Bergstation');
    var extra = [];
    if (l.capacity) extra.push(l.capacity + ' Personen/h');
    if (l.duration) extra.push(l.duration + ' min Fahrzeit');
    if (l.occupancy) extra.push(l.occupancy + ' Plätze');
    if (l.heating === 'yes') extra.push('Sitzheizung');
    if (l.bubble === 'yes') extra.push('Wetterschutzhaube');
    showDetail('<button class="close" aria-label="Schließen">×</button><span class="tag" style="background:#374151">' + esc(l.kindLabel || 'Lift') + '</span>' +
      '<h2>' + esc(l.name) + '</h2><div class="stats">' + rows + '</div>' +
      '<div style="color:var(--muted);font-size:12px">' + (extra.length ? esc(extra.join(' · ')) : 'Keine weiteren Angaben in OpenStreetMap.') + ' Talstation ' + Math.round(l.bottom) + ' m.</div>');
    $('detail').querySelector('.close').onclick = closeDetail;
    if (fly !== false) map.fitBounds(boundsOf([f]), { padding: { top: 80, bottom: 80, left: window.innerWidth > 720 ? 450 : 50, right: 50 }, maxZoom: 15, duration: 900 });
    scrollDetail();
  }
  function scrollDetail() { var b = document.querySelector('#panel .body'); if (b) b.scrollTo({ top: 0, behavior: 'smooth' }); }

  // ---------- Liste ----------
  function renderList() {
    var q = $('search').value.trim().toLowerCase();
    var html = '';
    if (tab === 'pistes') {
      var items = pisteGroups.filter(function (g) { return active[g.difficulty] && (!q || g.name.toLowerCase().indexOf(q) >= 0); });
      html = byArea(items, function (g) { return g.area; }, function (g) {
        return '<li data-i="' + pisteGroups.indexOf(g) + '"><span class="dot" style="background:' + (mode === 'slope' ? slopeColor(g.maxSlope) : DIFF[g.difficulty].color) + '"></span>' +
          '<div class="n"><div>' + esc(g.name) + '</div><small>' + Math.round(g.top) + ' → ' + Math.round(g.bottom) + ' m · ' + km(g.length) + '</small></div>' +
          '<div class="r">' + fmt(g.maxSlope, 0) + '°<small>max.</small></div></li>';
      });
    } else {
      var ls = liftList.filter(function (l) { return !q || l.name.toLowerCase().indexOf(q) >= 0; });
      html = byArea(ls, function (l) { return l.area; }, function (l) {
        return '<li data-l="' + l.id + '"><span class="dot" style="background:#374151"></span>' +
          '<div class="n"><div>' + esc(l.name) + '</div><small>' + esc(l.kindLabel || 'Lift') + ' · ' + km(l.length) + '</small></div>' +
          '<div class="r">' + Math.round(l.rise) + ' m<small>Aufstieg</small></div></li>';
      });
    }
    $('list').innerHTML = html || '<li class="empty">Nichts gefunden.</li>';
    $('n-pistes').textContent = pisteGroups.length;
    $('n-lifts').textContent = liftList.length;
  }
  $('list').addEventListener('click', function (e) {
    var li = e.target.closest('li'); if (!li) return;
    if (li.dataset.i != null) selectPiste(pisteGroups[+li.dataset.i]);
    else if (li.dataset.l != null) selectLift(liftList.filter(function (x) { return String(x.id) === li.dataset.l; })[0]);
  });
  $('search').addEventListener('input', renderList);
  document.querySelectorAll('.tabs button').forEach(function (b) {
    b.onclick = function () {
      tab = b.dataset.tab;
      document.querySelectorAll('.tabs button').forEach(function (x) { x.classList.toggle('on', x === b); });
      renderList();
    };
  });

  // ---------- Filter & Modus ----------
  function renderFilters() {
    var keys = ['easy', 'intermediate', 'advanced', 'freeride'];
    var html = keys.map(function (k) {
      return '<button class="chip' + (active[k] ? '' : ' off') + '" data-k="' + k + '" style="--c:' + DIFF[k].color + '"><i></i>' + DIFF[k].label.split(' ')[0] + '</button>';
    }).join('') + '<button class="chip' + (active.lifts ? '' : ' off') + '" data-k="lifts" style="--c:#111827"><i></i>Lifte</button>';
    $('filters').innerHTML = html;
  }
  $('filters').addEventListener('click', function (e) {
    var b = e.target.closest('.chip'); if (!b) return;
    var k = b.dataset.k; active[k] = !active[k];
    if (k === 'easy') active.unknown = active.easy; // nicht klassifizierte Stuecke laufen mit "Blau"
    renderFilters(); applyFilters(); renderList();
  });
  function applyFilters() {
    if (!map.getLayer('pistes')) return;
    ['pistes-casing', 'pistes', 'pistes-label'].forEach(function (l) { map.setFilter(l, pisteFilter()); });
    ['lifts-casing', 'lifts', 'lifts-label'].forEach(function (l) { map.setLayoutProperty(l, 'visibility', active.lifts ? 'visible' : 'none'); });
  }
  document.querySelectorAll('.seg button').forEach(function (b) {
    b.onclick = function () {
      mode = b.dataset.mode;
      document.querySelectorAll('.seg button').forEach(function (x) { x.classList.toggle('on', x === b); });
      if (map.getLayer('pistes')) map.setPaintProperty('pistes', 'line-color', colorExpr());
      renderLegend(); renderList();
    };
  });
  function renderLegend() {
    var el = $('legend');
    if (mode === 'slope') {
      var grad = SLOPE_STOPS.map(function (s) { return s[1] + ' ' + (s[0] / 30 * 100) + '%'; }).join(',');
      el.innerHTML = '<span>0°</span><div class="bar" style="background:linear-gradient(90deg,' + grad + ')"></div><span>30°+</span>';
    } else {
      el.innerHTML = 'Farben nach europäischer Pistenkennzeichnung';
    }
  }

  // ---------- Wetter (Open-Meteo) ----------
  var WMO = { 0: 'Klar', 1: 'Überwiegend klar', 2: 'Wolkig', 3: 'Bedeckt', 45: 'Nebel', 48: 'Reifnebel', 51: 'Nieselregen', 53: 'Nieselregen', 55: 'Nieselregen',
    61: 'Regen', 63: 'Regen', 65: 'Starker Regen', 71: 'Schneefall', 73: 'Schneefall', 75: 'Starker Schneefall', 77: 'Schneegriesel', 80: 'Schauer', 81: 'Schauer', 82: 'Starke Schauer',
    85: 'Schneeschauer', 86: 'Schneeschauer', 95: 'Gewitter', 96: 'Gewitter', 99: 'Gewitter' };
  var SPOTS = [
    { name: 'Zugspitze', lat: 47.4211, lon: 10.9854, elev: 2962 },
    { name: 'Kreuzeck / Tal', lat: 47.4614, lon: 11.0635, elev: 1650 }
  ];
  function loadWeather() {
    var box = $('weather');
    var url = 'https://api.open-meteo.com/v1/forecast?latitude=' + SPOTS.map(function (s) { return s.lat; }).join(',') +
      '&longitude=' + SPOTS.map(function (s) { return s.lon; }).join(',') +
      '&elevation=' + SPOTS.map(function (s) { return s.elev; }).join(',') +
      '&current=temperature_2m,wind_speed_10m,weather_code,snow_depth,snowfall&wind_speed_unit=kmh&timezone=Europe%2FBerlin';
    fetch(url).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); }).then(function (res) {
      var arr = Array.isArray(res) ? res : [res];
      box.innerHTML = arr.map(function (r, i) {
        var c = r.current;
        var snow = c.snow_depth != null ? Math.round(c.snow_depth * 100) + ' cm Schnee' : 'Schneehöhe n. v.';
        return '<div class="card"><div class="k">' + SPOTS[i].name + ' · ' + SPOTS[i].elev + ' m</div><div class="t">' + fmt(c.temperature_2m, 0) + '°</div>' +
          '<div class="m">' + (WMO[c.weather_code] || '') + ' · Wind ' + Math.round(c.wind_speed_10m) + ' km/h</div><div class="m">' + snow + '</div></div>';
      }).join('');
    }).catch(function () {
      box.innerHTML = '<div class="card err">Wetterdaten gerade nicht verfügbar.</div>';
    });
  }

  // ---------- Mobil: Panel einklappen ----------
  $('collapse').onclick = function () { $('panel').classList.toggle('min'); };

  renderFilters(); renderLegend(); renderList(); loadWeather();
  map.on('load', applyFilters);

  if ('serviceWorker' in navigator && location.protocol.indexOf('http') === 0) navigator.serviceWorker.register('sw.js').catch(function () {});
})();
