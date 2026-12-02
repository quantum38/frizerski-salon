const entry = document.getElementById('owner-entry');
const entryHeading = document.getElementById('owner-entry-heading');
const entryNote = document.getElementById('owner-entry-note');
const entryRetry = document.getElementById('owner-entry-retry');
const loginForm = document.getElementById('owner-login');
const loginFields = document.getElementById('owner-login-fields');
const loginUsername = document.getElementById('owner-username');
const loginPassword = document.getElementById('owner-password');
const loginSubmit = document.getElementById('owner-login-submit');
const schedule = document.getElementById('owner-schedule');
const scheduleHeading = document.getElementById('owner-schedule-heading');
const logout = document.getElementById('owner-logout');
const refresh = document.getElementById('owner-refresh');
const dateWrap = document.getElementById('owner-date-wrap');
const dateInput = document.getElementById('owner-date');
const resultNote = document.getElementById('owner-result-note');
const days = document.getElementById('owner-days');
const state = document.getElementById('owner-state');
const stateTitle = document.getElementById('owner-state-title');
const stateText = document.getElementById('owner-state-text');
const retry = document.getElementById('owner-retry');
const bookingTemplate = document.getElementById('owner-booking-template');
const settings = {
  panel: document.getElementById('owner-settings'),
  defaultForm: document.getElementById('owner-default-form'),
  defaultFields: document.getElementById('owner-default-fields'),
  defaultDuration: document.getElementById('owner-default-duration'),
  defaultNote: document.getElementById('owner-default-note'),
  dayForm: document.getElementById('owner-day-form'),
  dayFields: document.getElementById('owner-day-fields'),
  dayOptions: document.getElementById('owner-day-options'),
  date: document.getElementById('owner-settings-date'),
  closed: document.getElementById('owner-closed-day'),
  hours: document.getElementById('owner-custom-hours'),
  opens: document.getElementById('owner-opens'),
  closes: document.getElementById('owner-closes'),
  dayDuration: document.getElementById('owner-day-duration'),
  resetDay: document.getElementById('owner-reset-day'),
  dayNote: document.getElementById('owner-day-note'),
  retry: document.getElementById('owner-settings-retry'),
};
const cancellation = {
  dialog: document.getElementById('owner-cancel-dialog'),
  details: document.getElementById('owner-cancel-details'),
  error: document.getElementById('owner-cancel-error'),
  note: document.getElementById('owner-cancel-note'),
  keep: document.getElementById('owner-keep-booking'),
  confirm: document.getElementById('owner-confirm-cancel'),
};
const formatDate = new Intl.DateTimeFormat('sr-Latn-RS', {
  dateStyle: 'full',
  timeZone: 'Europe/Belgrade',
});
const plural = new Intl.PluralRules('sr-Latn-RS');
let pendingLogin;
let pendingSchedule;
let pendingSettings;
let pendingSettingsWrite;
let pendingCancellation;
let defaultLoaded = false;
let settingsDateLoaded = false;
let bookingToCancel;

function clearSchedule() {
  days.replaceChildren();
  days.removeAttribute('aria-busy');
  resultNote.textContent = '';
  state.hidden = true;
}

function showEntry(message = '', retryAction) {
  pendingSchedule?.abort();
  resetManagement();
  clearSchedule();
  schedule.hidden = true;
  logout.hidden = true;
  entry.hidden = false;
  loginForm.hidden = Boolean(retryAction);
  entryNote.textContent = message;
  entryRetry.hidden = !retryAction;
  entryRetry.onclick = retryAction ?? null;
}

function expireSession() {
  showEntry('Prijava je istekla. Prijavi se ponovo.');
  entryHeading.focus();
}

function showState(title, description, retryEnabled = false) {
  stateTitle.textContent = title;
  stateText.textContent = description;
  retry.hidden = !retryEnabled;
  state.hidden = false;
}

function dateLabel(date) {
  const label = formatDate.format(new Date(`${date}T12:00:00Z`));
  return label[0].toLocaleUpperCase('sr-Latn-RS') + label.slice(1);
}

