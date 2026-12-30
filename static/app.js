'use strict';
const $ = id => document.getElementById(id);
let busy = true;
let failedRequest = null;
let confirmId = null;
let bookingDraft = null;

function showDecision(id = null) {
  confirmId = id;
  $('decision').hidden = !id;
  $('openBooking').hidden = Boolean(id);
  $('messages').scrollTop = $('messages').scrollHeight;
}

function append(text, role, code = '') {
  const node = document.createElement('div');
  node.className = `message ${role}`;
  node.textContent = text;
  if (/^[A-Z0-9]{6}$/.test(code) && text.endsWith('Κωδικός: ' + code + '.')) {
    node.textContent = text.slice(0, -(code.length + 1));
    const strong = document.createElement('strong');
    strong.className = 'booking-code';
    strong.textContent = code;
    node.appendChild(strong);
  }
  $('messages').appendChild(node);
  $('messages').scrollTop = $('messages').scrollHeight;
}

async function api(path, payload) {
  const response = await fetch(path, {
    method: 'POST', credentials: 'same-origin',
    headers: {'Content-Type': 'application/json'}, body: JSON.stringify(payload)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : 'Δεν έγινε δεκτό το αίτημα.');
  return data;
}

function setBusy(value) {
  busy = value;
  $('send').disabled = $('reset').disabled = $('callback').disabled = value;
  $('message').disabled = value;
  $('openBooking').disabled = value;
  $('confirm').disabled = $('revise').disabled = value;
  $('shortcuts').querySelectorAll('button').forEach(button => button.disabled = value);
}

async function send(payload, display = true) {
  if (busy) return;
  showDecision();
  $('shortcuts').hidden = true;
  if (display) append(payload.message, 'user');
  setBusy(true);
  $('retry').hidden = true;
  $('status').textContent = 'Το αίτημά σας επεξεργάζεται…';
  try {
    const data = await api('/chat', payload);
    append(data.response, data.action_completed === true ? 'bot completed' : 'bot',
      data.action_completed === true ? data.booking_code : '');
    bookingDraft = data.booking_draft || null;
    if (data.action_completed) $('bookingForm').reset();
    showDecision(data.confirm_id);
    failedRequest = null;
    $('status').textContent = '';
  } catch (error) {
    failedRequest = payload;
    $('status').textContent = `${error.message} Μπορείτε να επαναλάβετε το ίδιο αίτημα.`;
    $('retry').hidden = false;
  } finally {
    setBusy(false);
    if (confirmId) $('decision').focus();
    else $('message').focus();
  }
}

function sizeMessage() {
  const field = $('message');
  field.style.height = 'auto';
  field.style.height = (field.scrollHeight + 2) + 'px';
}

$('message').addEventListener('input', sizeMessage);
$('message').addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229 ||
      event.shiftKey || event.altKey || event.ctrlKey || event.metaKey ||
      window.matchMedia('(pointer: coarse)').matches) return;
  event.preventDefault();
  if (!event.repeat && !busy) $('chatForm').requestSubmit();
});
$('chatForm').addEventListener('submit', event => {
  event.preventDefault();
  const message = $('message').value.trim();
  if (!message || busy) return;
  $('message').value = '';
  sizeMessage();
  send({message, request_id: crypto.randomUUID(), callback_allowed: $('callback').checked});
});
$('retry').addEventListener('click', () => failedRequest && send(failedRequest, false));

