import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { createReadStream, mkdirSync } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const projectDirectory = path.dirname(fileURLToPath(import.meta.url));
const publicDirectory = path.join(projectDirectory, 'public');
const databasePath = process.env.DATABASE_PATH || path.join(projectDirectory, 'data', 'bookings.sqlite');
const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT ?? 3000);
const slotInterval = 30;
const allowedDurations = new Set([15, 30, 45, 60]);
const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const ownerSessionLifetime = 8 * 60 * 60;
const ownerCookieName = 'gerga_owner_session';
const ownerTokenPattern = /^[0-9a-f]{64}$/;
const ownerUsernamePattern = /^[a-z0-9._-]{1,64}$/;
const ownerLoginWindow = 60 * 1000;
const ownerLoginAttemptLimit = 5;
const passwordHashLength = 32;
const passwordHashOptions = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const derivePasswordHash = promisify(scrypt);
const ownerOrigin = process.env.OWNER_ORIGIN ? new URL(process.env.OWNER_ORIGIN) : null;
if (ownerOrigin && (ownerOrigin.protocol !== 'https:' || ownerOrigin.href !== `${ownerOrigin.origin}/`)) {
  throw new Error('OWNER_ORIGIN mora biti HTTPS adresa bez putanje, parametara ili korisničkih podataka.');
}

const services = [
  { id: 'fade', name: 'Fade šišanje', description: 'Postepen prelaz sa precizno definisanim konturama.', duration: 30, price: 1500 },
  { id: 'scissors', name: 'Klasično šišanje', description: 'Šišanje makazama i oblikovanje prema tvojoj kosi.', duration: 40, price: 1800 },
  { id: 'combo', name: 'Šišanje i brada', description: 'Šišanje i sređivanje brade u jednom terminu.', duration: 50, price: 2300 }
];
const servicesById = new Map(services.map(service => [service.id, service]));
const hours = [
  { days: 'Ponedeljak–petak', opens: '10:00', closes: '20:00' },
  { days: 'Subota', opens: '10:00', closes: '16:00' },
  { days: 'Nedelja', opens: null, closes: null }
];

