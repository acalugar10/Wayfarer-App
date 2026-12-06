import { createHash } from 'node:crypto';

export const currencies = ['EUR', 'RON', 'USD', 'GBP', 'DKK'];
const recurring = /\b(subscription|recurring|standing order|direct debit|abonament|incasso|lastschrift|sepa dd|prlv)\b/i;

export function normalize(value = '') {
  return String(value).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function minorUnits(value) {
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(String(value ?? ''));
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

export function isDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value);
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

function fits(ref, text) {
  return ref.length >= 5 && ` ${text} `.includes(` ${ref} `);
}

export function eligibleCharge(transaction, account) {
  const date = transaction.transaction_date || transaction.booking_date;
  const amount = minorUnits(transaction.transaction_amount?.amount);
  const currency = transaction.transaction_amount?.currency;
  const stableAccount = account.identificationHash;
  if (!stableAccount || !transaction.entry_reference || transaction.status !== 'BOOK'
    || transaction.credit_debit_indicator !== 'DBIT' || !isDate(date) || !amount || !currencies.includes(currency)) return;
  const merchant = normalize(transaction.creditor?.name);
  const remittance = Array.isArray(transaction.remittance_information) ? transaction.remittance_information.map(normalize) : [];
  const text = [merchant, ...remittance, normalize(transaction.bank_transaction_code?.description), normalize(transaction.note)];
  const bankCodes = [transaction.bank_transaction_code?.code, transaction.bank_transaction_code?.sub_code].map(normalize);
  if (text.some(value => recurring.test(value))
    || bankCodes.some(code => ['pmnt rddt', 'pmnt iddt', 'dd', 'rddt', 'iddt'].includes(code))) return;
  const id = createHash('sha256').update(JSON.stringify([stableAccount, transaction.entry_reference])).digest('hex');
  return { id, date, amount, currency, merchant, remittance };
}

export function classify(transaction, account, rules) {
  const charge = eligibleCharge(transaction, account);
  if (!charge) return;
  const { id, date, amount, currency, merchant, remittance } = charge;
  const candidates = [];
  for (const rule of rules) {
    if (rule.accountKey !== account.key || date < rule.from || date > rule.to) continue;
    const matches = rule.bookings.filter(booking => [normalize(transaction.reference_number), ...remittance]
      .some(value => fits(normalize(booking.reference), value)));
    if (matches.length > 1) return;
    if (matches.length === 1) {
      candidates.push({ rule, booking: matches[0] });
    } else {
      const match = rule.merchants.find(name => {
        const label = normalize(name);
        return label && (merchant === label || remittance.includes(label));
      });
      if (match) candidates.push({ rule, merchant: match });
    }
  }

  const references = candidates.filter(match => match.booking);
  const eligible = references.length ? references : candidates;
  if (eligible.length !== 1) return;
  const { rule, booking, merchant: label } = eligible[0];
  return {
    id, tripId: rule.tripId, date, amount, currency, title: booking?.title ?? label, bookingId: booking?.id,
    category: booking?.category ?? '',
  };
}