// Keep calendar days and times in the clinic's local time, regardless of the device zone.
const rangeDate = new Intl.DateTimeFormat('el-GR', {day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC'});
const dayName = new Intl.DateTimeFormat('el-GR', {weekday: 'short', timeZone: 'UTC'});
const calendarDate = day => new Date(day + 'T00:00:00Z');
const shortDate = day => day.slice(8) + '/' + day.slice(5, 7);
let weekRequest = 0;

function showTimes(days, day, preferred = '') {
  for (const button of $('slotDays').children) {
    button.setAttribute('aria-pressed', String(button.dataset.day === day));
  }
  $('slotTimes').replaceChildren();
  $('slotHeader').hidden = false;
  $('slotHeading').textContent = 'Διαθέσιμες ώρες · ' + shortDate(day);
  $('previewBooking').disabled = true;
  for (const time of days[day]) {
    const label = document.createElement('label');
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'start_iso';
    radio.value = day + 'T' + time;
    radio.required = true;
    radio.checked = radio.value === preferred;
    if (radio.checked) $('previewBooking').disabled = false;
    const text = document.createElement('span');
    text.textContent = time;
    label.append(radio, text);
    $('slotTimes').append(label);
  }
}

async function loadWeek(day = null, preferred = '') {
  const ticket = ++weekRequest;
  $('prevWeek').disabled = $('nextWeek').disabled = $('previewBooking').disabled = true;
  $('weekLabel').textContent = 'Διαθεσιμότητα';
  $('slotHeader').hidden = $('retrySlots').hidden = true;
  $('slotDays').replaceChildren();
  $('slotTimes').replaceChildren();
  $('slotStatus').textContent = 'Αναζήτηση διαθέσιμων ωρών…';
  try {
    const week = await api('/availability', {day});
    if (ticket !== weekRequest) return;
    $('weekLabel').textContent = rangeDate.formatRange(calendarDate(week.first), calendarDate(week.last));
    $('prevWeek').disabled = !week.previous;
    $('nextWeek').disabled = !week.next;
    $('prevWeek').onclick = () => loadWeek(week.previous);
    $('nextWeek').onclick = () => loadWeek(week.next);
    const available = Object.keys(week.days);
    if (!available.length) {
      $('slotStatus').textContent = 'Δεν υπάρχουν διαθέσιμα ραντεβού σε αυτές τις ημερομηνίες.';
      return;
    }
    for (const date of available) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.day = date;
      const name = document.createElement('span');
      name.textContent = dayName.format(calendarDate(date));
      button.append(name, shortDate(date));
      button.addEventListener('click', () => {
        if (button.getAttribute('aria-pressed') === 'true') return;
        $('slotStatus').textContent = '';
        showTimes(week.days, date);
      });
      $('slotDays').append(button);
    }
    const initial = available.includes(day) ? day : available[0];
    showTimes(week.days, initial, preferred);
    $('slotStatus').textContent = preferred && $('previewBooking').disabled
      ? 'Η προηγούμενη ώρα δεν είναι διαθέσιμη. Επιλέξτε άλλη ώρα.' : '';
  } catch (error) {
    if (ticket !== weekRequest) return;
    $('slotStatus').textContent = 'Δεν ήταν δυνατή η φόρτωση των διαθέσιμων ωρών.';
    $('retrySlots').hidden = false;
    $('retrySlots').onclick = () => loadWeek(day, preferred);
  }
}

function openBooking(preferred = '') {
  $('bookingDialog').showModal();
  $('bookingDialog').scrollTop = 0;
  loadWeek(preferred.slice(0, 10) || null, preferred);
}

$('slotTimes').addEventListener('change', () => {
  $('previewBooking').disabled = false;
  $('slotStatus').textContent = '';
});
$('bookingDialog').addEventListener('close', () => { weekRequest++; });
$('openBooking').addEventListener('click', () => openBooking());
$('closeBooking').addEventListener('click', () => $('bookingDialog').close());
$('bookingForm').addEventListener('submit', event => {
  event.preventDefault();
  if (busy) return;
  const booking = Object.fromEntries(new FormData(event.currentTarget));
  if (!booking.start_iso || $('previewBooking').disabled) return;
  $('bookingDialog').close();
  send({message: 'Έλεγχος νέου ραντεβού', booking, request_id: crypto.randomUUID(),
    callback_allowed: $('callback').checked});
});
$('shortcuts').addEventListener('click', event => {
  const message = event.target.dataset.intent;
  if (message) send({message, request_id: crypto.randomUUID(), callback_allowed: $('callback').checked});
});
$('confirm').addEventListener('click', () => {
  if (confirmId) send({message: 'Επιβεβαίωση', request_id: crypto.randomUUID(),
    confirm_id: confirmId, callback_allowed: $('callback').checked});
});
$('revise').addEventListener('click', () => {
  showDecision();
  if (bookingDraft) {
    for (const key of ['patient_name', 'patient_phone', 'visit_type']) {
      $('bookingForm').elements.namedItem(key).value = bookingDraft[key];
    }
    openBooking(bookingDraft.start_iso);
    bookingDraft = null;
    return;
  }
  append('Γράψτε τι θέλετε να αλλάξετε. Δεν έγινε καταχώριση.', 'bot');
  $('message').focus();
});
$('reset').addEventListener('click', async () => {
  if (busy) return;
  setBusy(true);
  try {
    await api('/reset', {});
    $('messages').replaceChildren();
    $('message').value = '';
    sizeMessage();
    $('bookingForm').reset();
    bookingDraft = null;
    showDecision();
    $('shortcuts').hidden = false;
    $('callback').checked = false;
    failedRequest = null;
    $('retry').hidden = true;
    $('status').textContent = '';
    append('Η συνομιλία διαγράφηκε. Πώς μπορώ να σας εξυπηρετήσω;', 'bot');
  } catch (error) {
    $('status').textContent = 'Η διαγραφή δεν επιβεβαιώθηκε. Παρακαλώ δοκιμάστε ξανά.';
  } finally { setBusy(false); }
});
$('callback').addEventListener('change', async () => {
  const wanted = $('callback').checked;
  setBusy(true);
  try { await api('/callback-consent', {callback_allowed: wanted}); }
  catch (error) {
    $('callback').checked = !wanted;
    $('status').textContent = 'Η επιλογή επανάκλησης δεν ενημερώθηκε. Παρακαλώ δοκιμάστε ξανά.';
  } finally { setBusy(false); }
});

(async () => {
  try {
    const response = await fetch('/config', {cache: 'no-store'});
    if (!response.ok) throw new Error();
    const config = await response.json();
    $('clinic').textContent = (config.clinic_label || config.clinic_name) + (config.demo ? ' · Demo' : '');
    $('zone').textContent = config.timezone || '';
    $('bookingHint').textContent = config.privacy_summary;
    $('privacySummary').textContent = config.privacy_summary;
    $('privacyNotice').textContent = config.privacy_notice;
    $('retention').textContent = `Το ιστορικό παραμένει προσωρινά στον server και διαγράφεται αυτόματα μετά από περίπου ${config.session_minutes} λεπτά αδράνειας. Δεν επανεμφανίζεται μετά από ανανέωση της σελίδας.`;
    $('callbackInfo').textContent = `Αν επιλεγεί, όνομα και τηλέφωνο που θα δώσετε μπορούν να σταλούν με email στο ιατρείο μετά από περίπου ${config.abandoned_minutes} λεπτά αδράνειας. Μην γράφετε αναλυτικό ιατρικό ιστορικό.`;
    $('message').maxLength = config.max_message_chars;
    append('Γεια σας! Είμαι η ψηφιακή γραμματεία. Πώς μπορώ να σας εξυπηρετήσω;', 'bot');
    $('shortcuts').hidden = false;
    setBusy(false);
  } catch (error) { $('status').textContent = 'Αδυναμία φόρτωσης. Παρακαλώ ανανεώστε τη σελίδα.'; }
})();
