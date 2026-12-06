import { createPrivateKey, sign } from 'node:crypto';

export function enableBanking({ applicationId, privateKey, fetcher = fetch }) {
  const key = createPrivateKey(privateKey);
  const encoded = value => Buffer.from(JSON.stringify(value)).toString('base64url');

  async function request(path, method = 'GET', body) {
    const iat = Math.floor(Date.now() / 1000);
    const payload = encoded({ iss: 'enablebanking.com', aud: 'api.enablebanking.com', iat, exp: iat + 300 });
    const data = encoded({ typ: 'JWT', alg: 'RS256', kid: applicationId }) + '.' + payload;
    const jwt = data + '.' + sign('RSA-SHA256', Buffer.from(data), key).toString('base64url');
    const response = await fetcher('https://api.enablebanking.com' + path, {
      method, redirect: 'error', signal: AbortSignal.timeout(20000),
      headers: { Accept: 'application/json', Authorization: 'Bearer ' + jwt, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body && JSON.stringify(body),
    });
    if (!response.ok) throw Object.assign(new Error('Enable Banking request failed.'), { providerStatus: response.status });
    return response.status === 204 || method === 'DELETE' ? null : response.json();
  }

  return {
    application: () => request('/application'),
    async banks(country) {
      const response = await request('/aspsps?' + new URLSearchParams({ ...(country ? { country } : {}), psu_type: 'personal', service: 'AIS' }));
      return response.aspsps;
    },
    start: fields => request('/auth', 'POST', fields),
    exchange: code => request('/sessions', 'POST', { code }),
    revoke: id => request('/sessions/' + encodeURIComponent(id), 'DELETE'),
    transactions: (id, from, to, next) => request('/accounts/' + encodeURIComponent(id) + '/transactions?' +
      new URLSearchParams({ ...(from ? { date_from: from } : {}), ...(to ? { date_to: to } : {}),
        transaction_status: 'BOOK', ...(next ? { continuation_key: next } : {}) })),
  };
}