if (databasePath !== ':memory:') {
  mkdirSync(path.dirname(databasePath), { recursive: true });
}
const database = new DatabaseSync(databasePath);
database.exec(`
  PRAGMA busy_timeout = 5000;
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS bookings (
    reference TEXT PRIMARY KEY,
    service TEXT NOT NULL,
    date TEXT NOT NULL,
    starts_at INTEGER NOT NULL,
    ends_at INTEGER NOT NULL CHECK (ends_at > starts_at),
    name TEXT NOT NULL,
    phone TEXT NOT NULL,
    UNIQUE (date, starts_at)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS owner_credentials (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    username TEXT NOT NULL,
    password_salt BLOB NOT NULL,
    password_hash BLOB NOT NULL,
    login_window_start INTEGER NOT NULL DEFAULT 0,
    login_attempts INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE TABLE IF NOT EXISTS owner_sessions (
    digest TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS schedule_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    duration INTEGER CHECK (duration IN (15, 30, 45, 60))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS schedule_days (
    date TEXT PRIMARY KEY,
    closed INTEGER NOT NULL CHECK (closed IN (0, 1)),
    opens TEXT,
    closes TEXT,
    duration INTEGER CHECK (duration IN (15, 30, 45, 60)),
    CHECK (
      (closed = 1 AND opens IS NULL AND closes IS NULL) OR
      (closed = 0 AND opens IS NOT NULL AND closes IS NOT NULL AND opens < closes)
    )
  ) STRICT;
  CREATE TABLE IF NOT EXISTS cancelled_bookings (
    reference TEXT PRIMARY KEY,
    service TEXT NOT NULL,
    date TEXT NOT NULL,
    starts_at INTEGER NOT NULL,
    ends_at INTEGER NOT NULL,
    cancelled_at INTEGER NOT NULL
  ) STRICT;
`);
const bookingsForDate = database.prepare('SELECT starts_at, ends_at FROM bookings WHERE date = ?');
const saveBooking = database.prepare(`
  INSERT INTO bookings (reference, service, date, starts_at, ends_at, name, phone)
  VALUES (?, ?, ?, ?, ?, ?, ?)
`);
const ownerBookingsForDay = database.prepare(`
  SELECT reference, date, starts_at, ends_at, service, name, phone
  FROM bookings WHERE date = ?
  ORDER BY starts_at
`);
const upcomingBookings = database.prepare(`
  SELECT reference, date, starts_at, ends_at, service, name, phone
  FROM bookings
  WHERE date > ? OR (date = ? AND starts_at >= ?)
  ORDER BY date, starts_at
`);
const findOwnerCredential = database.prepare('SELECT * FROM owner_credentials WHERE id = 1');
const saveOwnerCredential = database.prepare(`
  INSERT INTO owner_credentials (id, username, password_salt, password_hash) VALUES (1, ?, ?, ?)
  ON CONFLICT (id) DO UPDATE SET username = excluded.username, password_salt = excluded.password_salt,
    password_hash = excluded.password_hash, login_window_start = 0, login_attempts = 0
`);
const saveOwnerLoginWindow = database.prepare(`
  UPDATE owner_credentials SET login_window_start = ?, login_attempts = ? WHERE id = 1
`);
const saveOwnerSession = database.prepare('INSERT INTO owner_sessions (digest, expires_at) VALUES (?, ?)');
const pruneOwnerSessions = database.prepare('DELETE FROM owner_sessions WHERE expires_at <= ?');
const findOwnerSession = database.prepare('SELECT 1 FROM owner_sessions WHERE digest = ? AND expires_at > ?');
const revokeOwnerSession = database.prepare('DELETE FROM owner_sessions WHERE digest = ?');
const findLegacyOwnerAccessTable = database.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'owner_access'");
const defaultScheduleDuration = database.prepare('SELECT duration FROM schedule_settings WHERE id = 1');
const saveScheduleDuration = database.prepare(`
  INSERT INTO schedule_settings (id, duration) VALUES (1, ?)
  ON CONFLICT (id) DO UPDATE SET duration = excluded.duration
`);
const dayOverride = database.prepare('SELECT closed, opens, closes, duration FROM schedule_days WHERE date = ?');
const saveDayOverride = database.prepare(`
  INSERT INTO schedule_days (date, closed, opens, closes, duration) VALUES (?, ?, ?, ?, ?)
  ON CONFLICT (date) DO UPDATE SET closed = excluded.closed, opens = excluded.opens,
    closes = excluded.closes, duration = excluded.duration
`);
const deleteDayOverride = database.prepare('DELETE FROM schedule_days WHERE date = ?');
const deleteBooking = database.prepare(`
  DELETE FROM bookings WHERE reference = ? AND (date > ? OR (date = ? AND starts_at >= ?))
  RETURNING reference, service, date, starts_at, ends_at
`);
const activeBooking = database.prepare('SELECT 1 FROM bookings WHERE reference = ?');
const cancelledBooking = database.prepare('SELECT 1 FROM cancelled_bookings WHERE reference = ?');
const archiveCancellation = database.prepare(`
  INSERT INTO cancelled_bookings (reference, service, date, starts_at, ends_at, cancelled_at)
  VALUES (?, ?, ?, ?, ?, ?)
`);

const salonClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Belgrade',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23'
});

function minutesFromTime(time) {
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
}

function formatTime(minutes) {
  return [Math.floor(minutes / 60), minutes % 60].map(value => String(value).padStart(2, '0')).join(':');
}

function bookingWindow() {
  const now = Object.fromEntries(salonClock.formatToParts().map(({ type, value }) => [type, value]));
  const today = `${now.year}-${now.month}-${now.day}`;
  const end = new Date(`${today}T00:00:00.000Z`);
  end.setUTCDate(end.getUTCDate() + 29);
  return { today, lastDate: end.toISOString().slice(0, 10), currentMinute: minutesFromTime(`${now.hour}:${now.minute}`) };
}

function parseDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const calendarDate = new Date(`${date}T00:00:00.000Z`);
  return Number.isFinite(calendarDate.getTime()) && calendarDate.toISOString().slice(0, 10) === date ? calendarDate : null;
}

