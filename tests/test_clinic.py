from dataclasses import replace
from datetime import datetime, timedelta, time, timezone
import json
import os
import re
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient
import httpx
import pytest

from communications import Mailer
from main import create_app
from monthly_report import should_send
from settings import Settings
from test_offvoice import book, calls, env, post, ScriptedLLM
from test_transfer import render_env


FORM = {'patient_name': 'Synthetic Patient', 'patient_phone': '6900000000',
        'visit_type': 'Έλεγχος', 'start_iso': '2026-11-16T10:00'}


def test_booking_week_lists_only_free_slots_in_clinic_time(env):
    env.memory.page_size = 1
    book(env)
    env.memory.items['secret'] = {
        'id': 'secret', 'summary': 'internal note', 'start': {'dateTime': '2026-11-16T09:10:00+02:00'},
        'end': {'dateTime': '2026-11-16T09:35:00+02:00'}}
    env.memory.items['closed'] = {
        'id': 'closed', 'start': {'date': '2026-11-17'}, 'end': {'date': '2026-11-18'}}
    response = env.client.post('/availability', json={})
    assert response.status_code == 200
    week = response.json()
    assert week['first'] == '2026-11-12' and week['last'] == '2026-11-18'
    assert week['previous'] is None and week['next'] == '2026-11-19'
    assert list(week['days']) == ['2026-11-12', '2026-11-13', '2026-11-16', '2026-11-18']
    assert week['days']['2026-11-12'][0] == '12:00'
    assert week['days']['2026-11-16'][0] == '10:30'
    assert week['days']['2026-11-16'][-1] == '16:30'
    assert all(text not in response.text for text in ('secret', 'internal note', 'Synthetic', '6900000000'))
    assert not env.mailer.sent and not env.llm.calls


def test_booking_week_closed_dates_duration_and_last_page(env):
    env.calendar.settings = replace(env.cfg, work_days=(0,), closed_dates=('2026-11-16',),
                                    booking_horizon_days=12, open_time=time(9, 15),
                                    close_time=time(11), appointment_minutes=45)
    initial = env.client.post('/availability', json={}).json()
    assert not initial['days']
    week = env.client.post('/availability', json={'day': initial['next']}).json()
    assert week['previous'] == initial['first'] and week['next'] is None
    assert week['last'] == '2026-11-24'
    assert week['days'] == {'2026-11-23': ['09:15', '10:00']}
    assert env.client.post('/availability', json={'day': '2026-11-23'}).json() == week


def test_booking_week_no_stale_times_or_unlisted_minutes(env, monkeypatch):
    wrong = post(env, booking={**FORM, 'start_iso': '2026-11-16T10:07'}).json()
    assert 'confirm_id' not in wrong and not env.memory.items
    assert '10:00' in env.client.post('/availability', json={}).json()['days']['2026-11-16']
    book(env)
    assert '10:00' not in env.client.post('/availability', json={}).json()['days']['2026-11-16']
    assert 'confirm_id' not in post(env, booking=FORM).json()
    def offline(*args, **kwargs):
        raise RuntimeError('private calendar failure')
    monkeypatch.setattr(env.calendar, 'events', offline)
    response = env.client.post('/availability', json={})
    assert response.status_code == 503 and 'private' not in response.text


def test_multiline_chat_preserves_line_breaks_and_form_has_no_minute_picker(env):
    html = env.client.get('/').text
    assert '<textarea id="message"' in html and 'datetime-local' not in html
    assert 'id="slotDays"' in html and 'id="slotTimes"' in html
    text = 'Πρώτη γραμμή\nΔεύτερη γραμμή'
    post(env, text)
    assert env.llm.calls[-1][-1]['content'] == text