function bookingRow(booking) {
  const row = bookingTemplate.content.cloneNode(true);
  const start = row.querySelector('.owner-start');
  start.textContent = booking.time;
  start.dateTime = `${booking.date}T${booking.time}`;
  row.querySelector('.owner-end').textContent = `do ${booking.endTime}`;
  row.querySelector('.owner-service').textContent = booking.service;
  row.querySelector('.owner-person').textContent = booking.name;
  row.querySelector('.owner-reference strong').textContent = booking.reference;

  const phone = row.querySelector('.owner-phone');
  const digits = booking.phone.replace(/\D/g, '');
  if (/^\+?[0-9 ()\-.]+$/.test(booking.phone) && /^\d{7,15}$/.test(digits)) {
    const link = document.createElement('a');
    link.href = `tel:${booking.phone.startsWith('+') ? '+' : ''}${digits}`;
    link.textContent = booking.phone;
    phone.append(link);
  } else {
    phone.textContent = booking.phone;
  }

  const cancel = row.querySelector('.owner-cancel');
  cancel.hidden = booking.cancellable === false;
  cancel.setAttribute('aria-label', `Otkaži termin, ${booking.service}, ${dateLabel(booking.date)} u ${booking.time}`);
  cancel.addEventListener('click', () => confirmCancellation(booking));
  return row;
}

function renderBookings(bookings) {
  const fragment = document.createDocumentFragment();
  let currentDate;
  let list;
  for (const booking of bookings) {
    if (booking.date !== currentDate) {
      currentDate = booking.date;
      const group = document.createElement('section');
      group.className = 'owner-day';
      const heading = document.createElement('h2');
      const day = document.createElement('time');
      day.dateTime = currentDate;
      day.textContent = dateLabel(currentDate);
      heading.append(day);
      list = document.createElement('ul');
      group.append(heading, list);
      fragment.append(group);
    }
    list.append(bookingRow(booking));
  }
  days.replaceChildren(fragment);
}

async function loadSchedule(focusHeading = false) {
  pendingSchedule?.abort();
  const request = new AbortController();
  pendingSchedule = request;
  clearSchedule();
  let view = document.querySelector('[name="owner-view"]:checked').value;
  if (view === 'date' && (!dateInput.value || !dateInput.validity.valid)) {
    if (!schedule.hidden) {
      showState('Izaberi datum', 'Izaberi dan za koji želiš da vidiš raspored.');
      return;
    }
    view = 'upcoming';
    document.querySelector('[name="owner-view"][value="upcoming"]').checked = true;
    dateWrap.hidden = true;
  }
  const query = new URLSearchParams({ view });
  if (view === 'date') query.set('date', dateInput.value);
  days.setAttribute('aria-busy', 'true');
  resultNote.textContent = 'Učitavamo termine…';

  try {
    const response = await fetch(`/api/owner/bookings?${query}`, { signal: request.signal, cache: 'no-store' });
    if (request.signal.aborted) return;
    if (response.status === 401) {
      if (schedule.hidden) showEntry();
      else expireSession();
      return;
    }
    if (!response.ok) throw new Error('schedule');
    const { today, bookings } = await response.json();
    if (request.signal.aborted) return;

    if (!dateInput.value) dateInput.value = today;
    entry.hidden = true;
    schedule.hidden = false;
    logout.hidden = false;
    if (focusHeading) scheduleHeading.focus();
    if (bookings.length === 0) {
      resultNote.textContent = '';
      const message = {
        today: 'Danas nema zakazanih termina.',
        upcoming: 'Nema novih zakazanih termina u predstojećem periodu.',
        date: 'Za izabrani datum nema zakazanih termina.',
      };
      showState('Nema termina', message[view]);
      return;
    }

    renderBookings(bookings);
    resultNote.textContent = `${bookings.length} ${plural.select(bookings.length) === 'one' ? 'termin' : 'termina'}`;
  } catch {
    if (request.signal.aborted) return;
    if (schedule.hidden) showEntry('Pregled trenutno nije dostupan.', checkSession);
    else {
      resultNote.textContent = '';
      showState('Raspored nije učitan', 'Sačekaj trenutak pa pokušaj ponovo.', true);
    }
  } finally {
    if (!request.signal.aborted) days.removeAttribute('aria-busy');
  }
}

