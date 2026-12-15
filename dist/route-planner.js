import { mountCharging } from './charging-stations.js?v=fast1';
const roles = ['A', 'B'];
const api = 'https://api.mapy.com/v1/';

function validCoords(lon, lat) {
  return Number.isFinite(lon) && Math.abs(lon) <= 180 && Number.isFinite(lat) && Math.abs(lat) <= 90;
}

function savedPoint(point) {
  return point && validCoords(point.lon, point.lat) && typeof point.label === 'string' ? point : null;
}

function message(container, text, retry) {
  container.textContent = text;
  if (!retry) return;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'text-button route-retry';
  button.textContent = 'Retry';
  button.onclick = retry;
  container.append(' ', button);
}

async function request(path, params, key, signal) {
  const url = new URL(path, api);
  url.search = new URLSearchParams({ ...params, lang: 'en', apikey: key });
  const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]) });
  if ([401, 403].includes(response.status)) throw new Error('Mapy.com rejected the key. Check its allowed sites and services.');
  if (path === 'routing/route' && [404, 422].includes(response.status)) throw new Error('No driving route found. Try points closer to a road.');
  if (!response.ok) throw new Error('Mapy.com is unavailable. Try again.');
  return response.json();
}

function problem(error, fallback) {
  return error.name === 'Error' ? error.message : fallback;
}

function field(role) {
  const label = role === 'A' ? 'From (A)' : 'To (B)';
  return `<div class="route-field" data-role="${role}">
    <label class="field" for="route-${role}">${label}</label>
    <div class="route-field-controls">
      <input id="route-${role}" type="search" placeholder="Place or address" maxlength="150" autocomplete="off" disabled>
      <button class="button secondary pick-point" type="button" aria-pressed="false" aria-label="Set ${role} on map" disabled>Set on map</button>
    </div>
    <div class="place-results" aria-label="${label} search results"></div>
    <div class="route-note search-message" role="status"></div>
  </div>`;
}