function validateBookingDate(date, window) {
  if (typeof date !== 'string' || date < window.today || date > window.lastDate) {
    throw new HttpError(400, 'Izaberi datum u ponuđenom periodu.');
  }
  const calendarDate = parseDate(date);
  if (!calendarDate) throw new HttpError(400, 'Izaberi važeći datum.');
  return calendarDate;
}

function scheduleDuration() {
  return defaultScheduleDuration.get()?.duration ?? null;
}

function hoursForDay(date, calendarDate) {
  const stored = dayOverride.get(date);
  if (stored) return { ...stored, closed: Boolean(stored.closed), custom: true };
  const weekday = calendarDate.getUTCDay();
  const schedule = weekday === 0 ? hours[2] : weekday === 6 ? hours[1] : hours[0];
  return { closed: schedule.opens === null, opens: schedule.opens, closes: schedule.closes, duration: null, custom: false };
}

function bookingSchedule(date, service, window, defaultDuration) {
  const day = hoursForDay(date, validateBookingDate(date, window));
  const fixedDuration = day.duration ?? defaultDuration;
  return {
    closed: day.closed,
    duration: fixedDuration ?? service.duration,
    interval: fixedDuration ?? slotInterval,
    opening: day.closed ? null : minutesFromTime(day.opens),
    closing: day.closed ? null : minutesFromTime(day.closes)
  };
}

function overlapsBooking(bookings, start, end) {
  return bookings.some(booking => booking.starts_at < end && start < booking.ends_at);
}

function getService(id) {
  const service = servicesById.get(id);
  if (!service) throw new HttpError(400, 'Izaberi jednu od ponuđenih usluga.');
  return service;
}

function availability(date, service, window, defaultDuration) {
  const { closed, duration, interval, opening, closing } = bookingSchedule(date, service, window, defaultDuration);
  const slots = [];
  if (!closed) {
    const bookings = bookingsForDate.all(date);
    for (let start = opening; start + duration <= closing; start += interval) {
      const upcoming = date !== window.today || start > window.currentMinute;
      slots.push({ time: formatTime(start), available: upcoming && !overlapsBooking(bookings, start, start + duration) });
    }
  }
  return { slots, duration, closed };
}

function suggestedDate(service, window, defaultDuration) {
  const day = new Date(`${window.today}T00:00:00.000Z`);
  for (let date = window.today; date <= window.lastDate; date = day.toISOString().slice(0, 10)) {
    if (availability(date, service, window, defaultDuration).slots.some(slot => slot.available)) return date;
    day.setUTCDate(day.getUTCDate() + 1);
  }
  return window.today;
}

function book(payload) {
  const { service: serviceId, date, time, duration: expectedDuration } = payload;
  const service = getService(serviceId);
  if (typeof time !== 'string' || !timePattern.test(time)) {
    throw new HttpError(400, 'Izaberi vreme termina.');
  }
  if (expectedDuration !== undefined && (!Number.isInteger(expectedDuration) || expectedDuration <= 0)) {
    throw new HttpError(400, 'Trajanje termina nije važeće.');
  }
  const start = minutesFromTime(time);

  const rawName = typeof payload.name === 'string' ? payload.name : '';
  const name = rawName.trim().replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 80 || !/\p{L}/u.test(name) || /[\u0000-\u001F\u007F]/.test(rawName)) {
    throw new HttpError(400, 'Unesi ime od 2 do 80 znakova.');
  }
  const phone = typeof payload.phone === 'string' ? payload.phone.trim() : '';
  const digits = phone.replace(/\D/g, '');
  if (phone.length > 35 || !/^\+?[0-9(). -]+$/.test(phone) || digits.length < 7 || digits.length > 15) {
    throw new HttpError(400, 'Unesi važeći broj telefona sa 7 do 15 cifara.');
  }

  return transaction('BEGIN IMMEDIATE', () => {
    const window = bookingWindow();
    const schedule = bookingSchedule(date, service, window, scheduleDuration());
    const end = start + schedule.duration;
    if (expectedDuration !== undefined && expectedDuration !== schedule.duration) {
      throw new HttpError(409, 'Trajanje termina je promenjeno. Izaberi termin iz osvežene ponude.');
    }
    if (schedule.closed || start < schedule.opening || end > schedule.closing || (start - schedule.opening) % schedule.interval !== 0) {
      throw new HttpError(expectedDuration === undefined ? 400 : 409, 'Izaberi jedan od ponuđenih termina.');
    }
    if (date === window.today && start <= window.currentMinute) {
      throw new HttpError(409, 'Ovaj termin je prošao. Izaberi drugi termin.');
    }
    if (overlapsBooking(bookingsForDate.all(date), start, end)) {
      throw new HttpError(409, 'Ovaj termin je upravo zauzet. Izaberi drugi termin.');
    }
    const reference = `GC-${randomBytes(6).toString('hex').toUpperCase()}`;
    saveBooking.run(reference, service.id, date, start, end, name, phone);
    return { reference, service: service.id, date, time, endTime: formatTime(end), duration: schedule.duration };
  });
}