function resetManagement() {
  pendingSettings?.abort();
  pendingSettingsWrite?.abort();
  pendingCancellation?.abort();
  pendingSettings = undefined;
  pendingSettingsWrite = undefined;
  pendingCancellation = undefined;
  defaultLoaded = false;
  settingsDateLoaded = false;
  settings.panel.open = false;
  settings.defaultForm.reset();
  settings.dayForm.reset();
  settings.defaultNote.textContent = '';
  settings.dayNote.textContent = '';
  settings.retry.hidden = true;
  updateSettingsControls();
  cancellation.note.textContent = '';
  setCancellationBusy(false);
  if (cancellation.dialog.open) cancellation.dialog.close();
}

function updateSettingsControls() {
  settings.defaultFields.disabled = !defaultLoaded || Boolean(pendingSettings || pendingSettingsWrite);
  settings.dayFields.disabled = !defaultLoaded || Boolean(pendingSettingsWrite);
  settings.dayOptions.disabled = settings.dayFields.disabled || !settingsDateLoaded || Boolean(pendingSettings);

  const closed = settings.closed.checked;
  settings.hours.hidden = closed;
  settings.opens.disabled = closed;
  settings.closes.disabled = closed;
  settings.dayDuration.disabled = closed;
}

async function responseError(response, fallback) {
  const body = await response.json().catch(() => null);
  return typeof body?.error === 'string' ? body.error : fallback;
}

async function loadSettings({ syncDefault = false, message = '' } = {}) {
  pendingSettings?.abort();
  const request = new AbortController();
  pendingSettings = request;
  settingsDateLoaded = false;
  updateSettingsControls();
  settings.retry.hidden = true;
  settings.dayNote.textContent = 'Učitavamo podešavanja…';

  const query = new URLSearchParams();
  if (settings.date.value) query.set('date', settings.date.value);
  try {
    const response = await fetch(`/api/owner/settings?${query}`, { signal: request.signal, cache: 'no-store' });
    if (request.signal.aborted) return;
    if (response.status === 401) {
      expireSession();
      return;
    }
    if (!response.ok) {
      const error = await responseError(response, 'Podešavanja trenutno nisu dostupna.');
      if (!request.signal.aborted) {
        settings.dayNote.textContent = error;
        settings.retry.hidden = false;
      }
      return;
    }

    const { today, date, duration, day } = await response.json();
    if (request.signal.aborted) return;
    if (!defaultLoaded || syncDefault) settings.defaultDuration.value = duration ?? '';
    settings.date.min = today;
    settings.date.value = date;
    settings.closed.checked = day.closed;
    settings.opens.value = day.opens ?? '';
    settings.closes.value = day.closes ?? '';
    settings.dayDuration.value = day.duration ?? '';
    settings.resetDay.hidden = !day.custom;
    settings.dayNote.textContent = message || (day.custom ? 'Ovaj datum ima posebna podešavanja.' : '');
    defaultLoaded = true;
    settingsDateLoaded = true;
  } catch {
    if (request.signal.aborted) return;
    settings.dayNote.textContent = 'Podešavanja trenutno nisu dostupna.';
    settings.retry.hidden = false;
  } finally {
    if (pendingSettings === request) {
      pendingSettings = undefined;
      updateSettingsControls();
    }
  }
}

