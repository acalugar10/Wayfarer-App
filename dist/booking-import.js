const months = [
  'january jan ianuarie ian', 'february feb februarie', 'march mar martie', 'april apr aprilie',
  'may mai', 'june jun iunie iun', 'july jul iulie iul', 'august aug', 'september sep sept septembrie',
  'october oct octombrie', 'november nov noiembrie', 'december dec decembrie',
].flatMap((names, index) => names.split(' ').map(name => [name, index + 1]));
const monthNumbers = new Map(months);
const monthPattern = months.map(([name]) => name).join('|');

function importDate(year, month, day) {
  const value = [year, month, day].map(part => String(part).padStart(2, '0')).join('-');
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value ? value : '';
}

function dateIn(text) {
  const iso = /(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (iso) return importDate(iso[1], iso[2], iso[3]);
  const normalized = text.toLowerCase();
  const dayFirst = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${monthPattern})\\.?[, ]+(\\d{4})\\b`).exec(normalized);
  if (dayFirst) return importDate(dayFirst[3], monthNumbers.get(dayFirst[2]), dayFirst[1]);
  const monthFirst = new RegExp(`\\b(${monthPattern})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?[, ]+(\\d{4})\\b`).exec(normalized);
  return monthFirst ? importDate(monthFirst[3], monthNumbers.get(monthFirst[1]), monthFirst[2]) : '';
}

function calendarBooking(raw) {
  const entries = [...raw.replace(/\n[ \t]/g, '').matchAll(/^BEGIN:VEVENT\s*\n([\s\S]*?)^END:VEVENT\s*$/gm)];
  if (entries.length !== 1) throw new Error('Choose a calendar file containing one reservation.');
  const fields = new Map();
  for (const line of entries[0][1].split('\n')) {
    const field = /^([\w-]+)(?:;[^:]*)?:(.*)$/.exec(line);
    if (field) fields.set(field[1].toUpperCase(), field[2].replace(/\\([nN,;\\])/g, (_, character) => /n/i.test(character) ? '\n' : character));
  }
  const calendarDate = name => {
    const date = /^(\d{4})(\d{2})(\d{2})(?:T|$)/.exec(fields.get(name) ?? '');
    return date ? importDate(date[1], date[2], date[3]) : '';
  };
  return {
    ...textBooking(fields.get('DESCRIPTION') ?? ''),
    title: fields.get('SUMMARY') || '',
    address: fields.get('LOCATION') || '',
    start: calendarDate('DTSTART'),
    end: calendarDate('DTEND'),
  };
}

function mailHeaders(raw) {
  const headers = new Map();
  for (const line of raw.replace(/\n[ \t]+/g, ' ').split('\n')) {
    const header = /^([\w-]+):\s*(.*)$/.exec(line);
    if (header) headers.set(header[1].toLowerCase(), header[2]);
  }
  return headers;
}

function mailDecode(value, mode, charset = 'utf-8') {
  try {
    const encoded = mode === 'base64'
      ? atob(value.replace(/\s/g, ''))
      : value.replace(/=\n/g, '').replace(/=([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    return new TextDecoder(charset).decode(Uint8Array.from(encoded, char => char.charCodeAt(0)));
  } catch {
    return value;
  }
}

function mailParts(raw, depth = 0) {
  const boundaryLine = raw.indexOf('\n\n');
  if (boundaryLine < 0 || depth > 4) return [];
  const headers = mailHeaders(raw.slice(0, boundaryLine));
  const contentType = headers.get('content-type') ?? 'text/plain';
  const type = contentType.split(';')[0].trim().toLowerCase();
  const body = raw.slice(boundaryLine + 2);
  if (type.startsWith('multipart/')) {
    const boundary = parameter(contentType, 'boundary');
    return boundary ? ('\n' + body).split('\n--' + boundary).slice(1).flatMap(part => mailParts(part.trimStart(), depth + 1)) : [];
  }
  if (!['text/plain', 'text/html'].includes(type) || /attachment/i.test(headers.get('content-disposition') ?? '')) return [];
  const encoding = headers.get('content-transfer-encoding')?.toLowerCase();
  const decoded = ['base64', 'quoted-printable'].includes(encoding) ? mailDecode(body, encoding, parameter(contentType, 'charset')) : body;
  return [{ type, text: decoded }];
}

function parameter(header, name) {
  const part = new RegExp(`(?:^|;)\\s*${name}=(?:"([^"]+)"|([^;\\s]+))`, 'i').exec(header);
  return part?.[1] ?? part?.[2];
}

