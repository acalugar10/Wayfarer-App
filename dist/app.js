import { icon } from './icons.js';
import { copyVisibleBooking, parseBookingConfirmation, parseBookingLink } from './booking-import.js';
import { drawLocationIllustration } from './location-art.js';
import { openWallet, readWallet, restoreWallet, saveTrip, saveBudget, saveRoute, saveBooking, saveExpense, deleteBooking, deleteExpense, deleteTrip } from './storage.js?v=route';
import { mountPlanner } from './route-planner.js?v=fast1';

const types = {
  plane: { label: 'Flight', icon: 'plane', action: 'View ticket' },
  train: { label: 'Train', icon: 'train', action: 'View ticket' },
  bus: { label: 'Bus', icon: 'bus', action: 'View ticket' },
  stay: { label: 'Stay', icon: 'home', action: 'View booking' },
};
const currencies = ['EUR', 'RON', 'USD', 'GBP', 'DKK'];
const categories = ['Food', 'Transport', 'Stay', 'Activities', 'Other'];

const main = document.querySelector('#main');
const sidebar = document.querySelector('#sidebar');
const navToggle = document.querySelector('.mobile-menu');
const dialog = document.querySelector('#dialog');
const dialogContent = document.querySelector('#dialog-content');
const toast = document.querySelector('#toast');

let db;
let trips = [];
let bookings = [];
let expenses = [];
let bank = {};
let sandbox = { key: '', rows: [], loading: false, error: '' };
const localBankApp = location.protocol === 'http:' && location.hostname === '127.0.0.1';
let view = 'trips';
let selectedId;
let budgetOpen = false;
let filter = 'all';
let query = '';
let documentsTripId = '';
let previewUrl;
let toastTimer;
let draftFiles = [];
let busy = false;
let closePlanner;

