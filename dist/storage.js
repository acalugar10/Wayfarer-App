const name = 'wayfarer-v1';

const sampleTrip = {
  id: 'example-amalfi', title: 'Amalfi Coast Escape', location: 'Amalfi Coast, Italy',
  start: '2027-06-12', end: '2027-06-19', sample: true,
};

const exampleFile = (name, path) => ({ id: path, name, type: 'application/pdf', path });

const sampleBookings = [
  {
    id: 'example-flight', tripId: sampleTrip.id, type: 'plane', title: 'Flight to Naples',
    provider: 'ITA Airways · AZ 1267', from: 'Rome Fiumicino (FCO)', to: 'Naples (NAP)',
    start: '2027-06-12', time: '10:15', arrivalTime: '11:10', reference: 'WF6V2K',
    notes: 'Example booking for the sample trip.',
    files: [exampleFile('Flight confirmation.pdf', 'sample-flight.pdf')],
  },
  {
    id: 'example-stay', tripId: sampleTrip.id, type: 'stay', title: 'Villa La Terrazza',
    provider: 'Apartment · Positano', address: 'Via Cristoforo Colombo, Positano, Italy',
    start: '2027-06-12', end: '2027-06-16', booked: '2026-11-18', time: '15:00',
    reference: 'WF-2084', notes: 'Example booking for the sample trip.',
    files: [exampleFile('Stay confirmation.pdf', 'sample-stay.pdf')],
  },
  {
    id: 'example-train', tripId: sampleTrip.id, type: 'train', title: 'Train to Salerno',
    provider: 'Trenitalia · Regionale 5213', from: 'Vietri sul Mare', to: 'Salerno',
    start: '2027-06-16', time: '09:30', arrivalTime: '09:40', reference: 'WF3R72',
    notes: 'Example booking for the sample trip.',
    files: [exampleFile('Train ticket.pdf', 'sample-train.pdf')],
  },
  {
    id: 'example-bus', tripId: sampleTrip.id, type: 'bus', title: 'Bus to Naples Airport',
    provider: 'Airport shuttle', from: 'Salerno', to: 'Naples Airport',
    start: '2027-06-19', time: '13:00', arrivalTime: '14:30', reference: 'WF-0651',
    notes: 'Example booking for the sample trip.',
    files: [],
  },
];

export function openWallet() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      const trips = db.createObjectStore('trips', { keyPath: 'id' });
      const bookings = db.createObjectStore('bookings', { keyPath: 'id' });
      bookings.createIndex('byTrip', 'tripId');
      trips.add(sampleTrip);
      for (const booking of sampleBookings) bookings.add(booking);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('The wallet is open in another tab.'));
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}

export function readWallet(db) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['trips', 'bookings'], 'readonly');
    const trips = tx.objectStore('trips').getAll();
    const bookings = tx.objectStore('bookings').getAll();
    tx.oncomplete = () => resolve({ trips: trips.result, bookings: bookings.result });
    tx.onabort = () => reject(tx.error);
  });
}

export function saveTrip(db, trip) {
  return change(db, ['trips'], tx => tx.objectStore('trips').put(trip));
}

export function saveBooking(db, booking) {
  return change(db, ['trips', 'bookings'], tx => {
    const parent = tx.objectStore('trips').get(booking.tripId);
    parent.onsuccess = () => {
      if (parent.result) tx.objectStore('bookings').put(booking);
      else tx.abort();
    };
  });
}

export function deleteBooking(db, id) {
  return change(db, ['bookings'], tx => tx.objectStore('bookings').delete(id));
}

export function deleteTrip(db, id) {
  return change(db, ['trips', 'bookings'], tx => {
    tx.objectStore('trips').delete(id);
    const bookings = tx.objectStore('bookings');
    const cursor = bookings.index('byTrip').openKeyCursor(IDBKeyRange.only(id));
    cursor.onsuccess = () => {
      const entry = cursor.result;
      if (!entry) return;
      bookings.delete(entry.primaryKey);
      entry.continue();
    };
  });
}

function change(db, stores, operation) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, 'readwrite');
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error ?? new Error('The booking could not be saved.'));
    operation(tx);
  });
}