function transaction(begin, operation) {
  database.exec(begin);
  try {
    const value = operation();
    database.exec('COMMIT');
    return value;
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

class HttpError extends Error {
  constructor(status, message, retryAfter) {
    super(message);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

function accessDigest(token) {
  return createHash('sha256').update(token).digest('hex');
}

function normalizeOwnerUsername(username) {
  return typeof username === 'string' ? username.trim().toLowerCase() : '';
}

function isValidOwnerPassword(password) {
  return typeof password === 'string' && password.length >= 6 && password.length <= 128;
}

async function setOwnerCredentials() {
  if (databasePath === ':memory:') {
    throw new Error('Za podešavanje naloga potrebna je trajna SQLite baza.');
  }
  const username = normalizeOwnerUsername(process.env.OWNER_USERNAME);
  const password = process.env.OWNER_PASSWORD;
  if (!ownerUsernamePattern.test(username) || !isValidOwnerPassword(password)) {
    throw new Error('Podesi OWNER_USERNAME (1–64 slova, cifara ili znakova . _ -) i OWNER_PASSWORD (6–128 znakova).');
  }
  const salt = randomBytes(32);
  const hash = await derivePasswordHash(password, salt, passwordHashLength, passwordHashOptions);
  transaction('BEGIN IMMEDIATE', () => {
    saveOwnerCredential.run(username, salt, hash);
    database.exec('DELETE FROM owner_sessions');
    if (findLegacyOwnerAccessTable.get()) database.exec('DELETE FROM owner_access');
  });
}

function ownerCookieToken(request) {
  const cookie = request.headers.cookie?.split(';')
    .map(part => part.trim())
    .find(part => part.startsWith(`${ownerCookieName}=`));
  const token = cookie?.slice(ownerCookieName.length + 1);
  return token && ownerTokenPattern.test(token) ? token : null;
}

function setOwnerCookie(response, token, maxAge) {
  response.setHeader('Set-Cookie', `${ownerCookieName}=${token}; Max-Age=${maxAge}; Path=/api/owner; HttpOnly; SameSite=Strict${ownerOrigin ? '; Secure' : ''}`);
}

function checkOwnerRequest(request) {
  const origin = request.headers.origin;
  if (ownerOrigin) {
    if (origin && origin !== ownerOrigin.origin) throw new HttpError(403, 'Ovaj zahtev nije dozvoljen.');
    return;
  }

  const localAddress = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress);
  const localHost = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i.test(request.headers.host ?? '');
  if (!localAddress || !localHost) throw new HttpError(403, 'Pristup vlasnika je dostupan lokalno.');
  if (origin && origin !== `http://${request.headers.host}`) throw new HttpError(403, 'Ovaj zahtev nije dozvoljen.');
}

function reserveOwnerLoginAttempt() {
  return transaction('BEGIN IMMEDIATE', () => {
    const credential = findOwnerCredential.get();
    if (!credential) throw new HttpError(503, 'Nalog vlasnika još nije podešen.');
    const now = Date.now();
    const timeRemaining = credential.login_window_start + ownerLoginWindow - now;
    if (timeRemaining > 0 && credential.login_attempts >= ownerLoginAttemptLimit) {
      throw new HttpError(429, 'Previše pokušaja prijave. Sačekaj minut pa pokušaj ponovo.', Math.ceil(timeRemaining / 1000));
    }
    if (timeRemaining > 0) {
      saveOwnerLoginWindow.run(credential.login_window_start, credential.login_attempts + 1);
    } else {
      saveOwnerLoginWindow.run(now, 1);
    }
    return credential;
  });
}

async function startOwnerSession({ username, password }, existingToken) {
  const invalidCredentials = 'Korisničko ime ili lozinka nisu ispravni.';
  const credential = reserveOwnerLoginAttempt();
  if (!isValidOwnerPassword(password)) throw new HttpError(401, invalidCredentials);
  const hash = await derivePasswordHash(password, credential.password_salt, passwordHashLength, passwordHashOptions);
  if (!timingSafeEqual(hash, credential.password_hash) || normalizeOwnerUsername(username) !== credential.username) {
    throw new HttpError(401, invalidCredentials);
  }
  const sessionToken = randomBytes(32).toString('hex');
  return transaction('BEGIN IMMEDIATE', () => {
    const currentCredential = findOwnerCredential.get();
    if (!currentCredential || !timingSafeEqual(currentCredential.password_salt, credential.password_salt)) {
      throw new HttpError(401, invalidCredentials);
    }
    const now = Date.now();
    saveOwnerLoginWindow.run(0, 0);
    pruneOwnerSessions.run(now);
    if (existingToken) revokeOwnerSession.run(accessDigest(existingToken));
    saveOwnerSession.run(accessDigest(sessionToken), now + ownerSessionLifetime * 1000);
    return sessionToken;
  });
}

function requireOwner(token) {
  if (!token || !findOwnerSession.get(accessDigest(token), Date.now())) {
    throw new HttpError(401, 'Za pristup rasporedu potrebna je prijava vlasnika.');
  }
}

function ownerSchedule(searchParams) {
  const view = searchParams.get('view') ?? 'upcoming';
  const { today, currentMinute } = bookingWindow();
  let rows;
  if (view === 'today') {
    rows = ownerBookingsForDay.all(today);
  } else if (view === 'upcoming') {
    rows = upcomingBookings.all(today, today, currentMinute);
  } else if (view === 'date') {
    const date = searchParams.get('date');
    if (!parseDate(date)) throw new HttpError(400, 'Izaberi važeći datum.');
    rows = ownerBookingsForDay.all(date);
  } else {
    throw new HttpError(400, 'Izaberi ponuđeni prikaz rasporeda.');
  }
  return {
    today,
    bookings: rows.map(row => ({
      reference: row.reference,
      service: servicesById.get(row.service)?.name ?? row.service,
      date: row.date,
      time: formatTime(row.starts_at),
      endTime: formatTime(row.ends_at),
      name: row.name,
      phone: row.phone,
      cancellable: row.date > today || (row.date === today && row.starts_at >= currentMinute)
    }))
  };
}

function ownerSettings(date) {
  const { today } = bookingWindow();
  const selectedDate = date ?? today;
  const calendarDate = parseDate(selectedDate);
  if (!calendarDate) throw new HttpError(400, 'Izaberi važeći datum.');
  return {
    today,
    date: selectedDate,
    duration: scheduleDuration(),
    day: hoursForDay(selectedDate, calendarDate)
  };
}

function validateDuration(duration) {
  if (duration !== null && !allowedDurations.has(duration)) {
    throw new HttpError(400, 'Izaberi trajanje od 15, 30, 45 ili 60 minuta.');
  }
  return duration;
}

function validateOwnerDate(date) {
  if (!parseDate(date) || date < bookingWindow().today) {
    throw new HttpError(400, 'Izaberi današnji ili budući datum.');
  }
}

function changeOwnerDay(date, payload) {
  const { closed, opens, closes, duration } = payload;
  validateOwnerDate(date);
  validateDuration(duration);
  if (typeof closed !== 'boolean') throw new HttpError(400, 'Izaberi da li je salon otvoren ili zatvoren.');
  if (!closed && (typeof opens !== 'string' || !timePattern.test(opens) ||
    typeof closes !== 'string' || !timePattern.test(closes) || opens >= closes)) {
    throw new HttpError(400, 'Unesi radno vreme tako da otvaranje bude pre zatvaranja.');
  }
  saveDayOverride.run(date, Number(closed), closed ? null : opens, closed ? null : closes, duration);
}

function cancelOwnerBooking(reference) {
  const { today, currentMinute } = bookingWindow();
  const removed = deleteBooking.get(reference, today, today, currentMinute);
  if (removed) {
    archiveCancellation.run(removed.reference, removed.service, removed.date, removed.starts_at, removed.ends_at, Date.now());
  } else if (activeBooking.get(reference)) {
    throw new HttpError(409, 'Vreme ovog termina je prošlo.');
  } else if (!cancelledBooking.get(reference)) {
    throw new HttpError(404, 'Termin nije pronađen.');
  }
}

async function handleOwnerScheduleRequest(request, response, pathname, searchParams, token) {
  requireOwner(token);
  if (request.method === 'GET') {
    if (pathname === '/api/owner/bookings') {
      sendJson(response, 200, ownerSchedule(searchParams));
      return;
    }
    if (pathname === '/api/owner/settings') {
      const data = transaction('BEGIN', () => ownerSettings(searchParams.get('date')));
      sendJson(response, 200, data);
      return;
    }
  }
  const day = /^\/api\/owner\/days\/([^/]+)$/.exec(pathname)?.[1];
  const reference = /^\/api\/owner\/bookings\/([A-Za-z0-9-]{1,80})$/.exec(pathname)?.[1];
  if (request.method === 'PUT' && (pathname === '/api/owner/settings' || day)) {
    const payload = await readJson(request);
    transaction('BEGIN IMMEDIATE', () => {
      requireOwner(token);
      if (day) changeOwnerDay(day, payload);
      else saveScheduleDuration.run(validateDuration(payload.duration));
    });
    sendJson(response, 200, { ok: true });
    return;
  }
  if (request.method === 'DELETE' && (day || reference)) {
    transaction('BEGIN IMMEDIATE', () => {
      requireOwner(token);
      if (day) {
        validateOwnerDate(day);
        deleteDayOverride.run(day);
      } else {
        cancelOwnerBooking(reference);
      }
    });
    sendJson(response, 200, { ok: true });
    return;
  }
  throw new HttpError(404, 'Stranica nije pronađena.');
}

function sendJson(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(data));
}

function readJson(request) {
  const contentType = request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
  if (contentType !== 'application/json') {
    request.resume();
    throw new HttpError(415, 'Podaci termina moraju biti poslati kao JSON.');
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    request.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > 4096) {
        reject(new HttpError(413, 'Podaci termina su predugački.'));
        return;
      }
      chunks.push(chunk);
    });
    request.on('error', reject);
    request.on('end', () => {
      if (bytes > 4096) return;
      let payload;
      try {
        payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        reject(new HttpError(400, 'Podaci termina nisu ispravni.'));
        return;
      }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        reject(new HttpError(400, 'Podaci termina nisu ispravni.'));
        return;
      }
      resolve(payload);
    });
  });
}

const contentTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm'
};

function isWithin(directory, filename) {
  const relative = path.relative(directory, filename);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function servePublicFile(request, response, pathname) {
  const requestedPath = pathname === '/' ? '/index.html' : decodeURIComponent(pathname);
  if (/[\\:\u0000]/.test(requestedPath)) throw new HttpError(404, 'Stranica nije pronađena.');
  const candidate = path.resolve(publicDirectory, `.${requestedPath}`);
  const contentType = contentTypes[path.extname(candidate).toLowerCase()];
  if (!contentType || !isWithin(publicDirectory, candidate)) throw new HttpError(404, 'Stranica nije pronađena.');

  let filename;
  let info;
  try {
    const publicRoot = await realpath(publicDirectory);
    filename = await realpath(candidate);
    if (!isWithin(publicRoot, filename)) {
      throw new HttpError(404, 'Stranica nije pronađena.');
    }
    info = await stat(filename);
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EINVAL'].includes(error.code)) throw new HttpError(404, 'Stranica nije pronađena.');
    throw error;
  }
  if (!info.isFile()) throw new HttpError(404, 'Stranica nije pronađena.');
  const ownerPage = path.relative(publicDirectory, candidate).toLowerCase() === 'owner.html';
  if (ownerPage) {
    response.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Robots-Tag', 'noindex, noarchive');
  }
  response.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': info.size,
    'Cache-Control': ownerPage ? 'no-store' : 'no-cache'
  });
  if (request.method === 'HEAD') response.end();
  else await pipeline(createReadStream(filename), response);
}

