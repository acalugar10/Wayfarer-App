import { icon } from './icons.js';
import { drawLocationIllustration } from './location-art.js';
import { openWallet, readWallet, saveTrip, saveBooking, deleteBooking, deleteTrip } from './storage.js';

const types = {
  plane: { label: 'Flight', icon: 'plane', action: 'View ticket' },
  train: { label: 'Train', icon: 'train', action: 'View ticket' },
  bus: { label: 'Bus', icon: 'bus', action: 'View ticket' },
  stay: { label: 'Stay', icon: 'home', action: 'View booking' },
};

const main = document.querySelector('#main');
const sidebar = document.querySelector('#sidebar');
const navToggle = document.querySelector('.mobile-menu');
const dialog = document.querySelector('#dialog');
const dialogContent = document.querySelector('#dialog-content');
const toast = document.querySelector('#toast');

let db;
let trips = [];
let bookings = [];
let view = 'trips';
let selectedId;
let filter = 'all';
let query = '';
let documentsTripId = '';
let previewUrl;
let toastTimer;
let draftFiles = [];
let busy = false;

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
  const date = new Date();
  const today = [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map(value => String(value).padStart(2, '0')).join('-');
  if (trip.end < today) return 'Past trip';
  if (trip.start > today) return 'Upcoming trip';
  return 'In progress';
}

function mapLink(address) {
  return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(address);
}

function activeTrip() {
  return view === 'trip' ? tripById(selectedId) : undefined;
}

