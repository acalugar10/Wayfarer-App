import assert from 'node:assert/strict';
import test from 'node:test';
import { chargingQuery, stationsAlongRoute, routePosition, simplifyRoute, filterStations, findChargingStations } from '../dist/charging-stations.js';
const route = [[10, 48], [10, 49], [11, 49]];
const station = (id, lon, lat, tags = {}) => ({ type: 'node', id, lon, lat, tags: { amenity: 'charging_station', ...tags } });
test('follows route bends, orders stations from A to B, removes repeats and excludes private and far stations', () => {
  const a = station(1, 10.01, 48.2), b = station(2, 10.8, 49);
  const found = stationsAlongRoute([b, a, a, station(3, 10.5, 48.5), station(4, 10, 48.4, { access: 'private' }), station(5, 10, 48.4, { motorcar: 'no' })], route);
  assert.deepEqual(found.map(s => s.id), ['node/1', 'node/2']);
  assert.deepEqual(stationsAlongRoute([a, b], [...route].reverse()).map(s => s.id), ['node/2', 'node/1']);
  assert(routePosition([10.01, 48.2], route).distance < 1000);
});
test('supports way centers, unknown details, connector-specific power, and power units', () => {
  const found = stationsAlongRoute([station(1, 10, 48.2, { 'socket:type2_combo': '2', 'socket:type2_combo:output': '150000 W', 'socket:type2': '1', 'socket:type2:output': '22 kW' }),
    { type: 'way', id: 2, center: { lon: 10, lat: 48.3 }, tags: { amenity: 'charging_station' } }], route);
  assert.equal(found.length, 2);
  assert.equal(filterStations(found, 'type2_combo', 150).length, 1);
  assert.equal(filterStations(found, 'type2', 50).length, 0);
  assert.equal(filterStations(found, '', 50).length, 1);
  assert.equal(filterStations(found).length, 2);
});
test('query uses the route rather than endpoint circles and preserves important bends', () => {
  assert.equal(simplifyRoute([[10, 48], [10, 48.5], [10, 49]]).length, 2);
  assert.deepEqual(simplifyRoute(route), route);
  assert.match(chargingQuery(route), /around:2200,48.000000,10.000000,49.000000,10.000000,49.000000,11.000000/);
  assert.throws(() => chargingQuery([[NaN, 48], [10, 49]]));
});
test('does not present partial, malformed or rate-limited provider replies as an empty result', async () => {
  const signal = new AbortController().signal;
  await assert.rejects(findChargingStations(route, signal, async () => new Response(JSON.stringify({ elements: [], remark: 'timeout' }))), /did not finish/);
  await assert.rejects(findChargingStations(route, signal, async () => new Response('{}', { status: 429 })), /busy/);
  await assert.rejects(findChargingStations(route, signal, async () => new Response('<html>Service unavailable</html>')), /temporarily unavailable/);
  assert.deepEqual(await findChargingStations(route, signal, async () => new Response('{"elements":[]}')), []);
});

