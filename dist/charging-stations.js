// OpenStreetMap charging locations, queried along the driving geometry.
const metres = 6371000 * Math.PI / 180;
export const connectors = { type2_combo: 'CCS', type2: 'Type 2', chademo: 'CHAdeMO', tesla_supercharger: 'Tesla Supercharger', tesla_destination: 'Tesla Destination' };
const valid = p => Array.isArray(p) && p.length >= 2 && p.every(Number.isFinite) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 85;
function segment(point, a, b) {
  const scale = Math.cos((a[1] + b[1]) * Math.PI / 360);
  const x = (point[0] - a[0]) * scale * metres, y = (point[1] - a[1]) * metres;
  const dx = (b[0] - a[0]) * scale * metres, dy = (b[1] - a[1]) * metres;
  const length = Math.hypot(dx, dy);
  const t = length ? Math.max(0, Math.min(1, (x * dx + y * dy) / (length * length))) : 0;
  return { distance: Math.hypot(x - t * dx, y - t * dy), fraction: t, length };
}
export function routePosition(point, route) {
  let nearest = { distance: Infinity, along: 0 }, covered = 0;
  for (let i = 1; i < route.length; i++) {
    const s = segment(point, route[i - 1], route[i]);
    if (s.distance < nearest.distance) nearest = { distance: s.distance, along: covered + s.fraction * s.length };
    covered += s.length;
  }
  return nearest;
}
// Preserve bends within 100 m; query an extra 200 m before filtering on the original route.
export function simplifyRoute(route) {
  if (!Array.isArray(route) || route.length < 2 || !route.every(valid)) throw new Error('The driving route has invalid coordinates.');
  const keep = new Set([0, route.length - 1]), stack = [[0, route.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let furthest = 100, index;
    for (let i = a + 1; i < b; i++) {
      const d = segment(route[i], route[a], route[b]).distance;
      if (d > furthest) { furthest = d; index = i; }
    }
    if (index !== undefined) { keep.add(index); stack.push([a, index], [index, b]); }
  }
  return [...keep].sort((a, b) => a - b).map(i => route[i]);
}
export function chargingQuery(route) {
  const line = simplifyRoute(route);
  if (line.length > 5000) throw new Error('This route is too large to search at once. Try a shorter leg.');
  const clauses = [];
  for (let i = 0; i < line.length - 1; i += 99) {
    const coords = line.slice(i, i + 100).flatMap(([lon, lat]) => [lat.toFixed(6), lon.toFixed(6)]).join(',');
    clauses.push(`nwr["amenity"="charging_station"](around:2200,${coords});`);
  }
  return `[out:json][timeout:35];(${clauses.join('')});out center tags;`;
}
function power(value) {
  const match = /^(\d+(?:\.\d+)?)\s*(kW|W|MW)$/i.exec(String(value || '').trim());
  return match ? Number(match[1]) * ({ kw: 1, w: 0.001, mw: 1000 }[match[2].toLowerCase()]) : null;
}
export function stationsAlongRoute(elements, route) {
  const seen = new Set(), stations = [];
  for (const element of elements) {
    const t = element.tags || {}, id = `${element.type}/${element.id}`;
    const point = [element.lon ?? element.center?.lon, element.lat ?? element.center?.lat];
    if (seen.has(id) || !['node', 'way', 'relation'].includes(element.type) || !Number.isSafeInteger(element.id) || !valid(point)
      || t.amenity !== 'charging_station' || ['private', 'no'].includes(t.access) || t.motorcar === 'no' || t['disused:amenity'] || t['abandoned:amenity']) continue;
    seen.add(id);
    const location = routePosition(point, route);
    if (location.distance > 2000) continue;
    const sockets = Object.entries(connectors).filter(([key]) => {
      const count = t[`socket:${key}`];
      return count === 'yes' || Number(count) > 0;
    }).map(([key, label]) => ({ key, label, kw: power(t[`socket:${key}:output`]) }));
    stations.push({ id, lon: point[0], lat: point[1], name: t.name || t.operator || t.network || 'EV charging station',
      operator: t.operator || t.network || '', address: [t['addr:street'], t['addr:housenumber'], t['addr:city']].filter(Boolean).join(' '),
      hours: t.opening_hours || '', fee: t.fee === 'yes' ? 'Payment required' : t.fee === 'no' ? 'Mapped as free' : 'Price unknown', sockets, ...location });
  }
  return stations.sort((a, b) => a.along - b.along || a.distance - b.distance);
}
export function filterStations(stations, connector = '', minimum = 0) {
  return stations.filter(s => {
    const sockets = s.sockets.filter(socket => !connector || socket.key === connector);
    return (!connector || sockets.length > 0) && (!minimum || sockets.some(socket => socket.kw >= minimum));
  });
}
export async function findChargingStations(route, signal, fetcher = fetch) {
  const response = await fetcher('https://overpass.private.coffee/api/interpreter', { method: 'POST',
    body: new URLSearchParams({ data: chargingQuery(route) }), signal: AbortSignal.any([signal, AbortSignal.timeout(45000)]) });
  if (!response.ok) throw new Error(response.status === 429 ? 'The charging data service is busy. Please retry in a minute.' : 'Charging stations could not load. Please retry.');
  let data;
  try { data = await response.json(); }
  catch { throw new Error("The charging data service is temporarily unavailable. Please retry later."); }
  if (data.remark || !Array.isArray(data.elements)) throw new Error('The charging search did not finish. Please retry or plan a shorter leg.');
  return stationsAlongRoute(data.elements, route);
}

// Search bounded areas across the complete journey when the OSM database is unavailable.
export function routeSamples(route) {
  simplifyRoute(route); // Validate before interpolation or use in API parameters.
  const lengths = route.slice(1).map((b, i) => segment(b, route[i], b).length);
  const total = lengths.reduce((a, b) => a + b, 0);
  const intervals = Math.max(1, Math.min(60, Math.ceil(total / 5000)));
  const samples = [];
  let index = 0, covered = 0;
  for (let i = 0; i <= intervals; i++) {
    const target = total * i / intervals;
    while (index < lengths.length - 1 && covered + lengths[index] < target) covered += lengths[index++];
    const t = lengths[index] ? (target - covered) / lengths[index] : 0;
    const a = route[index], b = route[index + 1];
    samples.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  return { samples, radius: Math.max(5000, total / intervals / 2 + 2200) };
}
export function mapyStationsAlongRoute(items, route) {
  const stations = [], seen = new Set();
  for (const item of items) {
    const point = [item.position?.lon, item.position?.lat];
    // Text search also returns businesses and car parks. Accept charging categories only.
    if (item.type !== 'poi' || !valid(point) || !/charging station|charging point/i.test(item.label || '')) continue;
    const id = 'mapy/' + point.map(n => n.toFixed(5)).join('/');
    if (seen.has(id)) continue;
    seen.add(id);
    const location = routePosition(point, route);
    if (location.distance > 2000) continue;
    const url = new URL('https://mapy.com/');
    url.search = new URLSearchParams({ x: point[0], y: point[1], z: 18, source: 'coor', id: point.join(',') });
    stations.push({ id, lon: point[0], lat: point[1], name: item.name || item.label, address: item.location || '',
      sockets: [], hours: '', fee: 'Price and access unknown', url: url.href, ...location });
  }
  return stations.sort((a, b) => a.along - b.along || a.distance - b.distance);
}
export async function findMapyCharging(route, key, signal, fetcher = fetch) {
  const { samples, radius } = routeSamples(route);
  const items = [];
  let next = 0, failed = 0;
  await Promise.all([0, 1].map(async () => {
    while (next < samples.length) {
      signal.throwIfAborted();
      const [lon, lat] = samples[next++];
      const dy = radius / metres, dx = dy / Math.cos(lat * Math.PI / 180);
      const url = new URL('https://api.mapy.com/v1/geocode');
      url.search = new URLSearchParams({ query: 'charging station', type: 'poi', lang: 'en', limit: 15,
        preferNear: `${lon},${lat}`, locality: `${Math.max(-180, lon-dx)},${Math.max(-85, lat-dy)},${Math.min(180, lon+dx)},${Math.min(85, lat+dy)}`, apikey: key });
      try {
        const response = await fetcher(url.href, { signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]) });
        if ([401, 403, 429].includes(response.status)) {
          const error = new Error(response.status === 429 ? 'Mapy charging search reached its request limit. Please retry later.' : 'Mapy charging search needs Geocoding enabled for this map key.');
          error.configuration = true; throw error;
        }
        if (!response.ok) throw new Error('Mapy search unavailable');
        const data = await response.json();
        if (!Array.isArray(data.items)) throw new Error('Incomplete Mapy response');
        items.push(...data.items);
      } catch (error) {
        signal.throwIfAborted();
        if (error.configuration) throw error;
        failed++;
      }
    }
  }));
  if (failed === samples.length) throw new Error('Both charging data services are unavailable. Please retry later.');
  return { stations: mapyStationsAlongRoute(items, route), source: 'mapy', partial: failed > 0 };
}
export async function findChargingWithFallback(route, key, signal, fetcher = fetch) {
  let mapyError;
  if (key) {
    try { return await findMapyCharging(route, key, signal, fetcher); }
    catch (error) { signal.throwIfAborted(); mapyError = error; }
  }
  try {
    const stations = await findChargingStations(route, AbortSignal.any([signal, AbortSignal.timeout(8000)]), fetcher);
    return { stations, source: 'osm', partial: false };
  } catch (error) {
    signal.throwIfAborted();
    if (mapyError?.configuration) throw mapyError;
    throw new Error('Charging search failed in Mapy and OpenStreetMap. Please check your connection and retry.');
  }
}