async function saveSettings(url, method, payload, note, confirmation) {
  if (pendingSettingsWrite) return;
  const failure = 'Podešavanja nisu sačuvana. Pokušaj ponovo.';
  const request = new AbortController();
  pendingSettingsWrite = request;
  updateSettingsControls();
  note.textContent = 'Čuvamo podešavanja…';

  try {
    const options = { method, signal: request.signal, cache: 'no-store' };
    if (payload) {
      options.headers = { 'Content-Type': 'application/json' };
      options.body = JSON.stringify(payload);
    }
    const response = await fetch(url, options);
    if (request.signal.aborted) return;
    if (response.status === 401) {
      expireSession();
      return;
    }
    if (response.ok) {
      note.textContent = confirmation;
      if (note === settings.dayNote) await loadSettings({ message: confirmation });
    } else {
      const error = await responseError(response, failure);
      if (!request.signal.aborted) note.textContent = error;
    }
  } catch {
    if (!request.signal.aborted) note.textContent = failure;
  } finally {
    if (pendingSettingsWrite === request) {
      pendingSettingsWrite = undefined;
      updateSettingsControls();
    }
  }
}

function daySettingsUrl() {
  return `/api/owner/days/${encodeURIComponent(settings.date.value)}`;
}

function confirmCancellation(booking) {
  bookingToCancel = booking;
  cancellation.note.textContent = '';
  cancellation.error.textContent = '';
  cancellation.details.textContent = `${booking.service} · ${dateLabel(booking.date)} u ${booking.time}`;
  cancellation.dialog.showModal();
}

function setCancellationBusy(busy) {
  cancellation.keep.disabled = busy;
  cancellation.confirm.disabled = busy;
}

async function cancelBooking() {
  if (!bookingToCancel || pendingCancellation) return;
  const failure = 'Termin nije otkazan. Pokušaj ponovo.';
  const request = new AbortController();
  pendingCancellation = request;
  setCancellationBusy(true);
  cancellation.error.textContent = 'Otkazujemo termin…';

  try {
    const reference = encodeURIComponent(bookingToCancel.reference);
    const response = await fetch(`/api/owner/bookings/${reference}`, {
      method: 'DELETE',
      signal: request.signal,
      cache: 'no-store',
    });
    if (request.signal.aborted) return;
    if (response.status === 401) {
      expireSession();
      return;
    }
    if (!response.ok && response.status !== 404) {
      const error = await responseError(response, failure);
      if (!request.signal.aborted) cancellation.error.textContent = error;
      return;
    }

    cancellation.dialog.close();
    cancellation.note.textContent = response.ok ? 'Termin je otkazan.' : 'Ovaj termin više nije u rasporedu.';
    scheduleHeading.focus({ preventScroll: true });
    await loadSchedule();
  } catch {
    if (!request.signal.aborted) cancellation.error.textContent = failure;
  } finally {
    if (pendingCancellation === request) {
      pendingCancellation = undefined;
      setCancellationBusy(false);
    }
  }
}

async function logoutOwner() {
  loginFields.disabled = true;
  showEntry('Odjavljujemo te…');
  try {
    const response = await fetch('/api/owner/session', { method: 'DELETE', cache: 'no-store' });
    if (!response.ok && response.status !== 401) throw new Error('logout');
    showEntry('Odjavljen si.');
  } catch {
    showEntry('Odjava nije potvrđena. Pokušaj ponovo.', logoutOwner);
  } finally {
    loginFields.disabled = false;
  }
  entryHeading.focus();
}

async function checkSession() {
  loginFields.disabled = true;
  entryNote.textContent = 'Proveravamo pristup…';
  try {
    await loadSchedule();
  } finally {
    loginFields.disabled = false;
  }
}

function setLoginBusy(busy) {
  loginFields.disabled = busy;
  loginForm.setAttribute('aria-busy', String(busy));
  loginSubmit.textContent = busy ? 'Prijavljujemo te…' : 'Prijavi se';
}