test('uses bounded Mapy charging search without depending on Overpass', async () => {
  const { findChargingWithFallback } = await import('../dist/charging-stations.js');
  const urls = [];
  const fetcher = async url => {
    urls.push(String(url));
    if (String(url).includes('overpass')) return new Response('<html>database unavailable</html>');
    const parsed = new URL(url);
    assert.equal(parsed.searchParams.get('type'), 'poi');
    assert(parsed.searchParams.get('locality'));
    return Response.json({ items: [
      { type: 'poi', label: 'Charging station (AC)', name: '<img src=x>', position: { lon: 10, lat: 48.5 }, location: 'Address' },
      { type: 'poi', label: 'Charging station (DC)', name: 'Too far away', position: { lon: 15, lat: 49 } },
      { type: 'poi', label: 'Covered parking', name: 'Not a charger', position: { lon: 10, lat: 48.5 } },
    ] });
  };
  const result = await findChargingWithFallback(route, 'test-key', new AbortController().signal, fetcher);
  assert.equal(result.source, 'mapy');
  assert.equal(result.partial, false);
  assert.equal(result.stations.length, 1);
  assert.deepEqual(result.stations[0].sockets, []);
  assert.match(result.stations[0].url, /^https:\/\/mapy.com\//);
  assert(urls.every(u => u.includes('api.mapy.com')));
});
test('uses healthy OSM data without fallback and never starts fallback after cancellation', async () => {
  const { findChargingWithFallback } = await import('../dist/charging-stations.js');
  let calls = 0;
  const result = await findChargingWithFallback(route, '', new AbortController().signal, async () => { calls++; return Response.json({elements:[]}); });
  assert.equal(result.source, 'osm'); assert.equal(calls, 1);
  const controller = new AbortController();
  await assert.rejects(findChargingWithFallback(route, 'key', controller.signal, async () => {controller.abort();throw new Error('cancelled');}), {name:'AbortError'});
});
test('samples the whole journey, handles repeated vertices, and limits request count', async () => {
  const { routeSamples } = await import('../dist/charging-stations.js');
  const long = [[1,40],[1,40],[30,40]];
  const { samples } = routeSamples(long);
  assert.equal(samples.length, 61);
  assert.deepEqual(samples[0], long[0]);
  assert.deepEqual(samples.at(-1), long.at(-1));
  assert(samples.every(p => p.every(Number.isFinite)));
});


test('uses OSM when Mapy fails and reports a clear error if both services fail', async () => {
  const { findChargingWithFallback } = await import('../dist/charging-stations.js');
  const signal = new AbortController().signal;
  const fetcher = async url => String(url).includes('api.mapy.com')
    ? new Response('{}', {status:503}) : Response.json({elements:[]});
  const result = await findChargingWithFallback([[10,48],[10.01,48]], 'key', signal, fetcher);
  assert.equal(result.source, 'osm');
  await assert.rejects(findChargingWithFallback([[10,48],[10.01,48]], 'key', signal, async () => new Response('<html>Database unavailable</html>')), /Mapy and OpenStreetMap/);
});

test('fast car filter rejects bicycles, AC, unknown power and slow DC; ranks selected connectors by power', async () => {
  const {filterFastStations} = await import('../dist/charging-stations.js');
  const s = (id, name, kw, dc = true, car = true) => ({id, name, car, along:100, sockets:[{key:'type2_combo',label:'CCS',kw,dc}]});
  const stations = [s('low','Slow DC',50),s('fast','Car charger',250),s('bike','eBike',350),s('ac','AC charger',350,false),s('unknown','Unknown',null),s('notcar','Scooter dock',350,true,false),
    {...s('mixed','Mixed charger',350), sockets:[{key:'type2_combo',label:'CCS',kw:350,dc:true},{key:'chademo',label:'CHAdeMO',kw:150,dc:true}]}];
  assert.deepEqual(filterFastStations(stations).map(s=>s.id),['mixed','fast']);
  assert.deepEqual(filterFastStations(stations,'',350).map(s=>s.id),['mixed']);
  assert.equal(filterFastStations(stations,'chademo')[0].maxKw,150);
  assert.equal(filterFastStations(stations,'chademo',250).length,0);
  assert.deepEqual(filterFastStations(stations,'',0).map(s=>s.id),['mixed','fast']);
});
test('rated catalogue provides only known car DC connectors and follows route geometry', async () => {
  const {findRatedChargers} = await import('../dist/charging-stations.js');
  const {readFile} = await import('node:fs/promises');
  const raw=await readFile(new URL('../dist/assets/fast-chargers.json',import.meta.url),'utf8');
  const data=JSON.parse(raw);
  assert.equal(data.license,'CC BY 4.0');
  assert(data.stations.length>0);
  assert(data.stations.every(s=>s.car===true && s.sockets.every(p=>p.dc===true && Number.isFinite(p.kw) && p.kw>=150)));
  const first=data.stations[0];
  const found=await findRatedChargers([[first.lon,first.lat],[first.lon+.01,first.lat]],new AbortController().signal,async()=>new Response(raw));
  assert(found.stations.some(s=>s.id===first.id));
  assert(found.stations.every(s=>s.distance<=2000));
  assert(found.stations.every((s,i,a)=>i===0||a[i-1].maxKw>=s.maxKw));
});