function updateRoute() {
  const hash = location.hash.slice(1);
  if (hash.startsWith('trip/') && tripById(hash.slice(5))) {
    view = 'trip';
    selectedId = hash.slice(5);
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
  document.querySelector('#crumb').innerHTML = trip
    ? `<button class="crumb-link" type="button" data-view="trips">My trips</button>${icon('chevron')}<span>${escape(trip.title)}</span>`
    : `<span>${pageTitle[view]}</span>`;
  document.title = `${trip?.title ?? pageTitle[view]} — Wayfarer`;
  const top = document.querySelector('#top-action');
  const addTrip = view === 'trips' || !trips.length;
  top.dataset.action = addTrip ? 'new-trip' : 'new-booking';
  top.innerHTML = icon('plus') + `<span>${addTrip ? 'New trip' : 'Add booking'}</span>`;

  if (trip) {
    main.innerHTML = tripHtml(trip);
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
    </div>`;
}

function stat(name, shade, count, label) {
  return `<div class="stat">${tile(name, shade)}<div><p class="stat-value">${count}</p><p class="stat-label">${label}</p></div></div>`;
}

function filters() {
  return `<div class="filters" role="group" aria-label="Booking type">${[
    ['all', 'All'], ['transport', 'Transport'], ['stay', 'Stays'],
  ].map(([value, title]) => `<button class="filter" type="button" data-action="filter" data-filter="${value}" aria-pressed="${filter === value}">${title}</button>`).join('')}</div>`;
}

function actionMenu(kind, id, extra = '') {
  return `<details class="menu ${extra}">
    <summary class="icon-button" aria-label="${kind === 'trip' ? 'Trip' : 'Booking'} options">${icon('dots')}</summary>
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
  return `<div class="page-heading"><h1>My trips</h1><p>Choose a trip to see its itinerary, stays, and tickets.</p></div>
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
  const { type = 'text', required = false, focus = false, wide = false, placeholder = '', maxLength = 180 } = options;
  return `<label class="field ${wide ? 'wide' : ''}">${label}
    <input type="${type}" name="${name}" value="${escape(value)}" placeholder="${escape(placeholder)}" ${required ? 'required' : ''} ${focus ? 'data-focus' : ''}
      ${type === 'text' ? `maxlength="${maxLength}"` : ''} ${type === 'date' ? 'min="0001-01-01" max="9999-12-31"' : ''}>
  </label>`;
}

function selectField(label, name, options, value) {
  return `<label class="field">${label}<span class="select-wrap">
    <select name="${name}" required>${options.map(([opt, text]) => `<option value="${escape(opt)}" ${opt === value ? 'selected' : ''}>${escape(text)}</option>`).join('')}</select>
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

function bookingForm(booking) {
  if (!trips.length) {
    notify('Create a trip to start adding bookings.');
    tripForm();
    return;
  }
  draftFiles = [...(booking?.files ?? [])];
  showDialog(booking ? 'Edit booking' : 'Add booking', `<form id="booking-form" data-id="${escape(booking?.id)}">
    <div class="dialog-body">
      <div class="form-grid">
        ${selectField('Trip', 'tripId', trips.map(trip => [trip.id, trip.title]), booking?.tripId ?? activeTrip()?.id ?? trips[0].id)}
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
    ${formFooter(booking ? 'Save changes' : 'Save booking')}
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
  items.push(['Provider', booking.provider], ['Booking reference', booking.reference], ['Trip', tripById(booking.tripId)?.title]);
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
  const isTrip = kind === 'trip';
  showDialog(isTrip ? 'Delete trip?' : 'Delete booking?', `<form id="delete-form" data-id="${escape(item.id)}" data-kind="${kind}">
    <div class="dialog-body">
      <p>Delete <strong>${escape(item.title)}</strong> and ${isTrip ? 'its bookings and attachments' : 'its attachments'} from this browser?</p>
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

document.addEventListener('submit', async event => {
  const form = event.target;
  if (!dialog.contains(form)) return;
  event.preventDefault();
  const values = formValues(form);
  if (form.id === 'trip-form') {
    const existing = tripById(form.dataset.id);
    if (!values.title) return formError(form, 'Enter a trip name.');
    if (values.end < values.start) return formError(form, 'The last day must be on or after the first day.');
    const trip = { ...existing, ...values, id: existing?.id ?? crypto.randomUUID(), sample: existing?.sample ?? false };
    if (await runChange(form, () => saveTrip(db, trip), existing ? 'Trip updated.' : 'Trip created.')) navigate('trip/' + trip.id);
  } else if (form.id === 'booking-form') {
    const stay = values.type === 'stay';
    const { tripId, type, title, provider, reference, notes } = values;
    if (!title) return formError(form, 'Enter a booking name.');
    if (stay && values.end < values.stayStart) return formError(form, 'Check-out must be on or after check-in.');
    if (!stay && values.arrivalDate && values.arrivalDate < values.transportStart) {
      return formError(form, 'Arrival date must be on or after departure.');
    }
    const dates = stay
      ? { start: values.stayStart, end: values.end, booked: values.booked, time: values.stayTime, address: values.address }
      : { start: values.transportStart, time: values.transportTime, arrivalDate: values.arrivalDate, arrivalTime: values.arrivalTime, from: values.from, to: values.to };
    const booking = {
      id: form.dataset.id || crypto.randomUUID(), tripId, type, title, provider, reference, notes, ...dates, files: [...draftFiles],
    };
    if (await runChange(form, () => saveBooking(db, booking), form.dataset.id ? 'Booking updated.' : 'Booking added.')) {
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
    if (await runChange(form, () => (isTrip ? deleteTrip(db, id) : deleteBooking(db, id)), isTrip ? 'Trip deleted.' : 'Booking deleted.')) {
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
  const file = booking?.files.find(item => item.id === fileId);
  switch (action) {
    case 'skip-content':
      event.preventDefault();
      main.focus();
      break;
    case 'open-trip':
      navigate('trip/' + id);
      break;
    case 'new-trip':
      if (db) tripForm();
      break;
    case 'new-booking':
      if (db) bookingForm();
      break;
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
  if (input.id === 'documents-trip') {
    documentsTripId = input.value;
    renderResults();
  } else if (input.form?.id === 'booking-form' && input.name === 'type') {
    syncCategory();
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
  if (!location.hash) {
    const initial = trips.find(trip => !trip.sample) ?? trips[0];
    history.replaceState(null, '', initial ? '#trip/' + initial.id : '#trips');
  }
  updateRoute();
  window.addEventListener('hashchange', () => {
    updateRoute();
    window.scrollTo(0, 0);
    main.focus({ preventScroll: true });
  });
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
} catch {
  document.querySelector('#top-action').hidden = true;
  main.innerHTML = emptyState('shield', 'Storage is unavailable', 'Allow this browser to store site data, then reload to open your travel wallet.');
}