async function loginOwner(event) {
  event.preventDefault();
  if (pendingLogin) return;
  const credentials = { username: loginUsername.value.trim(), password: loginPassword.value };
  const request = new AbortController();
  pendingLogin = request;
  setLoginBusy(true);
  entryNote.textContent = '';
  let focusPassword = false;
  try {
    const response = await fetch('/api/owner/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(credentials),
      signal: request.signal,
      cache: 'no-store',
    });
    if (request.signal.aborted) return;
    if (response.ok) {
      loginForm.reset();
      await loadSchedule(true);
      return;
    }

    if (response.status === 401) {
      loginPassword.value = '';
      focusPassword = true;
      entryNote.textContent = 'Korisničko ime ili lozinka nisu ispravni.';
    } else if (response.status === 429) {
      entryNote.textContent = 'Previše pokušaja prijave. Sačekaj minut pa pokušaj ponovo.';
    } else if (response.status === 503) {
      entryNote.textContent = 'Vlasnički nalog još nije podešen.';
    } else {
      entryNote.textContent = 'Prijava trenutno nije dostupna. Pokušaj ponovo.';
    }
  } catch {
    if (!request.signal.aborted) entryNote.textContent = 'Prijava trenutno nije dostupna. Pokušaj ponovo.';
  } finally {
    if (pendingLogin === request) {
      pendingLogin = undefined;
      setLoginBusy(false);
      if (focusPassword) loginPassword.focus();
    }
  }
}

loginForm.addEventListener('submit', loginOwner);

for (const control of document.querySelectorAll('[name="owner-view"]')) {
  control.addEventListener('change', () => {
    dateWrap.hidden = control.value !== 'date';
    loadSchedule();
  });
}

for (const control of [dateInput, refresh, retry]) {
  control.addEventListener(control === dateInput ? 'change' : 'click', () => loadSchedule());
}
logout.addEventListener('click', logoutOwner);

settings.panel.addEventListener('toggle', () => {
  if (settings.panel.open && !pendingSettingsWrite) loadSettings({ syncDefault: true });
});
settings.date.addEventListener('change', () => {
  if (settings.date.value && settings.date.validity.valid) {
    loadSettings();
  } else {
    pendingSettings?.abort();
    pendingSettings = undefined;
    settingsDateLoaded = false;
    settings.retry.hidden = true;
    settings.dayNote.textContent = 'Izaberi današnji ili budući datum.';
    updateSettingsControls();
  }
});
settings.retry.addEventListener('click', () => loadSettings({ syncDefault: !defaultLoaded }));
settings.closed.addEventListener('change', updateSettingsControls);
settings.defaultForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const duration = Number(settings.defaultDuration.value) || null;
  saveSettings('/api/owner/settings', 'PUT', { duration }, settings.defaultNote, 'Trajanje je sačuvano.');
});
settings.dayForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const closed = settings.closed.checked;
  const opens = closed ? null : settings.opens.value;
  const closes = closed ? null : settings.closes.value;
  if (!closed && opens >= closes) {
    settings.dayNote.textContent = 'Vreme zatvaranja mora da bude posle otvaranja.';
    settings.closes.focus();
    return;
  }
  const duration = closed ? null : Number(settings.dayDuration.value) || null;
  saveSettings(daySettingsUrl(), 'PUT', { closed, opens, closes, duration }, settings.dayNote,
    closed ? 'Datum je zatvoren za nova zakazivanja.' : 'Podešavanja za datum su sačuvana.');
});
settings.resetDay.addEventListener('click', () => {
  saveSettings(daySettingsUrl(), 'DELETE', null, settings.dayNote, 'Vraćeno je redovno radno vreme i trajanje.');
});

cancellation.keep.addEventListener('click', () => cancellation.dialog.close());
cancellation.confirm.addEventListener('click', cancelBooking);
cancellation.dialog.addEventListener('cancel', (event) => {
  if (pendingCancellation) event.preventDefault();
});
cancellation.dialog.addEventListener('close', () => {
  bookingToCancel = undefined;
  cancellation.details.textContent = '';
  cancellation.error.textContent = '';
});

window.addEventListener('pagehide', () => {
  pendingLogin?.abort();
  pendingLogin = undefined;
  loginForm.reset();
  setLoginBusy(false);
  showEntry();
});
window.addEventListener('pageshow', (event) => {
  if (event.persisted) checkSession();
});

checkSession();
