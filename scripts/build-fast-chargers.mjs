// Build a small CC BY 4.0 catalogue from a checked-out public OCM export.
// Usage: node scripts/build-fast-chargers.mjs /path/to/ocm-export
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { resolve, join } from 'node:path';
const source = resolve(process.argv[2] || '');
if (!process.argv[2]) throw new Error('Provide the path to an openchargemap/ocm-export checkout.');
const countries = 'AL AD AT BE BA BG BY CH CY CZ DE DK EE ES FI FR GB GR HR HU IE IS IT LI LT LU LV MC MD ME MK MT NL NO PL PT RO RS SE SI SK SM TR UA VA XK'.split(' ');
const refs = JSON.parse(await readFile(join(source, 'data/referencedata.json'), 'utf8'));
const status = new Map(refs.StatusTypes.map(s => [s.ID, s.IsOperational]));
const publicUsage = new Set(refs.UsageTypes.filter(s => /^public\b/i.test(s.Title)).map(s => s.ID));
const connectionNames = new Map(refs.ConnectionTypes.map(s => [s.ID, s.Title]));
const provider = refs.DataProviders.find(s => s.ID === 1);
if (!provider?.License?.includes('Attribution 4.0')) throw new Error('Unexpected source licence.');
const badName = /\b(?:e[ -]?bike|bicycle|bike|scooter|pedelec|biciclet\w*|trotinet\w*)\b/i;
const stations = [];
for (const country of countries) {
  const directory = join(source, 'data', country);
  let files; try { files = await readdir(directory); } catch { continue; }
  for (const file of files) {
    if (!file.endsWith('.json')) continue;
    const p = JSON.parse(await readFile(join(directory, file), 'utf8'));
    const a = p.AddressInfo;
    if (p.DataProviderID !== 1 || !a || status.get(p.StatusTypeID) !== true || !publicUsage.has(p.UsageTypeID)
      || !Number.isFinite(a.Latitude) || !Number.isFinite(a.Longitude) || badName.test(a.Title || '')) continue;
    const sockets = (p.Connections || []).filter(c => c.CurrentTypeID === 30 && c.PowerKW >= 150 && c.PowerKW <= 2000
      && status.get(c.StatusTypeID) !== false && /CCS|CHAdeMO|Tesla|NACS|GB\/T|ChaoJi/i.test(connectionNames.get(c.ConnectionTypeID) || '')).map(c => {
      const label = connectionNames.get(c.ConnectionTypeID);
      const key = /CCS.*(?:Type 2|2)/i.test(label) ? 'type2_combo' : /CHAdeMO/i.test(label) ? 'chademo' : /Tesla|NACS/i.test(label) ? 'tesla_supercharger' : 'other_dc';
      return { key, label, kw: c.PowerKW, dc: true };
    });
    const unique = [...new Map(sockets.map(s => [s.key + '/' + s.kw, s])).values()];
    if (!unique.length) continue;
    stations.push({ id: 'ocm/' + p.ID, name: a.Title || 'EV fast charger', lat: a.Latitude, lon: a.Longitude,
      address: [...new Set([a.AddressLine1, a.Town, country].filter(Boolean))].join(', '), sockets: unique,
      car: true, hours: '', fee: p.UsageTypeID === 4 ? 'Operator membership may be required' : 'Check operator pricing',
      url: 'https://openchargemap.org/site/poi/details/' + p.ID, verified: p.DateLastVerified?.slice(0, 10) || null });
  }
}
const commit = execFileSync('git', ['-C', source, 'rev-parse', 'HEAD'], {encoding:'utf8'}).trim();
const date = execFileSync('git', ['-C', source, 'log', '-1', '--format=%cI'], {encoding:'utf8'}).trim().slice(0,10);
const output = { source: 'Open Charge Map Contributors', license: 'CC BY 4.0', licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
  sourceUrl: 'https://github.com/openchargemap/ocm-export/tree/' + commit, snapshotDate: date, countries, stations };
await writeFile('dist/assets/fast-chargers.json', JSON.stringify(output));
console.log(JSON.stringify({stations:stations.length, snapshotDate:date, bytes:Buffer.byteLength(JSON.stringify(output))}));
