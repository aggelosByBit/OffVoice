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

$('chatForm').addEventListener('submit', event => {
  event.preventDefault();
  const message = $('message').value.trim();
  if (!message || busy) return;
  $('message').value = '';
  send({message, request_id: crypto.randomUUID(), callback_allowed: $('callback').checked});
});
$('retry').addEventListener('click', () => failedRequest && send(failedRequest, false));
$('openBooking').addEventListener('click', () => $('bookingDialog').showModal());
$('closeBooking').addEventListener('click', () => $('bookingDialog').close());
$('bookingForm').addEventListener('submit', event => {
  event.preventDefault();
  if (busy) return;
  const booking = Object.fromEntries(new FormData(event.currentTarget));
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
    for (const key of ['patient_name', 'patient_phone', 'visit_type', 'start_iso']) {
      $('bookingForm').elements.namedItem(key).value = bookingDraft[key];
    }
    bookingDraft = null;
    $('bookingDialog').showModal();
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