function visibleText(value) {
  return value.replace(/<(script|style|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<\/?(?:br|p|div|tr|td|li|h[1-6])\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(?:nbsp|amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi, entity => {
      const known = { '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" };
      if (known[entity]) return known[entity];
      const number = /^&#x/i.test(entity) ? parseInt(entity.slice(3), 16) : parseInt(entity.slice(2), 10);
      return number <= 0x10ffff ? String.fromCodePoint(number) : ' ';
    });
}

function textBooking(text, subject = '') {
  const lines = visibleText(text).split('\n').map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean);
  function labelled(label, parse = value => value) {
    for (const [index, line] of lines.entries()) {
      const match = label.exec(line);
      if (!match) continue;
      const trailing = line.slice(match[0].length).trim();
      const values = trailing ? [trailing, ...lines.slice(index + 1, index + 2)] : lines.slice(index + 1, index + 3);
      for (const value of values) {
        if (value !== trailing && /^(?:check[- ]?(?:in|out)|adresă|address|pin(?: code)?|booking (?:number|reference)|confirmation number)\b/i.test(value)) break;
        const parsed = parse(value);
        if (parsed) return parsed;
      }
    }
    return '';
  }
  const title = labelled(/^(?:property(?: name)?|accommodation(?: name)?|hotel name|unitate de cazare|numele proprietății)\s*[:–-]?\s*(?=\S|$)/i)
    || [subject, ...lines].map(line => /\b(?:booking|reservation|stay)\s+(?:is\s+)?confirmed\s+(?:at|with)\s+(.+?)\s*[.!]?$/i.exec(line)?.[1]).find(Boolean)
    || '';
  const reference = labelled(/^(?:booking (?:confirmation )?(?:number|reference)|confirmation number|reservation (?:number|reference)|număr(?:ul)? de (?:confirmare|rezervare))\s*[:#-]?\s*/i, value => {
    const token = /^[\w][\w.-]{4,24}(?:\s*\.\s*\d{3})*/.exec(value)?.[0];
    return token && /\d/.test(token) ? token.replace(/[.\s]/g, '') : '';
  });
  return {
    title,
    reference,
    start: labelled(/^(?:check[ -]?in|arrival date|data sosirii)\b\s*[:–-]?\s*/i, dateIn),
    end: labelled(/^(?:check[ -]?out|departure date|data plecării)\b\s*[:–-]?\s*/i, dateIn),
    booked: labelled(/^(?:date booked|booking date|booked on|data rezervării)\b\s*[:–-]?\s*/i, dateIn),
    address: labelled(/^(?:property address|address|adresă(?: proprietate)?)\s*[:–-]?\s*/i),
  };
}

export function parseBookingConfirmation(input, fileName = '') {
  const raw = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!raw) throw new Error('Paste a confirmation or choose a confirmation file.');
  let details;
  if (/^BEGIN:VCALENDAR\b/i.test(raw) || /\.ics$/i.test(fileName)) {
    details = calendarBooking(raw);
  } else if (/\.eml$/i.test(fileName) || /^(?:(?:delivered-to|from|return-path|received|mime-version):.*\n)+/i.test(raw)) {
    const headers = mailHeaders(raw.split('\n\n', 1)[0]);
    const subject = (headers.get('subject') ?? '').replace(/=\?([^?]+)\?([bq])\?([^?]+)\?=/gi,
      (_, charset, encoding, value) => mailDecode(encoding.toLowerCase() === 'q' ? value.replaceAll('_', ' ') : value,
        encoding.toLowerCase() === 'b' ? 'base64' : 'quoted-printable', charset));
    const parts = mailParts(raw);
    const plain = parts.filter(part => part.type === 'text/plain').map(part => textBooking(part.text, subject));
    const html = parts.filter(part => part.type === 'text/html').map(part => textBooking(part.text, subject));
    details = Object.fromEntries([...plain, ...html].reverse().flatMap(part => Object.entries(part).filter(([, value]) => value)));
    if (!details.booked && details.start && details.reference && /@(?:[\w-]+\.)*booking\.com>?\s*$/i.test(headers.get('from') ?? '')) {
      details.booked = dateIn(headers.get('date') ?? '');
    }
  } else {
    details = textBooking(raw);
  }
  if (!Object.values(details).some(Boolean)) throw new Error('No reservation details were found. Try the confirmation email or a calendar file.');
  return { ...details, type: 'stay', provider: 'Booking.com', title: (details.title ?? '').slice(0, 180), address: (details.address ?? '').slice(0, 400) };
}

export function parseBookingLink(value) {
  let url;
  try { url = new URL(value); } catch {}
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port
    || (url.hostname !== 'booking.com' && !url.hostname.endsWith('.booking.com'))) {
    throw new Error('Enter an HTTPS reservation link from Booking.com.');
  }
  const reference = ['bn', 'booking_number', 'reservation_id', 'confirmation_number']
    .map(key => url.searchParams.get(key)?.replace(/[.\s]/g, ''))
    .find(token => /^[a-z0-9-]{5,25}$/i.test(token ?? '') && /\d/.test(token));
  const dates = ['checkin', 'checkout'].map(key => {
    const value = url.searchParams.get(key) ?? '';
    return /^\d{4}-\d{2}-\d{2}$/.test(value) ? dateIn(value) : '';
  });
  return { href: url.href, reference, start: dates[0], end: dates[1] };
}