def test_chat_repairs_invented_button_and_preserves_pending_proposal(env):
    env.llm.queue = [
        calls(('check_availability', {'date_iso': '2026-11-16'})),
        {'content': 'Παρακαλώ επιβεβαιώστε με το κουμπί που θα εμφανιστεί.'},
        calls(('create_calendar_event', FORM)),
    ]
    proposal = post(env, 'Synthetic Patient 6900000000 για έλεγχο Δευτέρα 10').json()
    assert 'Επιβεβαίωση' in proposal['response'] and 'booking_code' not in proposal
    assert 'κουμπί που' not in proposal['response']
    assert post(env, 'ναι').json()['confirm_id'] == proposal['confirm_id']
    assert not env.memory.items and not env.mailer.sent and len(env.llm.calls) == 3
    result = post(env, 'Επιβεβαίωση', confirm_id=proposal['confirm_id']).json()
    code = result['booking_code']
    assert result['action_completed'] and code in result['response']
    assert code == env.calendar.booking_code(next(iter(env.memory.items.values())))
    assert code in env.mailer.sent[0]['html']


def test_repeated_fictional_prompts_have_safe_alternative(env):
    env.llm.queue = [{'content': 'Πατήστε το κουμπί.'}, {'content': 'Κάντε κλικ για επιβεβαίωση.'}]
    response = post(env, 'ναι').json()
    assert 'φόρμα' in response['response'] and 'confirm_id' not in response
    assert 'openBooking' in env.client.get('/').text
    assert not env.memory.items and not env.mailer.sent


def test_name_comes_from_visitor_and_draft_uses_local_time(env):
    env.llm.queue = [calls(('create_calendar_event', {**FORM, 'patient_name': 'Doκιμή Προσομοίωση',
                                                     'start_iso': '2026-11-16T08:00:00Z'}))]
    result = post(env, 'Ονοματεπώνυμο Δοκιμή Προσομοίωσης, τηλέφωνο 6900000000 για έλεγχο Δευτέρα 10').json()
    assert result['booking_draft']['patient_name'] == 'Δοκιμή Προσομοίωσης'
    assert result['booking_draft']['start_iso'] == '2026-11-16T10:00'
    assert 'Δοκιμή Προσομοίωσης' in result['response']
    updated = post(env, booking={**result['booking_draft'], 'patient_name': 'Δοκιμή Αλλαγής'}).json()
    assert not post(env, confirm_id=result['confirm_id']).json()['action_completed']
    assert post(env, confirm_id=updated['confirm_id']).json()['action_completed']
    assert next(iter(env.memory.items.values()))['summary'].startswith('Δοκιμή Αλλαγής')


def test_fabricated_name_cannot_be_approved(env):
    env.llm.queue = [calls(('create_calendar_event', FORM))]
    result = post(env, 'Έλεγχος τη Δευτέρα στις 10, τηλέφωνο 6900000000').json()
    assert 'confirm_id' not in result and 'ονοματεπώνυμο' in result['response']


def test_direct_booking_bypasses_model_and_requires_explicit_approval(env):
    rid = str(uuid4())
    proposal = post(env, booking=FORM, request_id=rid).json()
    assert post(env, booking=FORM, request_id=rid).json() == proposal
    assert post(env, booking={**FORM, 'patient_name': 'Another'}, request_id=rid).status_code == 409
    assert post(env, booking=FORM, confirm_id=proposal['confirm_id']).status_code == 422
    assert not env.memory.items and not env.mailer.sent
    result = post(env, confirm_id=proposal['confirm_id']).json()
    assert re.fullmatch(r'[A-Z0-9]{6}', result['booking_code'])
    assert not post(env, confirm_id=proposal['confirm_id']).json()['action_completed']
    assert len(env.memory.items) == len(env.mailer.sent) == 1
    assert not env.llm.calls


def test_precheck_handles_taken_slot_invalid_data_and_invalidates_old_draft(env):
    original = post(env, booking=FORM).json()
    book(env)
    taken = post(env, booking=FORM).json()
    assert 'δεν είναι διαθέσιμη' in taken['response'] and 'confirm_id' not in taken
    assert 'confirm_id' not in post(env, booking={**FORM, 'patient_phone': 'bad phone'}).json()
    assert 'confirm_id' not in post(env, booking={**FORM, 'patient_name': '  '}).json()
    assert not post(env, confirm_id=original['confirm_id']).json()['action_completed']
    assert not env.mailer.sent