const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (request, response) => {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  try {
    const url = new URL(request.url, 'http://localhost');
    const { pathname, searchParams } = url;
    if (pathname === '/vlasnik' && ['GET', 'HEAD'].includes(request.method)) {
      await servePublicFile(request, response, '/owner.html');
      return;
    }
    if (pathname.startsWith('/api/owner/')) {
      checkOwnerRequest(request);
      const token = ownerCookieToken(request);
      if (pathname === '/api/owner/session' && request.method === 'POST') {
        const payload = await readJson(request);
        setOwnerCookie(response, await startOwnerSession(payload, token), ownerSessionLifetime);
        sendJson(response, 200, { ok: true });
        return;
      }
      if (pathname === '/api/owner/session' && request.method === 'DELETE') {
        if (token) revokeOwnerSession.run(accessDigest(token));
        setOwnerCookie(response, '', 0);
        sendJson(response, 200, { ok: true });
        return;
      }
      await handleOwnerScheduleRequest(request, response, pathname, searchParams, token);
      return;
    }
    if (request.method === 'GET' && pathname === '/api/config') {
      const data = transaction('BEGIN', () => {
        const window = bookingWindow();
        const { today, lastDate } = window;
        const defaultDuration = scheduleDuration();
        const suggestedDates = Object.fromEntries(services.map(service => [service.id, suggestedDate(service, window, defaultDuration)]));
        return {
          services: services.map(service => ({ ...service, duration: defaultDuration ?? service.duration })),
          today,
          lastDate,
          hours,
          suggestedDates,
          defaultDuration
        };
      });
      sendJson(response, 200, data);
      return;
    }
    if (request.method === 'GET' && pathname === '/api/availability') {
      const date = searchParams.get('date');
      const service = getService(searchParams.get('service'));
      const data = transaction('BEGIN', () => availability(date, service, bookingWindow(), scheduleDuration()));
      sendJson(response, 200, data);
      return;
    }
    if (request.method === 'POST' && pathname === '/api/bookings') {
      const payload = await readJson(request);
      sendJson(response, 201, { booking: book(payload) });
      return;
    }
    if (pathname.startsWith('/api/') || !['GET', 'HEAD'].includes(request.method)) {
      throw new HttpError(404, 'Stranica nije pronađena.');
    }
    await servePublicFile(request, response, pathname);
  } catch (error) {
    if (response.headersSent || response.destroyed) return;
    if (error instanceof HttpError) {
      if (error.retryAfter !== undefined) response.setHeader('Retry-After', error.retryAfter);
      sendJson(response, error.status, { error: error.message });
      return;
    }
    if (error instanceof URIError) {
      sendJson(response, 400, { error: 'Adresa zahteva nije ispravna.' });
      return;
    }
    console.error(error);
    sendJson(response, 500, { error: 'Došlo je do greške. Pokušaj ponovo.' });
  }
});

if (process.argv.includes('--set-owner-credentials')) {
  try {
    await setOwnerCredentials();
    console.log('Nalog vlasnika je podešen. Prethodne prijave su odjavljene.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    database.close();
  }
} else if (process.argv.includes('--bookings')) {
  const { today, currentMinute } = bookingWindow();
  const upcoming = upcomingBookings.all(today, today, currentMinute);
  if (upcoming.length === 0) console.log('Nema predstojećih termina.');
  else console.table(upcoming.map(booking => ({
    Oznaka: booking.reference,
    Datum: booking.date,
    Vreme: formatTime(booking.starts_at),
    Usluga: servicesById.get(booking.service)?.name ?? booking.service,
    Klijent: booking.name,
    Telefon: booking.phone
  })));
  database.close();
} else if (process.argv.length > 2) {
  console.error('Nepoznata komanda za Gerga Cuts.');
  process.exitCode = 1;
  database.close();
} else {
  server.listen(port, host, () => {
    const address = server.address();
    const displayHost = host.includes(':') ? `[${host}]` : host;
    console.log(`Gerga Cuts · http://${displayHost}:${address.port}`);
  });
}