export function filterFastStations(stations, connector = '', minimum = 150) {
  const threshold = Math.max(150, Number(minimum) || 150);
  return stations.filter(s => s.car === true && !/\b(?:e[ -]?bike|bicycle|bike|scooter|pedelec|biciclet\w*|trotinet\w*)\b/i.test(s.name || ''))
    .map(s => {
      const sockets = s.sockets.filter(p => p.dc === true && Number.isFinite(p.kw) && p.kw >= threshold && (!connector || p.key === connector));
      return { ...s, sockets, maxKw: Math.max(0, ...sockets.map(p => p.kw)) };
    }).filter(s => s.sockets.length)
    .sort((a, b) => b.maxKw - a.maxKw || a.along - b.along);
}
export async function findRatedChargers(route, signal, fetcher = fetch) {
  simplifyRoute(route);
  const response = await fetcher('./assets/fast-chargers.json?v=fast1', { signal });
  if (!response.ok) throw new Error('The fast charger catalogue could not load. Please retry.');
  const data = await response.json();
  if (!Array.isArray(data.stations) || !data.snapshotDate) throw new Error('The fast charger catalogue is incomplete.');
  const minLon = Math.min(...route.map(p => p[0])) - 0.3, maxLon = Math.max(...route.map(p => p[0])) + 0.3;
  const minLat = Math.min(...route.map(p => p[1])) - 0.03, maxLat = Math.max(...route.map(p => p[1])) + 0.03;
  const nearby = data.stations.filter(s => s.lon >= minLon && s.lon <= maxLon && s.lat >= minLat && s.lat <= maxLat)
    .map(s => ({ ...s, ...routePosition([s.lon, s.lat], route) })).filter(s => s.distance <= 2000);
  return { stations: filterFastStations(nearby), snapshotDate: data.snapshotDate };
}