def test_mixed_codes_and_collision_retry(env, monkeypatch):
    from calendar_service import new_booking_code
    for _ in range(100):
        code = new_booking_code()
        assert re.fullmatch('[A-Z0-9]{6}', code) and not code.isdigit() and not code.isalpha()
    codes = iter(['ABC123', 'ABC123', 'XYZ987'])
    monkeypatch.setattr('calendar_service.new_booking_code', lambda: next(codes))
    assert book(env)['booking_code'] == 'ABC123'
    assert book(env, '2026-11-16T11:00')['booking_code'] == 'XYZ987'


def test_profile_uses_env_without_exposing_email_or_secrets():
    with patch.dict(os.environ, {'DEMO_MODE': 'true', 'COOKIE_SECURE': 'false',
                                 'CLINIC_NAME': 'Ιατρείο Α', 'DOCTOR_NAME': ' Δρ. Δοκιμή ',
                                 'DOCTOR_SPECIALTY': 'Ειδικότητα <Α>', 'DOCTOR_NOTIFICATION_EMAIL': 'internal@example.test'}, clear=True):
        cfg = Settings.from_env()
    app = create_app(cfg, llm=ScriptedLLM(), start_jobs=False)
    with TestClient(app) as client:
        profile = client.get('/config').json()
        assert profile['clinic_label'] == 'Ιατρείο Α · Δρ. Δοκιμή · Ειδικότητα <Α>'
        assert 'internal@example.test' not in str(profile) and cfg.session_secret not in str(profile)
        assert 'Ειδικότητα &lt;Α&gt;' in client.get('/privacy').text
        prompt = app.state.assistant.prompt(False)
        assert profile['doctor_name'] in prompt and profile['doctor_specialty'] in prompt
    assert Settings().clinic_label == 'Δοκιμαστικό Ιατρείο'


def test_report_opt_in_for_new_clinic():
    args = SimpleNamespace(send=False, preview=False)
    with patch.dict(os.environ, {'RENDER_SERVICE_TYPE': 'cron', 'RENDER_SERVICE_NAME': 'clinic-b-report'}, clear=True):
        assert not should_send(args)
        os.environ['MONTHLY_REPORT_ENABLED'] = 'true'
        assert should_send(args)
        args.preview = True
        assert not should_send(args)


def test_email_check_is_brief_private_and_idempotent(monkeypatch, caplog):
    sent = []
    mid = str(uuid4())
    def fake(request):
        if request.method == 'GET':
            assert request.url.path == '/emails/' + mid
            return httpx.Response(200, json={'last_event': 'delivered'})
        sent.append((request.headers['Idempotency-Key'], json.loads(request.content)))
        return httpx.Response(200, json={'id': mid})
    caplog.set_level('INFO', logger='uvicorn.error')
    monkeypatch.setattr('communications.time.sleep', lambda _: None)
    now = datetime.now(timezone.utc)
    with patch.dict(os.environ, render_env('OffVoice'), clear=True):
        mailer = Mailer(Settings.from_env(), httpx.MockTransport(fake))
        for value in ('', 'off', now.date().isoformat(), (now - timedelta(minutes=1)).isoformat(),
                      (now + timedelta(hours=2)).isoformat()):
            os.environ['EMAIL_TEST_UNTIL'] = value
            mailer.check_delivery()
        os.environ['EMAIL_TEST_UNTIL'] = (now + timedelta(minutes=5)).isoformat()
        os.environ['RENDER_SERVICE_TYPE'] = 'cron'
        mailer.check_delivery()
        os.environ['RENDER_SERVICE_TYPE'] = 'web'
        assert not sent
        mailer.check_delivery()
        mailer.check_delivery()
        assert len(sent) == 2 and sent[0] == sent[1]
        assert sent[0][1]['to'] == ['clinic@example.test'] and 'Δοκιμή' in sent[0][1]['subject']
        assert 'offvoice_mail_check delivered' in caplog.text and '@example.test' not in caplog.text