const escape = value => String(value ?? '').replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[character]));
const localDate = value => new Date(value + 'T12:00:00');
const shortDate = value => localDate(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const shortWithYear = value => localDate(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const weekday = value => localDate(value).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
const bookingOrder = (a, b) => a.start.localeCompare(b.start) || (a.time || '99:99').localeCompare(b.time || '99:99') || a.title.localeCompare(b.title);
const tripById = id => trips.find(trip => trip.id === id);
const bookingById = id => bookings.find(booking => booking.id === id);
const tile = (name, shade = '') => `<span class="tile ${shade}">${icon(name)}</span>`;

function dateRange(start, end) {
  if (start === end || !end) return shortWithYear(start);
  if (start.slice(0, 4) !== end.slice(0, 4)) return `${shortWithYear(start)} – ${shortWithYear(end)}`;
  if (start.slice(0, 7) === end.slice(0, 7)) return `${Number(start.slice(8, 10))}–${shortWithYear(end)}`;
  return `${shortDate(start)} – ${shortWithYear(end)}`;
}

function dayCount(start, end) {
  return Math.round((Date.parse(end) - Date.parse(start)) / 86400000) + 1;
}

function plural(count, noun) {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

function tripStatus(trip) {
  if (trip.sample) return 'Example trip';
  const today = todayDate();
  if (trip.end < today) return 'Past trip';
  if (trip.start > today) return 'Upcoming trip';
  return 'In progress';
}

function todayDate() {
  const date = new Date();
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map(value => String(value).padStart(2, '0')).join('-');
}

function mapLink(address) {
  return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(address);
}

function activeTrip() {
  return view === 'trip' ? tripById(selectedId) : undefined;
}

function updateRoute() {
  const hash = location.hash.slice(1);
  const tripRoute = /^trip\/([^/]+)(\/budget)?$/.exec(hash);
  budgetOpen = false;
  if (tripRoute && tripById(tripRoute[1])) {
    view = 'trip';
    selectedId = tripRoute[1];
    budgetOpen = Boolean(tripRoute[2]);
  } else if (['trips', 'bookings', 'documents'].includes(hash)) {
    view = hash;
  } else {
    view = 'trips';
  }
  filter = 'all';
  query = '';
  render();
}

function navigate(hash) {
  closeNavigation();
  if (location.hash === '#' + hash) {
    updateRoute();
    return;
  }
  location.hash = hash;
}

function render() {
  closePlanner?.();
  closePlanner = undefined;
  const trip = activeTrip();
  for (const link of sidebar.querySelectorAll('.nav-link')) {
    if (link.dataset.view === (trip ? 'trips' : view)) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  document.querySelector('#trip-list').innerHTML = trips.map(item => `
    <button class="trip-link" type="button" data-action="open-trip" data-id="${escape(item.id)}" ${trip?.id === item.id ? 'aria-current="page"' : ''}>
      <span class="trip-thumb ${item.sample ? 'sample' : ''}">${item.sample ? '' : icon('luggage')}</span>
      <span class="trip-label">${escape(item.title)}</span>${icon('chevron', 'side-chevron')}
    </button>`).join('');

  const pageTitle = { trips: 'My trips', bookings: 'All bookings', documents: 'Documents' };
  const tripCrumb = trip && (budgetOpen
    ? `<button class="crumb-link budget-crumb" type="button" data-action="open-trip" data-id="${escape(trip.id)}">${escape(trip.title)}</button>${icon('chevron')}<span>Budget</span>`
    : `<span>${escape(trip.title)}</span>`);
  document.querySelector('#crumb').innerHTML = trip
    ? `<button class="crumb-link" type="button" data-view="trips">My trips</button>${icon('chevron')}${tripCrumb}`
    : `<span>${pageTitle[view]}</span>`;
  document.title = `${budgetOpen ? 'Budget · ' : ''}${trip?.title ?? pageTitle[view]} — Wayfarer`;
  const top = document.querySelector('#top-action');
  const addTrip = view === 'trips' || !trips.length;
  top.dataset.action = budgetOpen ? 'new-expense' : addTrip ? 'new-trip' : 'new-booking';
  top.innerHTML = icon('plus') + `<span>${budgetOpen ? 'Add expense' : addTrip ? 'New trip' : 'Add booking'}</span>`;

  if (trip) {
    main.innerHTML = budgetOpen ? budgetPage(trip) : tripHtml(trip);
    if (budgetOpen) ensureSandboxPreview(trip);
    else closePlanner = mountPlanner(main.querySelector('.route-planner'), trip, async route => {
      await saveRoute(db, trip.id, route);
      const current = tripById(trip.id);
      if (current) current.route = route;
    });
    const canvas = main.querySelector('.map-canvas');
    if (canvas) drawLocationIllustration(canvas);
  } else if (view === 'trips') {
    main.innerHTML = tripsHtml();
  } else {
    main.innerHTML = listPageHtml();
    renderResults();
  }
}

function tripHtml(trip) {
  const items = bookings.filter(booking => booking.tripId === trip.id).sort(bookingOrder);
  const lodging = items.filter(booking => booking.type === 'stay');
  const files = matchingFiles(items);
  return `
    <section class="hero ${trip.sample ? 'sample' : ''}" aria-labelledby="trip-title">
      <span class="hero-status"><span class="status-dot"></span>${tripStatus(trip)}</span>
      <h1 id="trip-title">${escape(trip.title)}</h1>
      <div class="hero-meta">
        ${trip.location ? `<span>${icon('pin')} ${escape(trip.location)}</span>` : ''}
        <span>${icon('calendar')} ${dateRange(trip.start, trip.end)}</span>
        <span class="meta-dot" aria-hidden="true"></span><span>${plural(dayCount(trip.start, trip.end), 'day')}</span>
      </div>
      ${actionMenu('trip', trip.id, 'hero-menu')}
    </section>
    <div class="stats" aria-label="Trip totals">
      ${stat('ticket', 'plane', items.length, 'Bookings')}
      ${stat('plane', 'train', items.length - lodging.length, 'Transport')}
      ${stat('home', 'stay', lodging.length, 'Stays')}
    </div>
    ${budgetCard(trip)}
    <div class="overview-grid">
      <section aria-labelledby="itinerary-title">
        <div class="section-head">
          <h2 id="itinerary-title">Itinerary</h2>
          ${filters()}
        </div>
        <div id="results">${bookingList(items)}</div>
      </section>
      <aside class="aside-stack" aria-label="Trip reference">
        <section class="panel" aria-labelledby="location-title">
          <div class="panel-header">${icon('pin')}<h2 id="location-title">${lodging.length > 1 ? 'Stay locations' : 'Stay location'}</h2></div>
          ${lodging.length ? lodging.map(stayLocation).join('') : '<p class="panel-empty">Add a stay to keep its address and dates here.</p>'}
        </section>
        <section class="panel" aria-labelledby="docs-title">
          <div class="panel-header">${icon('folder')}<h2 id="docs-title">Trip documents</h2>${files.length ? `<button data-action="trip-documents" data-id="${escape(trip.id)}" class="text-button" type="button">View all</button>` : ''}</div>
          ${files.length ? fileList(files.slice(0, 3)) : '<p class="panel-empty">Attach tickets and confirmations to your bookings to find them here.</p>'}
        </section>
      </aside>
    </div>
    <section class="panel route-planner" aria-labelledby="route-title">
      <div class="panel-header">${icon('pin')}<h2 id="route-title">Plan a route</h2></div>
    </section>`;
}

function stat(name, shade, count, label) {
  return `<div class="stat">${tile(name, shade)}<div><p class="stat-value">${count}</p><p class="stat-label">${label}</p></div></div>`;
}

function money(amount, currency) {
  return new Intl.NumberFormat('en-IE', {
    style: 'currency', currency, minimumFractionDigits: amount % 100 ? 2 : 0, maximumFractionDigits: 2,
  }).format(amount / 100);
}

function parseAmount(value) {
  const [whole, fraction = ''] = value.split(/[.,]/);
  if (!/^\d{1,9}(?:[.,]\d{1,2})?$/.test(value)) return null;
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}

function expenseEntries(trip) {
  const imported = (bank.expenses ?? []).filter(expense => expense.tripId === trip.id);
  const paidBookings = new Set((bank.expenses ?? []).map(expense => expense.bookingId).filter(Boolean));
  const linked = bookings.filter(booking => booking.tripId === trip.id && booking.payment && !paidBookings.has(booking.id)).map(booking => ({
    ...booking.payment, id: booking.id, title: booking.title, booking: true,
    category: booking.type === 'stay' ? 'Stay' : 'Transport',
    date: booking.booked || booking.payment.date,
  }));
  return [...expenses.filter(expense => expense.tripId === trip.id), ...linked, ...imported.map(entry => ({ ...entry, imported: true }))]
    .sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title));
}

function budgetCurrency(trip) {
  return trip?.budget?.currency ?? (trip && expenseEntries(trip)[0]?.currency) ?? 'EUR';
}

function budgetCard(trip) {
  const currency = budgetCurrency(trip);
  const totals = new Map();
  for (const entry of expenseEntries(trip)) {
    totals.set(entry.currency, (totals.get(entry.currency) ?? 0) + entry.amount);
  }
  const spent = totals.get(currency) ?? 0;
  totals.delete(currency);
  const other = [...totals].map(([code, amount]) => money(amount, code)).join(' + ');
  const limit = trip.budget?.amount ?? 0;
  const left = limit - spent;
  const balance = !limit ? (spent ? `${money(spent, currency)} spent` : 'Track what you spend')
    : `${money(Math.abs(left), currency)} ${left < 0 ? 'over' : 'left of'} ${money(limit, currency)}`;
  const summary = escape(balance);
  const showSummary = budgetOpen ? `<div class="budget-summary">${summary}</div>`
    : `<button class="budget-summary budget-link" type="button" data-action="open-budget">${summary}${icon('chevron')}</button>`;
  return `<section class="budget-card ${left < 0 && limit ? 'over-budget' : ''}" aria-label="Trip budget">
    ${tile('wallet', 'budget-tile')}
    <div class="budget-copy">
      <p class="budget-label">${budgetOpen ? 'Trip budget' : 'Budget'}</p>
      ${showSummary}
      ${other ? `<p class="budget-note">Also spent ${escape(other)} in other currencies</p>` : ''}
    </div>
    ${limit && budgetOpen ? `<div class="budget-meter">
      <progress max="${limit}" value="${Math.min(spent, limit)}" aria-label="Budget used"></progress>
      <p class="budget-note">${money(spent, currency)} spent</p>
    </div>` : ''}
    ${budgetOpen || !limit ? `<button class="button secondary" type="button" data-action="set-budget">${limit ? 'Edit budget' : 'Set budget'}</button>` : ''}
  </section>`;
}

function budgetPage(trip) {
  const entries = expenseEntries(trip);
  return `<div class="page-heading budget-heading"><h1>Budget</h1>
    <p><button class="text-button" type="button" data-action="open-trip" data-id="${escape(trip.id)}">${escape(trip.title)}</button></p>
  </div>
  ${budgetCard(trip)}
  ${bankPanel(trip)}
  <section class="expense-section" aria-labelledby="expense-title">
    <div class="section-head"><h2 id="expense-title">Expenses <span class="count">${entries.length}</span></h2></div>
    ${entries.length ? `<ul class="panel expense-list">${entries.map(entry => `
      <li class="expense-row">
        ${tile(entry.booking ? 'ticket' : 'wallet', entry.booking ? 'plane' : 'budget-tile')}
        <div class="expense-details">
          <strong>${escape(entry.title)}</strong>
          <p>${escape([shortWithYear(entry.date), entry.category, entry.sandbox ? 'Sandbox import' : entry.imported ? 'Bank import' : '', entry.booking || entry.bookingId ? 'Linked booking' : ''].filter(Boolean).join(' · '))}</p>
        </div>
        <strong class="expense-amount">${money(entry.amount, entry.currency)}</strong>
        ${entry.imported ? `<button class="icon-button" type="button" aria-label="Exclude bank expense" title="Exclude bank expense" data-action="exclude-bank" data-id="${escape(entry.id)}">${icon('close')}</button>`
          : entry.booking ? `<button class="icon-button" type="button" aria-label="Edit linked booking" title="Edit linked booking" data-action="edit-booking" data-id="${escape(entry.id)}">${icon('edit')}</button>`
          : actionMenu('expense', entry.id)}
      </li>`).join('')}</ul>`
      : emptyState('wallet', 'No expenses yet', 'Add an expense or enter an amount paid on a booking.')}
  </section>
  ${canPreviewSandbox() ? `<div id="sandbox-panel">${sandboxPanel()}</div>` : ''}`;
}

function canPreviewSandbox() {
  return bank.unlocked && bank.environment === 'SANDBOX' && !bank.expired && bank.accounts?.length > 0;
}

function sandboxPanel() {
  const selectable = sandbox.rows.some(row => !row.imported && !row.excluded);
  return `<section class="panel sandbox-panel" aria-labelledby="sandbox-title">
    <div class="section-head"><h2 id="sandbox-title">Sandbox charges</h2>
      ${sandbox.key ? '<button class="text-button" type="button" data-action="refresh-sandbox">Refresh</button>' : ''}
    </div>
    <p class="sandbox-caption">Select test charges to add them to this trip’s expenses and update the budget.</p>
    ${selectField('Sandbox account', 'preview-account',
      [['', 'Choose an account'], ...bank.accounts.map(account => [account.key, account.label])], sandbox.key)}
    ${sandbox.loading ? '<p class="sandbox-caption" role="status">Loading sandbox charges…</p>'
      : sandbox.error ? `<p class="form-error" role="alert">${escape(sandbox.error)}</p>`
      : sandbox.key && !sandbox.rows.length ? '<p class="sandbox-caption">No eligible charges found. Add settled test charges to the selected account in Enable Banking, then refresh.</p>'
      : sandbox.rows.length ? `<form id="sandbox-import">
        <ul class="sandbox-list">${sandbox.rows.map(row => `<li><label class="sandbox-row">
          <input type="checkbox" name="charge" value="${escape(row.id)}" ${row.imported || row.excluded ? 'disabled' : ''}>
          <span><strong>${escape(row.title)}</strong><small>${shortWithYear(row.date)}${row.imported ? ' · Already added' : row.excluded ? ' · Excluded' : ''}</small></span>
          <strong class="expense-amount">${money(row.amount, row.currency)}</strong>
        </label></li>`).join('')}</ul>
        ${selectable ? '<button class="button primary" type="submit">Add selected expenses</button>' : ''}
        <p class="form-error" role="alert" hidden></p>
      </form>` : ''}
  </section>`;
}

function renderSandboxPanel() {
  const panel = document.querySelector('#sandbox-panel');
  if (panel && canPreviewSandbox()) panel.innerHTML = sandboxPanel();
}

function ensureSandboxPreview(trip) {
  if (!canPreviewSandbox()) return;
  if (bank.accounts.some(account => account.key === sandbox.key)) return;
  const rule = bank.rules?.find(item => item.tripId === trip.id);
  const key = bank.accounts.find(account => account.key === rule?.accountKey)?.key
    ?? (bank.accounts.length === 1 ? bank.accounts[0].key : '');
  if (key) void loadSandboxPreview(key);
}

async function loadSandboxPreview(key, refresh = false) {
  const current = { key, rows: [], loading: Boolean(key), error: '' };
  sandbox = current;
  renderSandboxPanel();
  if (!key) return;
  try {
    current.rows = await bankRequest('sandbox-preview', { accountKey: key, refresh });
  } catch (error) {
    current.error = error.message;
  } finally {
    current.loading = false;
    if (sandbox === current) renderSandboxPanel();
  }
}

function bankPanel(trip) {
  const rules = bank.rules?.find(rule => rule.tripId === trip.id);
  let description = 'Import matching bank charges with Enable Banking.';
  let actions = '';
  if (!localBankApp) {
    description = 'Bank sync runs in the local server version of Wayfarer.';
    actions = '<a class="button secondary" href="http://127.0.0.1:8787/">Open server version</a>';
  } else if (!bank.configured) {
    description = 'Set up Enable Banking on the local server to connect an account.';
  } else if (!bank.unlocked) {
    actions = '<button class="button secondary" type="button" data-action="unlock-bank">Unlock bank sync</button>';
  } else if (!bank.bank || bank.expired) {
    if (bank.expired) description = 'Bank consent expired. Reconnect to resume importing.';
    actions = `<button class="button secondary" type="button" data-action="connect-bank">${bank.expired ? 'Reconnect' : 'Connect bank'}</button>`;
  } else {
    const bankName = bank.environment === 'SANDBOX' ? `${bank.bank} · Sandbox` : bank.bank;
    description = rules ? `${bankName} · ${shortDate(rules.from)} – ${shortDate(rules.to)}` : `${bankName} · Choose which charges to add to this trip.`;
    actions = `<button class="button secondary" type="button" data-action="bank-rules">${rules ? 'Edit import rules' : 'Set import rules'}</button>
      ${rules ? '<button class="button secondary" type="button" data-action="sync-bank">Check sync</button>' : ''}
      <button class="text-button" type="button" data-action="disconnect-bank">Disconnect</button>`;
  }
  return `<section class="panel bank-panel" aria-label="Bank sync">
    <div><h2>Bank sync</h2><p>${escape(description)}</p>
      ${rules && bank.lastSync ? `<small>Last synced ${escape(new Date(bank.lastSync).toLocaleString())}</small>` : ''}
      ${bank.message ? `<p class="form-error">${escape(bank.message)}</p>` : ''}
    </div><div class="bank-actions">${actions}</div>
  </section>`;
}

async function bankRequest(action, data) {
  const response = await fetch('/api/bank/' + action, data === undefined ? { cache: 'no-store' } : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Bank sync is unavailable.');
  return result;
}

async function refreshBank(rerender = false) {
  if (!localBankApp) return;
  try {
    const status = await bankRequest('status');
    const changed = JSON.stringify(status) !== JSON.stringify(bank);
    bank = status;
    if (changed && rerender && activeTrip() && !dialog.open && !busy) render();
  } catch {
    // Keep the latest imported totals visible during a temporary outage.
  }
}

function bankForm(kind, title, content, submit, id = '') {
  showDialog(title, `<form id="bank-form" data-kind="${kind}" data-id="${escape(id)}">
    <div class="dialog-body">${content}<p class="form-error" role="alert" hidden></p></div>${formFooter(submit)}
  </form>`);
}

function showBankConnect() {
  const isSandbox = bank.environment === 'SANDBOX';
  bankForm('banks', 'Connect a bank',
    field(isSandbox ? 'Bank country code (optional)' : 'Bank country code', 'country', isSandbox ? '' : 'RO',
      { required: !isSandbox, focus: true, maxLength: 2, placeholder: isSandbox ? 'All sandbox countries' : 'RO' }),
    'Find banks');
}

function bankBookingRules(tripId) {
  return bookings.filter(booking => booking.tripId === tripId && booking.reference).map(booking => ({
    id: booking.id, title: booking.title, reference: booking.reference, category: booking.type === 'stay' ? 'Stay' : 'Transport',
  }));
}

function bankRulesForm(trip) {
  const rules = bank.rules?.find(rule => rule.tripId === trip.id);
  bankForm('rules', 'Trip import rules', `
    ${selectField('Bank account', 'accountKey', [['', 'Choose an account'], ...bank.accounts.map(account => [account.key, account.label])], rules?.accountKey ?? (bank.accounts.length === 1 ? bank.accounts[0].key : ''))}
    <div class="form-grid">
      ${field('Import from', 'from', rules?.from ?? trip.start, { type: 'date', required: true })}
      ${field('Import through', 'to', rules?.to ?? trip.end, { type: 'date', required: true })}
    </div>
    <label class="field">Approved merchant names (one per line)
      <textarea name="merchants" maxlength="7600" placeholder="Exact merchant name shown by your bank">${escape(rules?.merchants.join('\n'))}</textarea>
    </label>
    <p class="field-hint">Only settled charges matching an approved merchant or a booking reference are imported. Include earlier dates to pick up prepaid bookings.</p>
  `, 'Save import rules', trip.id);
}

async function syncBookingRules(tripIds) {
  for (const tripId of new Set(tripIds.filter(Boolean))) {
    const rules = bank.rules?.find(rule => rule.tripId === tripId);
    if (!rules || !bank.bank || bank.expired) continue;
    try { bank = await bankRequest('rules', { ...rules, bookings: bankBookingRules(tripId) }); }
    catch { notify('Booking saved. Reopen trip import rules to update bank matching.'); }
  }
}
function filters() {
  return `<div class="filters" role="group" aria-label="Booking type">${[
    ['all', 'All'], ['transport', 'Transport'], ['stay', 'Stays'],
  ].map(([value, title]) => `<button class="filter" type="button" data-action="filter" data-filter="${value}" aria-pressed="${filter === value}">${title}</button>`).join('')}</div>`;
}

function actionMenu(kind, id, extra = '') {
  return `<details class="menu ${extra}">
    <summary class="icon-button" aria-label="${kind[0].toUpperCase() + kind.slice(1)} options">${icon('dots')}</summary>
    <div class="menu-items">
      <button type="button" data-action="edit-${kind}" data-id="${escape(id)}">${icon('edit')} Edit ${kind}</button>
      <button class="destructive" type="button" data-action="delete-${kind}" data-id="${escape(id)}">${icon('trash')} Delete ${kind}</button>
    </div>
  </details>`;
}

function emptyState(illustration, title, description, action, label) {
  return `<div class="empty">${tile(illustration)}<h3>${title}</h3><p>${description}</p>
    ${action ? `<button class="button primary" type="button" data-action="${action}">${icon('plus')} ${label}</button>` : ''}
  </div>`;
}

function bookingList(items) {
  const filtered = items.filter(item => filter === 'all' || (filter === 'stay' ? item.type === 'stay' : item.type !== 'stay'));
  if (!filtered.length) {
    if (query || items.length) return emptyState('search', 'No matching bookings', 'Try a different search or booking type.');
    return emptyState('ticket', 'No bookings yet', 'Add a ticket or a place to stay and it will appear here.', 'new-booking', 'Add booking');
  }
  const days = new Map();
  for (const booking of [...filtered].sort(bookingOrder)) {
    if (!days.has(booking.start)) days.set(booking.start, []);
    days.get(booking.start).push(booking);
  }
  return [...days].map(([date, entries]) => `
    <section aria-label="${weekday(date)}">
      <p class="day-label">${weekday(date)}</p>
      <div class="day-bookings">${entries.map(bookingCard).join('')}</div>
    </section>`).join('');
}

function bookingCard(booking) {
  const { type, id, title, provider, from, to, start, end, time, arrivalTime, reference, files } = booking;
  const spec = types[type];
  const stay = type === 'stay';
  const description = stay ? provider || booking.address : [provider, [from, to].filter(Boolean).join(' to ')].filter(Boolean).join('  ·  ');
  const info = stay ? [end && `Check-out ${shortDate(end)}`, booking.booked && `Booked ${shortWithYear(booking.booked)}`]
    : [time && (arrivalTime ? `${time}–${arrivalTime}` : time), reference && `Ref ${reference}`];
  const mainAction = !stay && files.length === 1 ? 'open-file' : 'view-booking';
  const actionText = files.length === 0 && !stay ? 'Details' : spec.action;
  return `<article class="booking">
    ${tile(spec.icon, type)}
    <div class="booking-main">
      <p class="booking-kind ${type}">${spec.label}${view === 'bookings' ? ' · ' + escape(tripById(booking.tripId)?.title) : ''}</p>
      <h3><button class="title-button" type="button" data-action="view-booking" data-id="${escape(id)}">${escape(title)}</button></h3>
      ${description ? `<p class="booking-description">${escape(description)}</p>` : ''}
      ${info.some(Boolean) ? `<div class="booking-meta">${info[0] ? `<span>${icon(stay ? 'calendar' : 'clock')}${escape(info[0])}</span>` : ''}${info[1] ? `<span>${escape(info[1])}</span>` : ''}</div>` : ''}
    </div>
    <div class="booking-actions">
      <button class="button ${files.length ? 'soft' : 'secondary'}" type="button" aria-label="${actionText}" data-action="${mainAction}" data-id="${escape(id)}" data-file="${escape(files[0]?.id)}">${icon(files.length ? 'file' : 'view')}<span>${actionText}</span></button>
      ${actionMenu('booking', id)}
    </div>
  </article>`;
}

function stayLocation(booking) {
  const { title, address } = booking;
  const useIllustration = booking.id === 'example-stay' && address === 'Via Cristoforo Colombo, Positano, Italy';
  return `<div class="stay-location">
    ${address ? `<a class="location-art ${useIllustration ? 'illustration' : ''}" href="${mapLink(address)}" target="_blank" rel="noopener noreferrer" aria-label="Open map for ${escape(title)}">
      ${useIllustration ? '<canvas class="map-canvas" width="640" height="270" aria-hidden="true"></canvas>' : ''}
      <span class="map-marker">${icon('pin')}</span>
    </a>` : ''}
    <h3>${escape(title)}</h3>
    <p>${escape(address || 'Add an address to see this stay in Maps.')}</p>
    ${address ? `<a class="button secondary" href="${mapLink(address)}" target="_blank" rel="noopener noreferrer">${icon('map')} Open map</a>`
    : `<button type="button" data-action="edit-booking" data-id="${escape(booking.id)}" class="text-button">Add address</button>`}
  </div>`;
}

function tripsHtml() {
  return `<div class="page-heading trip-heading"><div><h1>My trips</h1><p>Choose a trip to see its itinerary, stays, and tickets.</p></div>
    <div class="bank-actions"><button class="button secondary" type="button" data-action="export-wallet">${icon('download')} Export wallet</button>
      <label class="button secondary backup-picker">${icon('upload')} Import wallet<input type="file" id="wallet-picker" accept=".json,application/json"></label></div></div>
    <div class="trip-grid">
      ${trips.map(trip => `<button class="trip-card" type="button" data-action="open-trip" data-id="${escape(trip.id)}">
        <span class="trip-card-cover ${trip.sample ? 'sample' : ''}">${trip.sample ? '' : icon('luggage')}</span>
        <span class="trip-card-body"><strong>${escape(trip.title)}</strong>
          <span>${escape(trip.location)}${trip.location ? ' · ' : ''}${dateRange(trip.start, trip.end)}</span>
          <span>${trip.sample ? 'Example trip · ' : ''}${plural(bookings.filter(item => item.tripId === trip.id).length, 'booking')}</span>
        </span>
      </button>`).join('')}
      <button class="trip-card new" type="button" data-action="new-trip">${tile('plus')} New trip</button>
    </div>`;
}

async function exportWallet() {
  const { trips, bookings, expenses } = await readWallet(db);
  const copied = await Promise.all(bookings.map(async booking => ({
    ...booking,
    files: await Promise.all(booking.files.map(async ({ blob, ...file }) => ({
      ...file, data: blob ? await encodeAttachment(blob) : undefined,
    }))),
  })));
  downloadFile({ name: 'wayfarer-wallet.json', blob: new Blob([JSON.stringify({ version: 1, trips, bookings: copied, expenses })], { type: 'application/json' }) });
}

function encodeAttachment(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(',') + 1));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function decodeWallet(raw) {
  const wallet = JSON.parse(raw);
  const id = value => typeof value === 'string' && /^[a-zA-Z0-9-]{1,80}$/.test(value);
  const date = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(localDate(value).valueOf());
  const text = value => typeof value === 'string';
  const payment = value => Number.isSafeInteger(value?.amount) && value.amount >= 0 && currencies.includes(value.currency);
  const valid = wallet?.version === 1 && ['trips', 'bookings', 'expenses'].every(name => Array.isArray(wallet[name]));
  if (!valid) throw new Error('Invalid wallet backup.');
  const tripIds = new Set(wallet.trips.map(trip => trip?.id));
  if (wallet.trips.some(trip => !id(trip?.id) || !text(trip.title) || !date(trip.start) || !date(trip.end) || (trip.budget && !payment(trip.budget)))
    || wallet.expenses.some(entry => !id(entry?.id) || !tripIds.has(entry.tripId) || !text(entry.title) || !date(entry.date) || !payment(entry))
    || wallet.bookings.some(entry => !id(entry?.id) || !tripIds.has(entry.tripId) || !Object.hasOwn(types, entry.type)
      || !text(entry.title) || !date(entry.start) || (entry.type === 'stay' && !date(entry.end))
      || (entry.payment && (!payment(entry.payment) || !date(entry.payment.date))) || !Array.isArray(entry.files))) throw new Error('Invalid wallet backup.');
  for (const booking of wallet.bookings) {
    booking.files = booking.files.map(file => {
      if (!text(file?.name) || !text(file.id) || !text(file.type)) throw new Error('Invalid wallet attachment.');
      if (['sample-flight.pdf', 'sample-stay.pdf', 'sample-train.pdf'].includes(file.path)) return { id: file.id, name: file.name, type: 'application/pdf', path: file.path };
      if (!text(file.data)) throw new Error('Invalid wallet attachment.');
      const bytes = Uint8Array.from(atob(file.data), char => char.charCodeAt(0));
      return { id: file.id, name: file.name, type: file.type, blob: new Blob([bytes], { type: file.type }) };
    });
  }
  return wallet;
}

function listPageHtml() {
  const isDocs = view === 'documents';
  return `<div class="page-heading">
    <h1>${isDocs ? 'Documents' : 'All bookings'}</h1>
    <p>${isDocs ? 'Find tickets and confirmations attached to your bookings.' : 'Find transport and stays across all your trips.'}</p>
  </div>
  <div class="page-tools">
    <label class="search">${icon('search')}<input type="search" id="search" aria-label="${isDocs ? 'Search documents' : 'Search bookings'}" placeholder="${isDocs ? 'Search documents…' : 'Search bookings…'}" value="${escape(query)}"></label>
    ${isDocs ? `<label class="field"><span class="select-wrap"><select id="documents-trip" aria-label="Filter documents by trip">
      <option value="">All trips</option>${trips.map(trip => `<option value="${escape(trip.id)}" ${documentsTripId === trip.id ? 'selected' : ''}>${escape(trip.title)}</option>`).join('')}
    </select>${icon('down')}</span></label>` : filters()}
  </div>
  <div id="results"></div>`;
}

function matchingFiles(items) {
  return items.flatMap(booking => booking.files.map(file => ({ booking, file })));
}

function fileList(files) {
  return `<ul class="file-list">${files.map(({ booking, file }) => `
    <li class="file-row">${tile('file', 'file-tile')}
      <button class="file-open" type="button" data-action="open-file" data-id="${escape(booking.id)}" data-file="${escape(file.id)}">
        <strong>${escape(file.name)}</strong><small>${escape(booking.title)}</small>
      </button>
      <button type="button" class="icon-button" data-action="download-file" data-id="${escape(booking.id)}" data-file="${escape(file.id)}" aria-label="Download ${escape(file.name)}" title="Download file">${icon('download')}</button>
    </li>`).join('')}</ul>`;
}

function renderResults() {
  const root = document.querySelector('#results');
  if (!root) return;
  const needle = query.trim().toLocaleLowerCase();
  if (view === 'documents') {
    const files = matchingFiles(bookings.filter(item => !documentsTripId || item.tripId === documentsTripId).sort(bookingOrder))
      .filter(({ booking, file }) => [file.name, booking.title, tripById(booking.tripId)?.title].some(value => value?.toLocaleLowerCase().includes(needle)));
    root.innerHTML = files.length ? `<div class="panel full-docs">${fileList(files)}</div>`
      : emptyState('folderOpen', needle ? 'No matching documents' : 'No documents here', needle ? 'Try another filename or booking name.' : 'Files will appear here after you attach them to a booking.');
    return;
  }

  const items = bookings.filter(item => (!activeTrip() || item.tripId === selectedId) &&
    [item.title, item.provider, item.from, item.to, item.address, item.reference, tripById(item.tripId)?.title]
      .some(value => value?.toLocaleLowerCase().includes(needle)));
  root.innerHTML = bookingList(items);
}

function showDialog(title, body, footer, className = '') {
  releasePreview();
  dialog.className = `dialog ${className}`;
  dialogContent.innerHTML = `<header class="dialog-header"><h2 id="dialog-title">${escape(title)}</h2>
    <button class="icon-button" data-action="close-dialog" type="button" aria-label="Close dialog">${icon('close')}</button>
  </header>${body}${footer || ''}`;
  if (!dialog.open) dialog.showModal();
  (dialog.querySelector('[data-focus]') ?? dialog.querySelector('.dialog-header button')).focus();
  dialog.scrollTop = 0;
}

function formFooter(label) {
  return `<div class="dialog-footer"><button type="button" class="button secondary" data-action="close-dialog">Cancel</button>
    <button type="submit" class="button primary">${label}</button></div>`;
}

function field(label, name, value, options = {}) {
  const { type = 'text', required = false, focus = false, wide = false, placeholder = '', maxLength = 180, inputMode = '' } = options;
  return `<label class="field ${wide ? 'wide' : ''}">${label}
    <input type="${type}" name="${name}" value="${escape(value)}" placeholder="${escape(placeholder)}" ${required ? 'required' : ''} ${focus ? 'data-focus' : ''}
      ${inputMode ? `inputmode="${inputMode}"` : ''} ${type === 'text' ? `maxlength="${maxLength}"` : ''} ${type === 'date' ? 'min="0001-01-01" max="9999-12-31"' : ''}>
  </label>`;
}

function selectField(label, name, options, value, required = true) {
  return `<label class="field">${label}<span class="select-wrap">
    <select name="${name}" ${required ? 'required' : ''}>${options.map(([opt, text]) => `<option value="${escape(opt)}" ${opt === value ? 'selected' : ''}>${escape(text)}</option>`).join('')}</select>
    ${icon('down')}
  </span></label>`;
}

function tripForm(trip) {
  showDialog(trip ? 'Edit trip' : 'New trip', `<form id="trip-form" data-id="${escape(trip?.id)}">
    <div class="dialog-body">
      <div class="form-grid">
        ${field('Trip name', 'title', trip?.title, { focus: true, required: true, wide: true, placeholder: 'Summer in Portugal' })}
        ${field('Destination', 'location', trip?.location, { wide: true, placeholder: 'Lisbon, Portugal' })}
        ${field('First day', 'start', trip?.start, { required: true, type: 'date' })}
        ${field('Last day', 'end', trip?.end, { required: true, type: 'date' })}
      </div>
      <p class="form-error" role="alert" hidden></p>
    </div>
    ${formFooter(trip ? 'Save changes' : 'Create trip')}
  </form>`);
}

function amountFields(label, amount, currency, required = true, focus = false) {
  return field(label, 'amount', amount == null ? '' : amount / 100, { required, focus, inputMode: 'decimal', placeholder: '0.00', maxLength: 12 })
    + selectField('Currency', 'currency', currencies.map(code => [code, code]), currency);
}

function budgetForm(trip) {
  showDialog(trip.budget ? 'Edit budget' : 'Set budget', `<form id="budget-form" data-id="${escape(trip.id)}">
    <div class="dialog-body">
      <div class="form-grid">${amountFields('Budget amount', trip.budget?.amount, budgetCurrency(trip), true, true)}</div>
      <p class="form-error" role="alert" hidden></p>
    </div>
    ${formFooter('Save budget')}
  </form>`);
}

function expenseForm(trip, expense) {
  showDialog(expense ? 'Edit expense' : 'Add expense', `<form id="expense-form" data-trip="${escape(trip.id)}" data-id="${escape(expense?.id)}">
    <div class="dialog-body">
      <div class="form-grid">
        ${field('Expense name', 'title', expense?.title, { focus: true, required: true, wide: true, placeholder: 'Lunch' })}
        ${amountFields('Amount', expense?.amount, expense?.currency ?? budgetCurrency(trip))}
        ${field('Date', 'date', expense?.date ?? todayDate(), { required: true, type: 'date' })}
        ${selectField('Category (optional)', 'category', [['', 'Choose category'], ...categories.map(category => [category, category])], expense?.category ?? '', false)}
      </div>
      <p class="form-error" role="alert" hidden></p>
    </div>
    ${formFooter(expense ? 'Save changes' : 'Add expense')}
  </form>`);
}

function bookingImportForm() {
  const bookmark = 'javascript:' + encodeURIComponent('(' + copyVisibleBooking.toString() + ')()');
  showDialog('Import from Booking.com', `<form id="booking-import-form">
    <div class="dialog-body">
      <p class="muted">Use a reservation link, paste your stay confirmation, or choose a confirmation file.</p>
      ${field('Booking.com reservation link', 'reservationLink', '', { type: 'url', focus: true, placeholder: 'https://www.booking.com/…' })}
      <details>
        <summary>Read details from the reservation page</summary>
        <p class="field-hint">Drag the bookmark to your browser’s bookmarks bar. Open your reservation, sign in if prompted, then click the bookmark. Paste the copied details below.</p>
        <div class="bank-actions">
          <a class="button secondary" href="${escape(bookmark)}">Copy stay for Wayfarer</a>
          <button type="button" class="button secondary" data-action="open-reservation">Open reservation</button>
        </div>
      </details>
      <label class="field">Confirmation text
        <textarea name="confirmation" maxlength="250000" rows="6" placeholder="Paste your Booking.com confirmation"></textarea>
      </label>
      <label class="field">Confirmation file (.eml, .ics, or .txt)
        <input type="file" name="confirmationFile" accept=".eml,.ics,.txt,message/rfc822,text/calendar,text/plain">
      </label>
      <p class="form-error" role="alert" hidden></p>
    </div>
    ${formFooter('Review booking')}
  </form>`);
}

async function reviewBookingImport(form) {
  if (busy) return;
  const file = form.elements.confirmationFile.files[0];
  if (file && file.size > 2 * 1024 * 1024) return formError(form, 'Choose a confirmation file smaller than 2 MB.');
  const submit = form.querySelector('[type=submit]');
  busy = true;
  submit.disabled = true;
  try {
    const url = form.elements.reservationLink.value.trim();
    const { reference, start, end } = url ? parseBookingLink(url) : {};
    const text = file ? await file.text() : form.elements.confirmation.value;
    if (!text.trim() && !reference && !start && !end) {
      return formError(form, url ? 'Open the reservation to copy its details, or choose a confirmation file.' : 'Enter a reservation link, paste a confirmation, or choose a file.');
    }
    const details = text.trim() ? parseBookingConfirmation(text, file?.name) : {};
    bookingForm({ ...details, type: 'stay', provider: 'Booking.com', reference: details.reference || reference,
      start: details.start || start, end: details.end || end }, true);
  } catch (error) {
    formError(form, error.message);
  } finally {
    busy = false;
    submit.disabled = false;
  }
}

function bookingForm(booking, imported = false) {
  if (!trips.length) {
    notify('Create a trip to start adding bookings.');
    tripForm();
    return;
  }
  const trip = tripById(booking?.tripId) ?? activeTrip() ?? trips[0];
  draftFiles = [...(booking?.files ?? [])];
  showDialog(imported ? 'Review Booking.com stay' : booking ? 'Edit booking' : 'Add booking', `<form id="booking-form" data-id="${escape(booking?.id)}" data-imported="${imported}">
    <div class="dialog-body">
      ${imported ? '<p class="muted">Check the imported dates and address, and fill in any missing details.</p>'
        : !booking ? `<div><button class="button secondary" type="button" data-action="import-booking">${icon('upload')} Import from Booking.com</button></div>` : ''}
      <div class="form-grid">
        ${selectField('Trip', 'tripId', trips.map(trip => [trip.id, trip.title]), trip.id)}
        ${selectField('Booking type', 'type', Object.entries(types).map(([key, spec]) => [key, spec.label]), booking?.type ?? 'plane')}
        ${field('Booking name', 'title', booking?.title, { focus: true, required: true, wide: true, placeholder: 'Flight to Naples' })}
        ${field('Provider or service number', 'provider', booking?.provider, { placeholder: 'Airline, train operator, or host' })}
        ${field('Booking reference', 'reference', booking?.reference, { placeholder: 'Confirmation code' })}
      </div>
      <div class="form-grid" data-category="transport">
        ${field('From', 'from', booking?.from, { placeholder: 'Departure airport or station' })}
        ${field('To', 'to', booking?.to, { placeholder: 'Arrival airport or station' })}
        ${field('Departure date', 'transportStart', booking?.type !== 'stay' ? booking?.start : '', { required: true, type: 'date' })}
        ${field('Departure time', 'transportTime', booking?.type !== 'stay' ? booking?.time : '', { type: 'time' })}
        ${field('Arrival date', 'arrivalDate', booking?.arrivalDate, { type: 'date' })}
        ${field('Arrival time', 'arrivalTime', booking?.arrivalTime, { type: 'time' })}
      </div>
      <div class="form-grid" data-category="stay">
        ${field('Stay address', 'address', booking?.address, { wide: true, placeholder: 'Street, city, and country', maxLength: 400 })}
        ${field('Check-in', 'stayStart', booking?.type === 'stay' ? booking.start : '', { required: true, type: 'date' })}
        ${field('Check-out', 'end', booking?.end, { required: true, type: 'date' })}
        ${field('Date booked', 'booked', booking?.booked, { type: 'date' })}
        ${field('Check-in time', 'stayTime', booking?.type === 'stay' ? booking.time : '', { type: 'time' })}
      </div>
      <div class="form-grid">${amountFields('Amount paid (optional)', booking?.payment?.amount, booking?.payment?.currency ?? budgetCurrency(trip), false)}</div>
      <label class="field">Notes
        <textarea name="notes" maxlength="4000" placeholder="Seat number, check-in instructions, or anything else you need">${escape(booking?.notes)}</textarea>
      </label>
      <div class="field">
        <label class="file-picker">${icon('upload')} Attach tickets or confirmations
          <input type="file" id="file-picker" multiple>
        </label>
        <ul class="attachment-draft"></ul>
      </div>
      <p class="form-error" role="alert" hidden></p>
    </div>
    ${formFooter(booking?.id ? 'Save changes' : 'Save booking')}
  </form>`);
  syncCategory();
  renderDraftFiles();
}

function syncCategory() {
  const form = dialog.querySelector('#booking-form');
  const stay = form.elements.type.value === 'stay';
  const name = form.elements.title;
  name.placeholder = stay ? 'Apartment in Positano' : 'Flight to Naples';
  for (const section of form.querySelectorAll('[data-category]')) {
    section.hidden = (section.dataset.category === 'stay') !== stay;
    for (const input of section.querySelectorAll('input')) input.disabled = section.hidden;
  }
}

function renderDraftFiles() {
  dialog.querySelector('.attachment-draft').innerHTML = draftFiles.map(file => `
    <li><span>${icon('paperclip')} ${escape(file.name)}</span><button type="button" class="icon-button" data-action="remove-draft" data-file="${escape(file.id)}" aria-label="Remove ${escape(file.name)}">${icon('close')}</button></li>`).join('');
}

function details(booking) {
  const stay = booking.type === 'stay';
  const date = shortWithYear(booking.start);
  const items = stay
    ? [
      ['Check-in', [date, booking.time].filter(Boolean).join(' · ')],
      ['Check-out', shortWithYear(booking.end)],
      ['Date booked', booking.booked && shortWithYear(booking.booked)],
      ['Address', booking.address],
    ]
    : [
      ['Departure', [date, booking.time].filter(Boolean).join(' · ')],
      ['Arrival', [booking.arrivalDate && shortWithYear(booking.arrivalDate), booking.arrivalTime].filter(Boolean).join(' · ')],
      ['From', booking.from], ['To', booking.to],
    ];
  items.push(['Provider', booking.provider], ['Booking reference', booking.reference], ['Trip', tripById(booking.tripId)?.title],
    ['Amount paid', booking.payment && money(booking.payment.amount, booking.payment.currency)]);
  showDialog(booking.title, `<div class="dialog-body">
    <dl class="detail-list">${items.filter(([, value]) => value).map(([label, value]) => `<div><dt>${label}</dt><dd>${escape(value)}</dd></div>`).join('')}</dl>
    ${stay && booking.address ? `<div><a class="button secondary" href="${mapLink(booking.address)}" target="_blank" rel="noopener noreferrer">${icon('map')} Open map</a></div>` : ''}
    ${booking.notes ? `<p class="booking-notes">${escape(booking.notes)}</p>` : ''}
    <div>
      <h3>Attachments</h3>
      ${booking.files.length ? fileList(matchingFiles([booking])) : '<p class="panel-empty">Edit the booking to attach a ticket or confirmation.</p>'}
    </div>
  </div>`, `<div class="dialog-footer">
    <button class="button secondary" type="button" data-action="edit-booking" data-id="${escape(booking.id)}">${icon('edit')} Edit booking</button>
  </div>`);
}

function releasePreview() {
  if (!previewUrl) return;
  URL.revokeObjectURL(previewUrl);
  previewUrl = undefined;
}

function fileUrl(file) {
  if (file.blob) return URL.createObjectURL(file.blob);
  return new URL('./assets/' + file.path, location.href).href;
}

function previewFile(booking, file) {
  const url = fileUrl(file);
  const message = '<p class="muted">Download this file to open it on your device.</p>';
  const type = file.type || '';
  const src = escape(url);
  const title = escape(file.name);
  let preview = message;
  if (type === 'application/pdf') preview = `<iframe class="preview-frame" src="${src}" title="${title}"></iframe>`;
  if (['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'].includes(type)) {
    preview = `<img class="preview-image" src="${src}" alt="${title}">`;
  }
  showDialog(file.name, `<div class="dialog-body">${preview}</div>`, `<div class="dialog-footer">
    <button class="button secondary" type="button" data-action="view-booking" data-id="${escape(booking.id)}">Booking details</button>
    <button class="button primary" type="button" data-action="download-file" data-id="${escape(booking.id)}" data-file="${escape(file.id)}">${icon('download')} Download</button>
  </div>`, 'preview');
  if (file.blob) previewUrl = url;
}

function downloadFile(file) {
  const link = document.createElement('a');
  link.href = fileUrl(file);
  link.download = file.name;
  document.body.append(link);
  link.click();
  link.remove();
  if (file.blob) setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

function confirmRemoval(item, kind) {
  const contents = { trip: ' and its bookings, attachments, and expenses', booking: ' and its attachments', expense: '' };
  showDialog(`Delete ${kind}?`, `<form id="delete-form" data-id="${escape(item.id)}" data-kind="${kind}">
    <div class="dialog-body">
      <p>Delete <strong>${escape(item.title)}</strong>${contents[kind]} from this browser?</p>
      <p class="form-error" role="alert" hidden></p>
    </div>
    <div class="dialog-footer">
      <button type="button" class="button secondary" data-action="close-dialog" data-focus>Cancel</button>
      <button type="submit" class="button danger">Delete ${kind}</button>
    </div>
  </form>`);
}

function notify(message, success = false) {
  clearTimeout(toastTimer);
  toast.innerHTML = (success ? icon('check') : '') + escape(message);
  toast.hidden = false;
  toastTimer = setTimeout(() => { toast.hidden = true; }, 4300);
}

function closeNavigation(returnFocus = false) {
  if (!sidebar.classList.contains('open')) return;
  sidebar.classList.remove('open');
  navToggle.setAttribute('aria-expanded', 'false');
  document.querySelector('.nav-scrim').hidden = true;
  if (returnFocus) navToggle.focus();
}

function closeMenus(except) {
  for (const menu of document.querySelectorAll('details.menu[open]')) {
    if (menu !== except) menu.open = false;
  }
}

async function refresh() {
  const current = await readWallet(db);
  trips = current.trips.sort((a, b) => Number(a.sample) - Number(b.sample) || a.start.localeCompare(b.start) || a.title.localeCompare(b.title));
  bookings = current.bookings;
  expenses = current.expenses;
  if (!tripById(documentsTripId)) documentsTripId = '';
}

function formError(form, message) {
  const error = form.querySelector('.form-error');
  error.textContent = message;
  error.hidden = false;
}

async function runChange(form, change, message) {
  if (busy) return false;
  busy = true;
  form.querySelector('.form-error').hidden = true;
  const submit = form.querySelector('[type=submit]');
  submit.disabled = true;
  try {
    await change();
    await refresh();
    dialog.close();
    notify(message, true);
    return true;
  } catch (error) {
    formError(form, error?.name === 'QuotaExceededError'
      ? 'This browser is out of space. Remove an attachment or free up space and try again.'
      : 'The wallet could not save this change. Check that the trip still exists and try again.');
    return false;
  } finally {
    busy = false;
    submit.disabled = false;
  }
}

function formValues(form) {
  return Object.fromEntries([...new FormData(form)].map(([key, value]) => [key, String(value).trim()]));
}

async function submitBankForm(form, values) {
  if (busy) return;
  busy = true;
  const submit = form.querySelector('[type=submit]');
  submit.disabled = true;
  const kind = form.dataset.kind;
  const id = form.dataset.id;
  try {
    if (kind === 'banks') {
      const country = values.country.toUpperCase();
      const banks = await bankRequest('banks?country=' + encodeURIComponent(country));
      if (!banks.length) return formError(form, 'No banks found for this country.');
      bankForm('start', 'Connect a bank',
        `${selectField('Bank', 'bankChoice', [['', 'Choose your bank'], ...banks.map(item => [item.country + ':' + item.name, country ? item.name : item.name + ' · ' + item.country])], '')}
        <p class="field-hint">You’ll continue to Enable Banking to authorize read-only access.</p>`, 'Continue');
      return;
    }
    if (kind === 'start') {
      const country = values.bankChoice.slice(0, 2);
      const name = values.bankChoice.slice(3);
      const result = await bankRequest('start', { country, name, tripId: activeTrip().id });
      location.assign(result.url);
      return;
    }
    if (kind === 'rules') {
      const merchants = [...new Set(values.merchants.split(/\r?\n/).map(name => name.trim()).filter(Boolean))];
      bank = await bankRequest('rules', { tripId: id, accountKey: values.accountKey, from: values.from, to: values.to, merchants, bookings: bankBookingRules(id) });
      notify('Trip import rules saved.', true);
    } else {
      bank = await bankRequest(kind, kind === 'unlock' ? { code: values.code } : id ? { id } : {});
      if (kind === 'disconnect' || kind === 'unlock') sandbox = { key: '', rows: [], loading: false, error: '' };
      if (kind === 'exclude') {
        sandbox.rows = sandbox.rows.map(row => row.id === id ? { ...row, imported: false, excluded: true } : row);
        notify('Bank expense excluded.', true);
      }
    }
    dialog.close();
    render();
  } catch (error) {
    formError(form, error.message);
  } finally {
    busy = false;
    submit.disabled = false;
  }
}

async function submitSandboxImport(form) {
  const trip = activeTrip();
  if (!trip || busy) return;
  const ids = new FormData(form).getAll('charge');
  if (!ids.length) return formError(form, 'Select at least one charge to add.');
  const submit = form.querySelector('[type=submit]');
  busy = true;
  submit.disabled = true;
  try {
    bank = await bankRequest('sandbox-import', { accountKey: sandbox.key, tripId: trip.id, ids, bookings: bankBookingRules(trip.id) });
    const imported = new Set(bank.expenses.map(row => row.id));
    sandbox.rows = sandbox.rows.map(row => imported.has(row.id) ? { ...row, imported: true } : row);
    render();
    notify('Sandbox expenses added.', true);
  } catch (error) {
    formError(form, error.message);
  } finally {
    busy = false;
    submit.disabled = false;
  }
}

document.addEventListener('submit', async event => {
  const form = event.target;
  if (form.id === 'sandbox-import') {
    event.preventDefault();
    return submitSandboxImport(form);
  }
  if (!dialog.contains(form)) return;
  event.preventDefault();
  if (form.id === 'booking-import-form') return reviewBookingImport(form);
  const values = formValues(form);
  if (form.id === 'bank-form') {
    await submitBankForm(form, values);
  } else if (form.id === 'trip-form') {
    const existing = tripById(form.dataset.id);
    if (!values.title) return formError(form, 'Enter a trip name.');
    if (values.end < values.start) return formError(form, 'The last day must be on or after the first day.');
    const trip = { ...values, id: existing?.id ?? crypto.randomUUID(), sample: existing?.sample ?? false };
    if (await runChange(form, () => saveTrip(db, trip), existing ? 'Trip updated.' : 'Trip created.')) navigate('trip/' + trip.id);
  } else if (form.id === 'budget-form' || form.id === 'expense-form') {
    const amount = parseAmount(values.amount);
    if (!amount || !currencies.includes(values.currency)) return formError(form, 'Enter an amount above zero with up to two decimal places.');
    const cost = { amount, currency: values.currency };
    if (form.id === 'budget-form') {
      if (await runChange(form, () => saveBudget(db, form.dataset.id, cost), 'Budget saved.')) render();
    } else {
      if (!values.title) return formError(form, 'Enter an expense name.');
      const { id, trip: tripId } = form.dataset;
      const expense = { id: id || crypto.randomUUID(), tripId, title: values.title, date: values.date, category: values.category, ...cost };
      if (await runChange(form, () => saveExpense(db, expense), id ? 'Expense updated.' : 'Expense added.')) render();
    }
  } else if (form.id === 'booking-form') {
    const stay = values.type === 'stay';
    const { tripId, type, title, provider, reference, notes } = values;
    if (!title) return formError(form, 'Enter a booking name.');
    const imported = form.dataset.imported === 'true';
    const importReference = imported && stay ? reference.toLowerCase().replace(/[^a-z0-9]/g, '') : '';
    if (importReference && bookings.some(item => item.type === 'stay' && item.reference?.toLowerCase().replace(/[^a-z0-9]/g, '') === importReference)) {
      return formError(form, 'A stay with this booking reference is already in your wallet.');
    }
    if (stay && values.end < values.stayStart) return formError(form, 'Check-out must be on or after check-in.');
    if (!stay && values.arrivalDate && values.arrivalDate < values.transportStart) {
      return formError(form, 'Arrival date must be on or after departure.');
    }
    const amount = parseAmount(values.amount);
    if (values.amount && (amount === null || !currencies.includes(values.currency))) {
      return formError(form, 'Enter an amount paid with up to two decimal places.');
    }
    const previous = bookingById(form.dataset.id)?.payment;
    const previousTripId = bookingById(form.dataset.id)?.tripId;
    const importId = importReference && importReference.length < 65 ? 'bookingcom-' + importReference : '';
    const payment = amount === null ? undefined : { amount, currency: values.currency, date: previous?.date ?? todayDate() };
    const dates = stay
      ? { start: values.stayStart, end: values.end, booked: values.booked, time: values.stayTime, address: values.address }
      : { start: values.transportStart, time: values.transportTime, arrivalDate: values.arrivalDate, arrivalTime: values.arrivalTime, from: values.from, to: values.to };
    const booking = {
      id: form.dataset.id || importId || crypto.randomUUID(), tripId, type, title, provider, reference, notes, ...dates, payment, files: [...draftFiles],
    };
    if (await runChange(form, () => saveBooking(db, booking, Boolean(importId)), form.dataset.id ? 'Booking updated.' : 'Booking added.')) {
      await syncBookingRules([previousTripId, tripId]);
      if (view === 'trip' && selectedId !== tripId) navigate('trip/' + tripId);
      else {
        filter = 'all';
        query = '';
        render();
      }
    }
  } else if (form.id === 'delete-form') {
    const { kind, id } = form.dataset;
    const isTrip = kind === 'trip';
    const previousTripId = bookingById(id)?.tripId;
    const remove = { trip: deleteTrip, booking: deleteBooking, expense: deleteExpense }[kind];
    if (isTrip && bank.protectedTripIds?.includes(id) && !bank.unlocked) {
      return formError(form, 'Unlock bank sync before deleting this trip and its imported expenses.');
    }
    if (await runChange(form, async () => {
      if (isTrip && bank.unlocked && (bank.rules?.some(rule => rule.tripId === id) || bank.expenses?.some(row => row.tripId === id))) {
        await bankRequest('remove-trip', { tripId: id });
      }
      await remove(db, id);
    }, 'Deleted.')) {
      if (isTrip) await refreshBank();
      else if (kind === 'booking') await syncBookingRules([previousTripId]);
      if (isTrip && selectedId === id && view === 'trip') navigate('trips');
      else render();
    }
  }
});

document.addEventListener('click', event => {
  const target = event.target.closest('button, a, summary');
  closeMenus(target?.closest('.menu'));
  if (!target || (!target.dataset.action && !target.dataset.view)) return;
  const { action, view: page, id, file: fileId } = target.dataset;
  if (busy) {
    event.preventDefault();
    return;
  }
  if (page) {
    event.preventDefault();
    if (page === 'documents') documentsTripId = '';
    navigate(page);
    return;
  }
  const menu = target.closest('details.menu');
  if (menu) {
    menu.querySelector('summary').focus();
    menu.open = false;
  }
  const booking = bookingById(id);
  const trip = tripById(id);
  const expense = expenses.find(item => item.id === id);
  const file = booking?.files.find(item => item.id === fileId);
  switch (action) {
    case 'skip-content':
      event.preventDefault();
      main.focus();
      break;
    case 'open-trip':
      navigate('trip/' + id);
      break;
    case 'open-budget':
      navigate('trip/' + selectedId + '/budget');
      break;
    case 'unlock-bank':
      bankForm('unlock', 'Unlock bank sync', field('Local access code', 'code', '', { type: 'password', required: true, focus: true }), 'Unlock');
      break;
    case 'connect-bank':
      showBankConnect();
      break;
    case 'bank-rules':
      if (activeTrip()) bankRulesForm(activeTrip());
      break;
    case 'refresh-sandbox':
      if (sandbox.key && !sandbox.loading) void loadSandboxPreview(sandbox.key, true);
      break;
    case 'sync-bank':
      bankForm('sync', 'Check bank sync', '<p>Wayfarer checks for settled charges every six hours while the local server is running.</p>', 'Check now');
      break;
    case 'disconnect-bank':
      bankForm('disconnect', 'Disconnect bank?', '<p>Wayfarer will stop checking this account. Previously imported expenses stay in your trip budgets.</p>', 'Disconnect');
      break;
    case 'exclude-bank':
      bankForm('exclude', 'Exclude bank expense?', '<p>This charge will be removed from the budget and skipped in future imports.</p>', 'Exclude expense', id);
      break;
    case 'set-budget':
      if (activeTrip()) budgetForm(activeTrip());
      break;
    case 'new-expense':
      if (activeTrip()) expenseForm(activeTrip());
      break;
    case 'edit-expense':
      if (expense) expenseForm(tripById(expense.tripId), expense);
      break;
    case 'delete-expense':
      if (expense) confirmRemoval(expense, 'expense');
      break;
    case 'new-trip':
      if (db) tripForm();
      break;
    case 'export-wallet':
      exportWallet().catch(() => notify('The wallet could not be exported.'));
      break;
    case 'new-booking':
      if (db) bookingForm();
      break;
    case 'import-booking':
      bookingImportForm();
      break;
    case 'open-reservation': {
      const form = target.form;
      try {
        window.open(parseBookingLink(form.elements.reservationLink.value.trim()).href, '_blank', 'noopener,noreferrer');
      } catch (error) {
        formError(form, error.message);
      }
      break;
    }
    case 'edit-trip':
      if (trip) tripForm(trip);
      break;
    case 'edit-booking':
      if (booking) bookingForm(booking);
      break;
    case 'view-booking':
      if (booking) details(booking);
      break;
    case 'open-file':
      if (file) previewFile(booking, file);
      break;
    case 'download-file':
      if (file) downloadFile(file);
      break;
    case 'delete-trip':
      if (trip) confirmRemoval(trip, 'trip');
      break;
    case 'delete-booking':
      if (booking) confirmRemoval(booking, 'booking');
      break;
    case 'trip-documents':
      documentsTripId = id;
      navigate('documents');
      break;
    case 'filter':
      filter = target.dataset.filter;
      for (const button of main.querySelectorAll('.filter')) {
        button.setAttribute('aria-pressed', String(button.dataset.filter === filter));
      }
      renderResults();
      break;
    case 'remove-draft':
      draftFiles = draftFiles.filter(item => item.id !== fileId);
      renderDraftFiles();
      dialog.querySelector('#file-picker').focus();
      break;
    case 'close-dialog':
      dialog.close();
      break;
    case 'toggle-nav': {
      const open = !sidebar.classList.contains('open');
      sidebar.classList.toggle('open', open);
      navToggle.setAttribute('aria-expanded', String(open));
      document.querySelector('.nav-scrim').hidden = !open;
      if (open) sidebar.querySelector('.nav-link').focus();
      break;
    }
    case 'close-nav':
      closeNavigation(true);
      break;
  }
});

document.addEventListener('input', event => {
  if (event.target.id !== 'search') return;
  query = event.target.value;
  renderResults();
});

document.addEventListener('change', event => {
  const input = event.target;
  if (input.name === 'preview-account') {
    void loadSandboxPreview(input.value);
  } else if (input.id === 'documents-trip') {
    documentsTripId = input.value;
    renderResults();
  } else if (input.id === 'wallet-picker' && input.files[0]) {
    const file = input.files[0];
    input.value = '';
    file.text().then(text => restoreWallet(db, decodeWallet(text))).then(refresh).then(() => {
      render();
      notify('Wallet imported.', true);
    }).catch(() => notify('The file could not be imported. Choose a Wayfarer wallet export.'));
  } else if (input.form?.id === 'booking-form' && input.name === 'type') {
    syncCategory();
  } else if (input.form?.id === 'booking-form' && input.name === 'tripId' && !input.form.elements.amount.value) {
    input.form.elements.currency.value = budgetCurrency(tripById(input.value));
  } else if (input.id === 'file-picker') {
    for (const file of input.files) {
      draftFiles.push({ id: crypto.randomUUID(), name: file.name, type: file.type, blob: file });
    }
    input.value = '';
    renderDraftFiles();
  }
});

dialog.addEventListener('cancel', event => {
  if (busy) event.preventDefault();
});
dialog.addEventListener('close', () => {
  if (!dialog.open) {
    releasePreview();
    dialogContent.replaceChildren();
    draftFiles = [];
  }
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || dialog.open) return;
  const openMenu = document.querySelector('details.menu[open]');
  if (openMenu) {
    openMenu.querySelector('summary').focus();
    closeMenus();
  } else {
    closeNavigation(true);
  }
});

for (const element of document.querySelectorAll('[data-icon]')) element.innerHTML = icon(element.dataset.icon);

try {
  db = await openWallet();
  await refresh();
  await refreshBank();
  if (!location.hash) {
    const initial = trips.find(trip => !trip.sample) ?? trips[0];
    history.replaceState(null, '', initial ? '#trip/' + initial.id : '#trips');
  }
  updateRoute();
  if (localBankApp) {
    setInterval(() => refreshBank(true), 30000);
    const result = new URL(location.href).searchParams.get('bank');
    if (result) {
      const messages = { connected: bank.environment === 'SANDBOX' ? 'Sandbox connected. Select charges to add to your trip.' : 'Bank connected. Set import rules for this trip.', cancelled: 'Bank connection cancelled.', failed: 'Bank connection could not be completed.' };
      if (messages[result]) notify(messages[result], result === 'connected');
      history.replaceState(null, '', location.pathname + location.hash);
    }
  }
  window.addEventListener('hashchange', () => {
    updateRoute();
    window.scrollTo(0, 0);
    main.focus({ preventScroll: true });
  });
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch(() => {});
  }
} catch {
  document.querySelector('#top-action').hidden = true;
  main.innerHTML = emptyState('shield', 'Storage is unavailable', 'Allow this browser to store site data, then reload to open your travel wallet.');
}