export function mountCharging(root, L, map, lifetime) {
  root.innerHTML = `<div class="charging-heading"><div><h3>Fast EV car chargers</h3><p class="route-note">DC car chargers rated 150 kW or more, within 2 km of your route. Highest power first.</p></div><button type="button" class="button secondary find-charging" disabled>Find fast chargers</button></div>
    <div class="charging-filters"><label>Connector<select class="charging-connector"><option value="">All car DC connectors</option>${Object.entries({ type2_combo: "CCS", chademo: "CHAdeMO", tesla_supercharger: "Tesla / NACS", other_dc: "Other car DC" }).map(([key, label]) => `<option value="${key}">${label}</option>`).join('')}</select></label>
    <label>Minimum power<select class="charging-power"><option value="150">150 kW+</option><option value="250">250 kW+</option><option value="350">350 kW+</option></select></label></div>
    <p class="route-note charging-status" role="status">Choose a start and destination to find charging stations.</p><div class="charging-list"></div>
    <p class="route-note">Distances from the route are straight-line estimates, not driving detours. Check access, connector compatibility, price and availability with the operator before stopping. Bicycle chargers, AC chargers and chargers without a known DC car connector and power rating are excluded. Rated power is not a guarantee of your car’s charging speed.</p>
    <p class="route-note charging-source">Rated DC car chargers from Open Charge Map Contributors · CC BY 4.0. Snapshot date is shown with results; live availability is not provided.</p>`;
  const el = s => root.querySelector(s), button = el('.find-charging'), status = el('.charging-status'), list = el('.charging-list');
  const layer = L.layerGroup().addTo(map);
  let route, controller, stations = [], searched = false, snapshotDate = "";
  const text = (tag, content, parent) => { const node = document.createElement(tag); node.textContent = content; parent.append(node); return node; };
  const km = n => (n / 1000).toLocaleString('en', { maximumFractionDigits: 1 });
  function render() {
    layer.clearLayers(); list.replaceChildren();
    const filtered = filterFastStations(stations, el('.charging-connector').value, Number(el('.charging-power').value));
    status.textContent = filtered.length ? `${filtered.length} fast EV car chargers · highest rated power first` : 'No rated DC car chargers meet these filters within 2 km of this route. Try a lower power filter. Unrated chargers are excluded.';
    el('.charging-source').innerHTML = 'Data © <a href="https://openchargemap.org/" target="_blank" rel="noopener">Open Charge Map Contributors</a> · <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>. Filtered European snapshot. Live availability is not provided. ';
    el('.charging-source').append(document.createTextNode('Export date: ' + snapshotDate + '. Coverage may be incomplete.'));
    for (const s of filtered) {
      const card = document.createElement('article'); card.className = 'charging-card';
      text('h4', s.name, card);
      text('strong', `${s.maxKw} kW DC`, card);
      if (s.address) text('p', s.address, card);
      text('p', `About ${km(s.along)} km from start · ${km(s.distance)} km from route`, card);
      text('p', s.sockets.length ? s.sockets.map(p => p.label + (p.kw ? ` · ${p.kw} kW` : ' · power unknown')).join(' / ') : 'Connector and power unknown', card);
      if (s.verified) text('p', 'Last verified in source: ' + s.verified, card);
      text('p', [s.fee, s.hours && `Hours: ${s.hours}`].filter(Boolean).join(' · '), card);
      const actions = document.createElement('div'); actions.className = 'charging-actions';
      const show = text('button', 'Show on map', actions); show.type = 'button'; show.className = 'text-button';
      const link = text('a', 'Station details', actions); link.href = s.url || `https://www.openstreetmap.org/${s.id}`; link.target = '_blank'; link.rel = 'noopener';
      card.append(actions); list.append(card);
      const popup = document.createElement('div'); text('strong', s.name, popup); text('p', `${s.maxKw} kW DC · ${km(s.along)} km from start · live status unknown`, popup);
      const marker = L.marker([s.lat, s.lon], { title: s.name, icon: L.divIcon({ className: 'charging-marker', html: '⚡', iconSize: [30, 30], iconAnchor: [15, 15] }) }).bindPopup(popup).addTo(layer);
      show.onclick = () => { map.setView([s.lat, s.lon], 15); marker.openPopup(); };
    }
  }
  async function search() {
    if (!route) return;
    controller?.abort(); const current = new AbortController(); controller = current; searched = true;
    layer.clearLayers(); list.replaceChildren(); stations = []; button.disabled = true;
    status.textContent = 'Finding rated fast EV car chargers along your route…';
    try {
      const found = await findRatedChargers(route, AbortSignal.any([current.signal, lifetime.signal]));
      if (!current.signal.aborted && !lifetime.signal.aborted) { stations = found.stations; snapshotDate = found.snapshotDate; render(); }
    } catch (error) {
      if (!current.signal.aborted && !lifetime.signal.aborted) status.textContent = error.name === 'TimeoutError' ? 'The charging service timed out. Please retry.' : error.message;
    } finally { if (!current.signal.aborted && !lifetime.signal.aborted) button.disabled = !route; }
  }
  button.onclick = search;
  for (const selector of ['.charging-connector', '.charging-power']) el(selector).onchange = () => { if (stations.length) render(); };
  lifetime.signal.addEventListener('abort', () => { controller?.abort(); layer.remove(); }, { once: true });
  return geometry => {
    controller?.abort(); route = geometry; stations = []; layer.clearLayers(); list.replaceChildren(); button.disabled = !route;
    status.textContent = route ? 'Ready to find charging stations along this route.' : 'Choose a start and destination to find charging stations.';
    if (route && searched) search();
  };
}
