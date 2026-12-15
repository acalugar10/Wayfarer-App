import http from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { enableBanking } from './enable-banking.mjs';
import { classify, eligibleCharge, isDate } from './matching.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const token = () => randomBytes(32).toString('base64url');
const hash = value => createHash('sha256').update(value).digest('hex');
const validId = value => typeof value === 'string' && /^[a-zA-Z0-9-]{1,80}$/.test(value);
const assetTypes = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml', '.pdf': 'application/pdf', '.json': 'application/json' };
const defaultInterval = 6 * 60 * 60 * 1000;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

async function body(req) {
  if (!req.headers['content-type']?.startsWith('application/json')) fail(415, 'Expected JSON.');
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 200000) fail(413, 'The request is too large.');
  }
  try {
    const value = JSON.parse(raw);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {}
  fail(400, 'Invalid request.');
}

export async function createWayfarerServer({ api, origin, accessCode, directory, mapyBrowserKey, interval = defaultInterval }) {
  const host = new URL(origin).host;
  const statePath = resolve(directory, 'connection.json');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const state = { connection: null, rules: {}, rows: {}, excluded: {}, attempts: {}, successful: {}, lastSync: null, message: '' };
  try { Object.assign(state, JSON.parse(await readFile(statePath, 'utf8'))); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  let pending;
  let key = token();
  let nextUnlock = 0;
  let queue = Promise.resolve();
  let environment;
  const previews = new Map();

  async function providerEnvironment() {
    if (!environment && api?.application) environment = (await api.application()).environment;
    return environment;
  }

  function serial(task) {
    const result = queue.then(task);
    queue = result.catch(() => {});
    return result;
  }

  async function persist() {
    const temporary = statePath + '.tmp';
    await writeFile(temporary, JSON.stringify(state), { mode: 0o600 });
    await rename(temporary, statePath);
  }

  function authenticated(req) {
    return req.headers.cookie?.split(';').some(value => value.trim() === 'wayfarer-bank=' + key);
  }

  const expired = () => state.connection && Date.parse(state.connection.expires) <= Date.now();
  function status() {
    const connection = state.connection;
    return {
      configured: Boolean(api), unlocked: true,
      bank: connection?.bank,
      environment,
      accounts: connection?.accounts.map(({ key, label }) => ({ key, label })) ?? [],
      expires: connection?.expires,
      expired: Boolean(expired()),
      rules: Object.values(state.rules),
      expenses: Object.values(state.rows),
      lastSync: state.lastSync,
      message: state.message,
    };
  }

  async function sync() {
    if (!api || !state.connection || expired()) return;
    const today = new Date().toISOString().slice(0, 10);
    for (const account of state.connection.accounts) {
      const now = Date.now();
      if (now - (state.attempts[account.key] ?? 0) < interval) continue;
      const rules = Object.values(state.rules).filter(rule => rule.accountKey === account.key && rule.from <= today);
      if (!rules.length) continue;
      const from = rules.map(rule => rule.from).sort()[0];
      // A late posting can arrive after the travel dates. Classification still uses the purchase date.
      const last = rules.map(rule => rule.to).sort().at(-1);
      const late = new Date(Date.parse(last) + 7 * 86400000).toISOString().slice(0, 10);
      const lastSuccess = state.successful[account.key] ?? 0;
      if (today > late && lastSuccess >= Date.parse(late + 'T23:59:59Z')
        && rules.every(rule => lastSuccess >= (rule.changedAt ?? 0))) continue;
      state.attempts[account.key] = now;
      await persist();
      const until = today < late ? today : late;
      const seen = new Set();
      const rows = new Map();
      try {
        let next;
        do {
          const page = await api.transactions(account.uid, from, until, next);
          for (const transaction of page.transactions) {
            const row = classify(transaction, account, rules);
            if (!row || state.rows[row.id] || rows.has(row.id) || state.excluded[row.id]) continue;
            rows.set(row.id, row);
          }
          next = page.continuation_key;
          if (next && (seen.has(next) || seen.size >= 99)) throw new Error('Unfinished pagination.');
          seen.add(next);
        } while (next);
        for (const row of rows.values()) state.rows[row.id] = row;
        state.successful[account.key] = now;
        state.lastSync = new Date().toISOString();
        state.message = '';
      } catch (error) {
        state.message = error.providerStatus === 429 ? 'The bank limited requests. Wayfarer will retry on its next scheduled check.'
          : 'Bank sync could not finish. Check the connection or try again after the next scheduled check.';
      }
      await persist();
    }
  }

  async function start(values) {
    if (state.connection && !expired()) fail(409, 'Disconnect the current bank before connecting another.');
    const { country, name, tripId } = values;
    if (!/^[A-Z]{2}$/.test(country) || typeof name !== 'string' || name.length > 150 || !validId(tripId)) {
      fail(400, 'Choose a bank and a trip.');
    }
    await providerEnvironment();
    const bank = (await api.banks(country)).find(item => item.name === name && item.country === country);
    if (!bank || !(bank.maximum_consent_validity > 60)) fail(400, 'This bank is unavailable.');
    const stateParam = token();
    const response = await api.start({
      aspsp: { name, country }, state: stateParam, psu_type: 'personal', redirect_url: origin + '/api/bank/callback',
      access: { transactions: true, balances: false, transactions_extended_history: false,
        valid_until: new Date(Date.now() + (Math.min(bank.maximum_consent_validity, 90 * 86400) - 30) * 1000).toISOString() },
    });
    const destination = new URL(response.url);
    if (destination.origin !== 'https://auth.enablebanking.com' || destination.username || destination.password) fail(502, 'The bank returned an invalid sign-in link.');
    pending = { stateParam, tripId, name, until: Date.now() + 15 * 60 * 1000 };
    return { url: destination.href };
  }

  async function callback(req, res, url) {
    if (!api || !authenticated(req) || !pending || Date.now() >= pending.until
      || url.searchParams.get('state') !== pending.stateParam) fail(400, 'This bank sign-in expired or could not be verified. Return to Wayfarer and restart it.');
    const attempt = pending;
    pending = undefined;
    let result = 'cancelled';
    const code = url.searchParams.get('code');
    if (!url.searchParams.has('error') && code && code.length <= 2048) {
      try {
        const session = await api.exchange(code);
        const accounts = session.accounts.filter(account => account.identification_hash && account.uid).map((account, index) => {
          const suffix = account.account_id?.iban?.slice(-4);
          const label = [account.name || 'Account ' + (index + 1), suffix && '••' + suffix, account.currency].filter(Boolean).join(' · ');
          return { uid: account.uid, key: hash(account.identification_hash), identificationHash: account.identification_hash, label };
        });
        if (!session.session_id || !accounts.length || !Number.isFinite(Date.parse(session.access?.valid_until))) {
          if (session.session_id) await api.revoke(session.session_id);
          throw new Error('No usable accounts.');
        }
        state.connection = { id: session.session_id, accounts, bank: attempt.name, expires: session.access.valid_until };
        previews.clear();
        state.message = '';
        await persist();
        result = 'connected';
      } catch {
        result = 'failed';
      }
    }
    res.writeHead(303, { Location: '/?bank=' + result + '#trip/' + attempt.tripId + '/budget' }).end();
    if (result === 'connected') serial(sync).catch(() => {});
  }

  async function sandboxAccount(key) {
    if (await providerEnvironment() !== 'SANDBOX') fail(403, 'Transaction preview is available only in the sandbox.');
    if (expired()) fail(409, 'Reconnect the sandbox account to continue.');
    const account = state.connection?.accounts.find(item => item.key === key);
    if (!account) fail(400, 'Choose a connected sandbox account.');
    return account;
  }

  async function sandboxPreview(key, refresh) {
    const account = await sandboxAccount(key);
    let preview = previews.get(key);
    const now = Date.now();
    if (!preview || now - preview.at > 5 * 60000 || (refresh && now - preview.at >= 15000)) {
      const entries = new Map();
      const keys = new Set();
      let next;
      do {
        const page = await api.transactions(account.uid, undefined, undefined, next);
        for (const transaction of page.transactions) {
          if (entries.size >= 30) break;
          const charge = eligibleCharge(transaction, account);
          if (!charge || entries.has(charge.id)) continue;
          const { id, date, amount, currency } = charge;
          const label = transaction.creditor?.name || transaction.remittance_information?.[0] || 'Sandbox charge';
          entries.set(id, { charge: { id, date, amount, currency, title: String(label).trim().slice(0, 150) || 'Sandbox charge' }, transaction });
        }
        next = page.continuation_key;
        if (!next || keys.has(next)) break;
        keys.add(next);
      } while (keys.size < 5 && entries.size < 30);
      preview = { entries, at: now };
      previews.set(key, preview);
    }
    return [...preview.entries.values()].map(({ charge }) => ({
      ...charge, imported: Boolean(state.rows[charge.id]), excluded: Boolean(state.excluded[charge.id]),
    })).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 30);
  }

  async function importSandbox({ accountKey, tripId, ids, bookings = [] }) {
    const account = await sandboxAccount(accountKey);
    const preview = previews.get(accountKey);
    if (!validId(tripId) || !Array.isArray(ids) || !ids.length || ids.length > 30
      || ids.some(id => typeof id !== 'string' || !preview?.entries.has(id))) {
      fail(400, 'Refresh the sandbox charges and select expenses for this trip.');
    }
    validateBookings(bookings);
    for (const id of new Set(ids)) {
      if (state.rows[id] || state.excluded[id]) continue;
      const { charge, transaction } = preview.entries.get(id);
      const rule = { tripId, accountKey, from: charge.date, to: charge.date, bookings, merchants: [] };
      const linked = classify(transaction, account, [rule]);
      state.rows[id] = { ...charge, tripId, ...linked, sandbox: true };
    }
    await persist();
  }

  function validateBookings(bookings) {
    if (!Array.isArray(bookings) || bookings.length > 300 || bookings.some(booking => !validId(booking?.id)
      || typeof booking.title !== 'string' || booking.title.length > 180 || typeof booking.reference !== 'string'
      || booking.reference.length > 180 || !['Stay', 'Transport'].includes(booking.category))) fail(400, 'Invalid booking references.');
  }

  async function saveRules(values) {
    const { tripId, accountKey, from, to, merchants, bookings } = values;
    if (!validId(tripId) || !state.connection?.accounts.some(account => account.key === accountKey)
      || !isDate(from) || !isDate(to) || from > to || Date.parse(to) - Date.parse(from) > 366 * 86400000
      || !Array.isArray(merchants) || merchants.length > 50 || merchants.some(name => typeof name !== 'string' || !name.trim() || name.length > 150)) fail(400, 'Choose an account and valid import dates within one year.');
    validateBookings(bookings);
    const rule = { tripId, accountKey, from, to, merchants, bookings };
    const previous = state.rules[tripId];
    if (JSON.stringify(rule) !== JSON.stringify(previous && { ...previous, changedAt: undefined })) {
      state.rules[tripId] = { ...rule, changedAt: Date.now() };
    }
    await persist();
    await sync();
  }

  function send(res, value, statusCode = 200) {
    res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(value));
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    try {
      if (req.headers.host !== host) fail(403, 'Use the local Wayfarer address.');
      const url = new URL(req.url, origin);
      const path = url.pathname;
      const crossSite = ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site']);
      if (path === '/mapy-config.json' && req.method === 'GET') {
        const key = mapyBrowserKey?.trim();
        return send(res, { key: key && key !== 'YOUR_MAPY_BROWSER_KEY' ? key : '' });
      }
      if (path === '/api/bank/callback' && req.method === 'GET') return await serial(() => callback(req, res, url));
      if (path.startsWith('/api/bank/')) {
        const isPost = req.method === 'POST';
        if (crossSite || (isPost && req.headers.origin !== origin)) fail(403, 'Untrusted origin.');
        if (path === '/api/bank/status' && req.method === 'GET') {
          const protectedTripIds = [...new Set([...Object.keys(state.rules), ...Object.values(state.rows).map(row => row.tripId)])];
          if (authenticated(req) && state.connection) await providerEnvironment().catch(() => {});
          return send(res, authenticated(req) ? status() : { unlocked: false, configured: Boolean(api), protectedTripIds });
        }
        if (path === '/api/bank/unlock' && isPost && api) {
          const values = await body(req);
          if (Date.now() < nextUnlock) fail(429, 'Wait a moment and try again.');
          const provided = hash(String(values.code ?? ''));
          if (!timingSafeEqual(Buffer.from(provided), Buffer.from(hash(accessCode)))) {
            nextUnlock = Date.now() + 1000;
            fail(403, 'The local access code did not match.');
          }
          res.setHeader('Set-Cookie', 'wayfarer-bank=' + key + '; Path=/api/bank/; HttpOnly; SameSite=Lax');
          await providerEnvironment().catch(() => {});
          return send(res, status());
        }
        if (!api || !authenticated(req)) fail(403, 'Unlock bank sync first.');
        if (path === '/api/bank/banks' && req.method === 'GET') {
          const country = url.searchParams.get('country');
          if (country ? !/^[A-Z]{2}$/.test(country) : await providerEnvironment() !== 'SANDBOX') fail(400, 'Enter a two-letter bank country code.');
          return send(res, (await api.banks(country)).map(({ name, country }) => ({ name, country })));
        }
        if (!isPost) fail(404, 'Not found.');
        const values = await body(req);
        if (path === '/api/bank/start') return send(res, await serial(() => start(values)));
        if (path === '/api/bank/sandbox-preview') return send(res, await serial(() => sandboxPreview(values.accountKey, values.refresh === true)));
        await serial(async () => {
          switch (path) {
            case '/api/bank/rules':
              await saveRules(values);
              break;
            case '/api/bank/sandbox-import':
              await importSandbox(values);
              break;
            case '/api/bank/sync':
              await sync();
              break;
            case '/api/bank/exclude':
              if (!/^[a-f0-9]{64}$/.test(values.id) || !state.rows[values.id]) fail(404, 'Expense not found.');
              state.excluded[values.id] = true;
              delete state.rows[values.id];
              await persist();
              break;
            case '/api/bank/remove-trip':
              if (!validId(values.tripId)) fail(400, 'Invalid trip.');
              delete state.rules[values.tripId];
              for (const row of Object.values(state.rows)) {
                if (row.tripId === values.tripId) delete state.rows[row.id];
              }
              await persist();
              break;
            case '/api/bank/disconnect':
              if (state.connection && !expired()) {
                try { await api.revoke(state.connection.id); }
                catch (error) {
                  if (error.providerStatus !== 404) fail(502, 'The bank could not revoke access. Try again or revoke Wayfarer in your bank.');
                }
              }
              state.connection = null;
              previews.clear();
              pending = undefined;
              state.message = '';
              await persist();
              break;
            default:
              fail(404, 'Not found.');
          }
        });
        return send(res, status());
      }
      if (!['GET', 'HEAD'].includes(req.method) || (path !== '/assets/fast-chargers.json' && !/^\/(?:[a-z-]+\.(?:html|css|js)|assets\/[a-z\d-]+\.(?:jpg|png|pdf|svg)|vendor\/leaflet\/leaflet\.(?:js|css))?$/.test(path))) {
        fail(404, 'Not found.');
      }
      const filename = path === '/' ? 'index.html' : path.slice(1);
      const file = await readFile(resolve(root, 'dist', filename));
      res.writeHead(200, {
        'Content-Type': assetTypes[extname(filename)],
        'Cache-Control': 'no-cache',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        'Content-Security-Policy': "default-src 'self'; img-src 'self' blob: data: https://api.mapy.com; connect-src 'self' https://api.mapy.com https://overpass.private.coffee; frame-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      }).end(req.method === 'HEAD' ? undefined : file);
    } catch (error) {
      const message = error.status ? error.message : 'Wayfarer could not complete the request.';
      send(res, { error: message }, error.status ?? (error.code === 'ENOENT' ? 404 : 502));
    }
  });
  const timer = setInterval(() => serial(sync).catch(() => {}), Math.min(60000, interval));
  timer.unref();
  server.once('listening', () => serial(sync).catch(() => {}));
  server.once('close', () => { clearInterval(timer); key = token(); });
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const envFile = resolve(root, '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const { ENABLE_BANKING_APP_ID: applicationId, ENABLE_BANKING_PRIVATE_KEY_FILE: keyFile, WAYFARER_ACCESS_CODE: accessCode, MAPY_BROWSER_API_KEY: mapyBrowserKey } = process.env;
  const port = Number(process.env.WAYFARER_PORT ?? 8787);
  const origin = 'http://127.0.0.1:' + port;
  if ((applicationId || keyFile || accessCode) && (!applicationId || !keyFile || (accessCode?.length ?? 0) < 16)) {
    throw new Error('Set the Enable Banking application ID, private key file, and a local access code of at least 16 characters.');
  }
  const api = applicationId ? enableBanking({ applicationId, privateKey: await readFile(keyFile) }) : undefined;
  const server = await createWayfarerServer({ api, origin, accessCode, mapyBrowserKey, directory: resolve(root, '.banking-data') });
  server.listen(port, '127.0.0.1', () => console.log('Wayfarer is available at ' + origin + (api ? '' : ' (bank connection setup required).')));
}