export function copyVisibleBooking() {
  if (location.protocol !== 'https:'
    || (location.hostname !== 'booking.com' && !location.hostname.endsWith('.booking.com'))) {
    alert('Open the Booking.com reservation page first.');
    return;
  }
  const content = document.querySelector('main') ?? document.body;
  const normalized = content.innerText.split('\n').map(line => line.trim()).filter(Boolean);
  const allowed = /^(?:check[ -]?(?:in|out)|arrival date|departure date|address|property(?: name| address)?|hotel name|accommodation(?: name)?|booking (?:number|reference|date)|confirmation number|reservation (?:number|reference)|date booked|booked on|data (?:sosirii|plecării|rezervării)|adresă|număr(?:ul)? de (?:confirmare|rezervare))\b/i;
  const sensitive = /(?:\bPIN\b|password|passcode|security code|card number|parolă)/i;
  const excerpt = [];
  for (const [index, line] of normalized.entries()) {
    if (sensitive.test(line)) continue;
    if (/\b(?:booking|reservation|stay)\s+(?:is\s+)?confirmed\s+(?:at|with)\b/i.test(line)) excerpt.push(line);
    if (!allowed.test(line)) continue;
    excerpt.push(line);
    if (/[:–-]\s*\S/.test(line.replace(/^check[ -]?(in|out)/i, ''))) continue;
    const next = normalized[index + 1];
    if (next && !allowed.test(next) && !sensitive.test(next)) excerpt.push(next);
  }
  const property = content.querySelector('[data-testid="property-name"], [itemprop="name"]');
  if (property?.getClientRects().length && property.innerText.trim() && !sensitive.test(property.innerText)) {
    excerpt.unshift('Property name: ' + property.innerText.trim());
  }
  if (!excerpt.length) {
    alert('No visible reservation details were found. Open the full confirmation or import a confirmation file in Wayfarer.');
    return;
  }
  const text = excerpt.join('\n');
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).then(() => alert('Details copied. Paste them into Wayfarer to review.'), () => prompt('Copy these details into Wayfarer.', text));
  } else {
    prompt('Copy these details into Wayfarer.', text);
  }
}