export function mountPlanner(root, trip, save) {
  root.insertAdjacentHTML('beforeend', `<div class="route-fields">${roles.map(field).join('')}</div>
    <div class="route-tools"><button class="button soft swap-route" type="button" disabled>Swap A and B</button>
    <span class="route-note pick-hint" role="status"></span></div>
    <div class="route-map" aria-label="Driving route map" hidden></div>
    <p class="route-note tile-message" role="status"></p>
    <p class="route-summary" role="status">Opening the map…</p>
    <p class="route-note save-message" role="status"></p>
    <section class="charging-section" aria-label="EV charging stations"></section>`);
  const el = selector => root.querySelector(selector);
  const surface = el('.route-map');
  const summary = el('.route-summary');
  const tileMessage = el('.tile-message');
  const swap = el('.swap-route');
  const lifetime = new AbortController();
  const inputs = {};
  const points = { A: savedPoint(trip.route?.A), B: savedPoint(trip.route?.B) };
  const searches = {};
  const markers = {};
  let key, L, map, tiles, line, routeRequest, resizeObserver;
  let picking = points.A ? (points.B ? null : 'B') : 'A';
  let saveRevision = 0;
  let updateCharging;

  function pick(role) {
    picking = role;
    for (const id of roles) inputs[id].pick.setAttribute('aria-pressed', String(role === id));
    surface.classList.toggle('picking', Boolean(role));
    el('.pick-hint').textContent = role ? `Tap the map to set ${role}.` : 'Choose “Set on map” to move a point.';
  }

  function cancelSearch(role) {
    clearTimeout(searches[role]?.timer);
    searches[role]?.controller.abort();
    delete searches[role];
    inputs[role].results.replaceChildren();
    inputs[role].status.textContent = '';
  }

  async function persist() {
    const revision = ++saveRevision;
    const note = el('.save-message');
    note.textContent = '';
    try {
      await save({ ...points });
    } catch {
      if (!lifetime.signal.aborted && revision === saveRevision) message(note, 'Couldn’t save these points on this device.', persist);
    }
  }

  function updateMarkers() {
    if (!map) return;
    for (const role of roles) {
      markers[role]?.remove();
      delete markers[role];
      const p = points[role];
      if (!p) continue;
      const title = role + ' · ' + p.label;
      markers[role] = L.marker([p.lat, p.lon], {
        title, alt: title, interactive: false, keyboard: false,
        icon: L.divIcon({ className: 'route-marker marker-' + role, html: role, iconSize: [30, 30], iconAnchor: [15, 15] }),
      }).addTo(map);
    }
    swap.disabled = !points.A && !points.B;
  }

  async function route() {
    routeRequest?.abort();
    updateCharging?.(null);
    line?.remove();
    line = undefined;
    summary.textContent = '';
    if (!points.A || !points.B) return;
    const controller = new AbortController();
    routeRequest = controller;
    const coord = p => [p.lon, p.lat].join(',');
    summary.textContent = 'Finding a driving route…';
    try {
      const result = await request('routing/route', {
        start: coord(points.A), end: coord(points.B), routeType: 'car_fast', format: 'geojson',
      }, key, controller.signal);
      if (controller.signal.aborted) return;
      const geometry = result.geometry?.geometry;
      if (result.detail || geometry?.type !== 'LineString' || !Array.isArray(geometry.coordinates)
        || geometry.coordinates.length < 2 || !geometry.coordinates.every(pair => Array.isArray(pair) && validCoords(pair[0], pair[1]))) {
        throw new Error('No driving route found. Try points closer to a road.');
      }
      if (![result.length, result.duration].every(n => Number.isFinite(n) && n >= 0)) throw new Error('Mapy.com returned incomplete route details.');
      line = L.geoJSON(geometry, { style: { color: '#255be6', weight: 5, opacity: 0.9 }, interactive: false }).addTo(map);
      const bounds = line.getBounds();
      for (const p of Object.values(points)) bounds.extend([p.lat, p.lon]);
      map.fitBounds(bounds, { padding: [30, 36], maxZoom: 16, animate: false });
      const minutes = Math.max(1, Math.round(result.duration / 60));
      const time = minutes < 60 ? minutes + ' min' : Math.floor(minutes / 60) + ' h ' + minutes % 60 + ' min';
      const distance = result.length < 1000 ? result.length + ' m' : (result.length / 1000).toLocaleString('en', { maximumFractionDigits: 1 }) + ' km';
      summary.textContent = `${time} driving · ${distance}`;
      updateCharging?.(geometry.coordinates);
    } catch (error) {
      if (!controller.signal.aborted) message(summary, problem(error, 'Couldn’t load the route. Check your connection.'), route);
    }
  }

  function select(role, point) {
    cancelSearch(role);
    points[role] = point;
    inputs[role].input.value = point.label;
    const other = role === 'A' ? 'B' : 'A';
    pick(points[other] ? null : other);
    updateMarkers();
    if (!points[other]) map.setView([point.lat, point.lon], Math.max(11, map.getZoom()), { animate: false });
    route();
    persist();
  }

  function search(role) {
    cancelSearch(role);
    const { input, results, status } = inputs[role];
    const query = input.value.trim();
    if (query.length < 2) return;
    const controller = new AbortController();
    searches[role] = { controller, timer: setTimeout(async () => {
      status.textContent = 'Searching…';
      try {
        const center = map.getCenter();
        const data = await request('suggest', { query, limit: 5, preferNear: [center.lng, center.lat].join(',') }, key, controller.signal);
        if (controller.signal.aborted) return;
        for (const item of data.items) {
          if (!item.name || !validCoords(item.position?.lon, item.position?.lat)) continue;
          const locality = item.location || (item.regionalStructure || []).filter(r => ['regional.municipality', 'regional.country'].includes(r.type)).map(r => r.name).join(', ');
          const button = document.createElement('button');
          button.type = 'button';
          button.textContent = item.name;
          const detail = document.createElement('small');
          detail.textContent = locality;
          button.append(detail);
          button.onclick = () => {
            select(role, { ...item.position, label: [item.name, locality].filter(Boolean).join(', ') });
            input.focus();
          };
          results.append(button);
        }
        status.textContent = results.childElementCount ? '' : 'No places found. Try a town or a fuller address.';
      } catch (error) {
        if (!controller.signal.aborted) message(status, problem(error, 'Couldn’t search places. Check your connection.'), () => search(role));
      }
    }, 350) };
  }

  for (const role of roles) {
    const row = el(`[data-role="${role}"]`);
    const input = row.querySelector('input');
    const pickButton = row.querySelector('button');
    inputs[role] = { input, pick: pickButton, results: row.querySelector('.place-results'), status: row.querySelector('.search-message') };
    input.value = points[role]?.label || '';
    input.oninput = () => {
      if (points[role]) {
        points[role] = null;
        updateMarkers();
        route();
        persist();
      }
      pick(role);
      search(role);
    };
    row.onkeydown = event => {
      if (event.key === 'Escape') { cancelSearch(role); input.focus(); }
    };
    pickButton.onclick = () => {
      cancelSearch(role);
      pick(role);
      surface.scrollIntoView({ block: 'nearest' });
    };
  }
  swap.onclick = () => {
    roles.forEach(cancelSearch);
    [points.A, points.B] = [points.B, points.A];
    for (const role of roles) inputs[role].input.value = points[role]?.label || '';
    pick(points.A ? (points.B ? null : 'B') : 'A');
    updateMarkers();
    route();
    persist();
  };

  async function open() {
    message(summary, 'Opening the map…');
    try {
      const response = await fetch('./mapy-config.json', { cache: 'no-store', signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(10000)]) });
      if (!response.ok) throw new Error('Couldn’t load the map settings.');
      key = (await response.json()).key;
      if (!key) throw new Error('Route planning needs a Mapy.com key. Set MAPY_BROWSER_API_KEY to enable it.');
      L = await import('./vendor/leaflet/leaflet.js');
      if (lifetime.signal.aborted) return;
      surface.hidden = false;
      const p = points.A || points.B;
      const center = p ? [p.lat, p.lon] : trip.id === 'example-amalfi' ? [40.635, 14.602] : [25, 10];
      map = L.map(surface, { scrollWheelZoom: false, attributionControl: false }).setView(center, p || trip.id === 'example-amalfi' ? 11 : 2);
      L.control.attribution({ prefix: false }).addTo(map);
      const logo = L.control({ position: 'bottomleft' });
      logo.onAdd = () => {
        const link = document.createElement('a');
        link.href = 'https://mapy.com/';
        link.target = '_blank';
        link.rel = 'noopener';
        link.innerHTML = '<img src="./assets/mapy-logo.svg" alt="Mapy.com" height="32">';
        L.DomEvent.disableClickPropagation(link);
        return link;
      };
      logo.addTo(map);
      updateCharging = mountCharging(el(".charging-section"), L, map, lifetime);
      tiles = L.tileLayer(api + 'maptiles/basic/256/{z}/{x}/{y}?lang=en&apikey=' + encodeURIComponent(key), {
        maxZoom: 20, attribution: '<a href="https://api.mapy.com/copyright" target="_blank" rel="noopener">© Seznam.cz a.s. and others</a>',
      });
      tiles.on('tileerror', () => message(tileMessage, 'Map tiles couldn’t load. Check the connection and key restrictions.', () => {
        tileMessage.textContent = '';
        tiles.redraw();
      })).addTo(map);
      map.on('click', event => {
        if (!picking) return;
        const { lat, lng } = event.latlng.wrap();
        select(picking, { lat, lon: lng, label: lat.toFixed(5) + ', ' + lng.toFixed(5) });
      });
      resizeObserver = new ResizeObserver(() => map.invalidateSize());
      resizeObserver.observe(surface);
      for (const { input, pick } of Object.values(inputs)) input.disabled = pick.disabled = false;
      pick(picking);
      updateMarkers();
      route();
    } catch (error) {
      if (!lifetime.signal.aborted) message(summary, problem(error, 'Couldn’t open the map. Check your connection.'), open);
    }
  }
  open();
  return () => {
    lifetime.abort();
    roles.forEach(cancelSearch);
    routeRequest?.abort();
    resizeObserver?.disconnect();
    map?.remove();
  };
}
