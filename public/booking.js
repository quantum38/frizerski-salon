(() => {
  const form = document.getElementById('booking-form');
  if (!form) return;

  const fields = document.getElementById('booking-fields');
  const setupMessage = document.getElementById('booking-setup-message');
  const configRetry = document.getElementById('booking-config-retry');
  const hours = document.querySelector('[data-booking-hours]');
  const service = form.elements.service;
  const date = form.elements.date;
  const name = form.elements.name;
  const phone = form.elements.phone;
  const serviceDetails = document.getElementById('booking-service-details');
  const times = document.getElementById('booking-times');
  const slots = document.getElementById('booking-slots');
  const slotsStatus = document.getElementById('booking-time-status');
  const slotsRetry = document.getElementById('booking-slots-retry');
  const submit = document.getElementById('booking-submit');
  const submitLabel = submit.querySelector('span');
  const submitError = document.getElementById('booking-submit-error');
  const success = document.getElementById('booking-success');
  const successTitle = document.getElementById('booking-success-title');
  const formatter = new Intl.NumberFormat('sr-Latn-RS');
  const dateFormatter = new Intl.DateTimeFormat('sr-Latn-RS', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Europe/Belgrade',
  });

  times.setAttribute('aria-describedby', 'booking-time-error');
  slotsStatus.tabIndex = -1;

  let config;
  let pendingService;
  let availabilityRequest;
  let selectedDuration;
  let submitting = false;
  let dateSelectedByClient = false;

  async function request(url, options) {
    const response = await fetch(url, options);
    const result = await response.json();
    if (!response.ok) {
      const error = new Error(result.error || 'Došlo je do greške. Pokušaj ponovo.');
      error.status = response.status;
      throw error;
    }
    return result;
  }

  function renderHours() {
    const schedule = config.hours.map(({ days, opens, closes }) => {
      const row = document.createElement('div');
      const label = document.createElement('dt');
      const time = document.createElement('dd');
      label.textContent = days;
      time.textContent = opens ? `${opens}–${closes}` : 'Zatvoreno';
      row.append(label, time);
      return row;
    });
    hours.querySelector('dl').replaceChildren(...schedule);
    hours.hidden = false;
  }

  function renderServiceDurations() {
    for (const link of document.querySelectorAll('[data-book-service]')) {
      const item = config.services.find(({ id }) => id === link.dataset.bookService);
      const duration = link.querySelector('[data-service-duration]');
      if (!item || !duration) continue;
      duration.textContent = `${item.duration} min`;
      link.setAttribute('aria-label', `Zakaži uslugu ${item.name}, ${item.price} dinara, ${item.duration} minuta`);
    }
  }

  async function loadConfig() {
    setupMessage.textContent = 'Učitavamo termine…';
    configRetry.hidden = true;
    try {
      config = await request('/api/config');
      service.replaceChildren(...config.services.map((item) => new Option(item.name, item.id)));
      if (config.services.some((item) => item.id === pendingService)) service.value = pendingService;
      date.min = config.today;
      date.max = config.lastDate;
      suggestDate();
      renderHours();
      renderServiceDurations();
      fields.disabled = false;
      setupMessage.parentElement.hidden = true;
      loadSlots();
    } catch {
      config = undefined;
      setupMessage.textContent = 'Zakazivanje trenutno nije dostupno.';
      configRetry.hidden = false;
    }
  }

  function updateServiceDetails() {
    const item = config.services.find(({ id }) => id === service.value);
    serviceDetails.textContent = item
      ? `${selectedDuration ?? item.duration} min · ${formatter.format(item.price)} RSD`
      : '';
  }

  function suggestDate() {
    if (!dateSelectedByClient) date.value = config.suggestedDates?.[service.value] || config.today;
  }

  function makeSlot({ time, available }) {
    const label = document.createElement('label');
    const input = document.createElement('input');
    const caption = document.createElement('span');
    label.className = 'booking-slot';
    input.type = 'radio';
    input.name = 'time';
    input.value = time;
    input.disabled = !available;
    caption.textContent = time;
    label.append(input, caption);
    return label;
  }

  async function loadSlots() {
    availabilityRequest?.abort();
    slots.replaceChildren();
    slotsRetry.hidden = true;
    setFieldError(times);
    selectedDuration = undefined;
    updateServiceDetails();

    if (!date.value || !date.validity.valid || !service.value) {
      slotsStatus.textContent = 'Izaberi datum da vidiš slobodne termine.';
      slots.removeAttribute('aria-busy');
      return;
    }

    const controller = new AbortController();
    availabilityRequest = controller;
    slots.setAttribute('aria-busy', 'true');
    slotsStatus.textContent = 'Učitavamo slobodne termine…';

    try {
      const query = new URLSearchParams({ date: date.value, service: service.value });
      const result = await request(`/api/availability?${query}`, { signal: controller.signal });
      if (controller.signal.aborted) return;

      selectedDuration = result.duration;
      updateServiceDetails();
      if (result.closed) {
        slotsStatus.textContent = 'Salon ne radi tog dana. Izaberi drugi datum.';
        return;
      }
      const anyAvailable = result.slots.some((slot) => slot.available);
      if (anyAvailable) slots.replaceChildren(...result.slots.map(makeSlot));
      slotsStatus.textContent = anyAvailable
        ? ''
        : 'Za ovaj datum nema slobodnih termina. Izaberi drugi datum.';
    } catch {
      if (controller.signal.aborted) return;
      slotsStatus.textContent = 'Trenutno ne možemo da učitamo slobodne termine.';
      slotsRetry.hidden = false;
    } finally {
      if (!controller.signal.aborted) slots.removeAttribute('aria-busy');
    }
  }

  function setFieldError(field, message = '') {
    const error = document.getElementById(field.getAttribute('aria-describedby'));
    error.textContent = message;
    error.hidden = !message;
    if (message) field.setAttribute('aria-invalid', 'true');
    else field.removeAttribute('aria-invalid');
  }

  function showSubmitError(message = '') {
    submitError.textContent = message;
    submitError.hidden = !message;
  }

  function validate(values) {
    const dateError = !values.date || !date.validity.valid ? 'Izaberi datum u narednih 30 dana.' : '';
    const timeError = values.time ? '' : 'Izaberi slobodan termin.';
    const nameError = values.name.length >= 2 && /\p{L}/u.test(values.name)
      ? ''
      : 'Unesi ime i prezime.';
    const digits = values.phone.replace(/[^0-9]/g, '');
    const phoneError = /^\+?[0-9 ()\-.]+$/.test(values.phone) && digits.length >= 7 && digits.length <= 15
      ? ''
      : 'Unesi važeći broj telefona.';

    setFieldError(date, dateError);
    setFieldError(times, timeError);
    setFieldError(name, nameError);
    setFieldError(phone, phoneError);

    const firstInvalid = [
      [dateError, date],
      [timeError, slots.querySelector('input:not(:disabled)') || slotsStatus],
      [nameError, name],
      [phoneError, phone],
    ].find(([message]) => message);

    firstInvalid?.[1].focus();
    return !firstInvalid;
  }

  function setSubmitting(value) {
    submitting = value;
    fields.disabled = value;
    submitLabel.textContent = value ? 'Zakazujemo…' : 'Potvrdi termin';
    if (value) form.setAttribute('aria-busy', 'true');
    else form.removeAttribute('aria-busy');
  }

  function showSuccess(booking) {
    const bookedService = config.services.find(({ id }) => id === booking.service);
    const day = dateFormatter.format(new Date(`${booking.date}T12:00:00Z`));
    const bookedTime = booking.endTime ? `${booking.time}–${booking.endTime}` : booking.time;
    document.getElementById('booking-success-details').textContent = `${bookedService.name} · ${day} · ${bookedTime}`;
    document.getElementById('booking-reference').textContent = booking.reference;
    form.hidden = true;
    success.hidden = false;
    successTitle.focus();
  }

  function resetForm(selectedService) {
    form.reset();
    service.value = selectedService;
    dateSelectedByClient = false;
    suggestDate();
    for (const field of [date, times, name, phone]) setFieldError(field);
    showSubmitError();
    success.hidden = true;
    form.hidden = false;
    loadSlots();
  }

  configRetry.addEventListener('click', loadConfig);
  slotsRetry.addEventListener('click', loadSlots);
  service.addEventListener('change', () => {
    showSubmitError();
    suggestDate();
    loadSlots();
  });
  date.addEventListener('change', () => {
    dateSelectedByClient = true;
    showSubmitError();
    setFieldError(date);
    loadSlots();
  });
  slots.addEventListener('change', () => {
    setFieldError(times);
    showSubmitError();
  });
  for (const field of [name, phone]) {
    field.addEventListener('input', () => setFieldError(field));
  }

  document.getElementById('booking-another').addEventListener('click', () => {
    resetForm(config.services[0].id);
    service.focus();
  });

  document.addEventListener('click', (event) => {
    const trigger = event.target.closest('[data-book-service]');
    if (!trigger || submitting) return;
    const selectedService = trigger.dataset.bookService;
    if (!config) {
      pendingService = selectedService;
      return;
    }
    if (!config.services.some(({ id }) => id === selectedService)) return;
    if (form.hidden) {
      resetForm(selectedService);
    } else if (service.value !== selectedService) {
      service.value = selectedService;
      suggestDate();
      showSubmitError();
      loadSlots();
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!config || submitting) return;

    const values = {
      service: service.value,
      date: date.value,
      time: slots.querySelector('input:checked:not(:disabled)')?.value,
      duration: selectedDuration,
      name: name.value.trim(),
      phone: phone.value.trim(),
    };
    showSubmitError();
    if (!validate(values)) return;

    setSubmitting(true);
    try {
      const result = await request('/api/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(values),
      });
      showSuccess(result.booking);
    } catch (error) {
      showSubmitError(error.status ? error.message : 'Veza je prekinuta. Pokušaj ponovo.');
      if (error.status === 409) loadSlots();
    } finally {
      setSubmitting(false);
      if (!form.hidden) submit.focus({ preventScroll: true });
    }
  });

  loadConfig();
})();
