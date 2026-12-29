"""Transfer checks, using simulated providers exclusively."""
import json
import os
import sys
from unittest.mock import patch
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from calendar_service import CalendarService, private
from communications import DemoMailer
from demo import MemoryCalendar
from main import create_app
import monthly_report
from settings import Settings, LEGACY_SENDER
from test_offvoice import book, calls, env, post, ScriptedLLM


def render_env(service, cron=False):
    return {
        'RENDER_SERVICE_NAME': service, 'RENDER_SERVICE_TYPE': 'cron' if cron else 'web',
        'RENDER_EXTERNAL_URL': 'https://offvoice.example.test' if not cron else '',
        'CALENDAR_ID': 'synthetic', 'DOCTOR_NOTIFICATION_EMAIL': 'clinic@example.test',
        'RESEND_API_KEY': 'synthetic', 'GROQ_API_KEY': 'synthetic',
        'GOOGLE_CREDENTIALS' if cron else 'GOOGLE_CREDENTIALS_JSON': json.dumps({
            'client_email': 'service@example.test', 'token_uri': 'https://example.test/token',
            'private_key': 'synthetic-key'
        }),
    }


@pytest.mark.parametrize('service', ['OffVoice', 'OffVoiceTestArea'])
def test_existing_web_environment_starts(service):
    with patch.dict(os.environ, render_env(service), clear=True):
        cfg = Settings.from_env()
        cfg.validate()
        assert cfg.email_from == LEGACY_SENDER
        assert cfg.doctor_email == 'clinic@example.test'
        assert cfg.calendar_id == 'synthetic'
        assert cfg.public_origin == 'https://offvoice.example.test'
        memory = MemoryCalendar()
        app = create_app(cfg, calendar=CalendarService(cfg, lambda: memory),
                         llm=ScriptedLLM(), mailer=DemoMailer(), start_jobs=False)
        with TestClient(app, base_url=cfg.public_origin) as client:
            assert client.get('/health').json()['mode'] == 'configured'
            assert 'εικονικά' in client.get('/config').json()['privacy_summary']
            assert 'id="confirm"' in client.get('/').text
            assert client.post('/chat', json={'message': 'Γεια σας'}, headers={'Origin': cfg.public_origin}).is_success
            assert client.get('/static/app.js').is_success


@pytest.mark.parametrize('scheduled,preview,count', [(True,False,1),(True,True,0),(False,False,0)])
def test_monthly_command_respects_existing_schedule(monkeypatch, scheduled, preview, count):
    cfg = render_env('offvoice-monthly-report', cron=scheduled)
    if scheduled:
        del cfg['GROQ_API_KEY']
    mail = DemoMailer()
    memory = MemoryCalendar()
    monkeypatch.setattr(monthly_report, 'Mailer', lambda settings: mail)
    monkeypatch.setattr(monthly_report, 'CalendarService', lambda settings: CalendarService(settings, lambda: memory))
    monkeypatch.setattr('dotenv.load_dotenv', lambda: None)
    monkeypatch.setattr(sys, 'argv', ['monthly_report.py'] + (['--preview'] if preview else []))
    with patch.dict(os.environ, cfg, clear=True):
        monthly_report.main()
    assert len(mail.sent) == count
    if count:
        assert 'Μηνιαία αναφορά' in mail.sent[0]['subject']


def proposal(env, hour='15:00'):
    args = dict(patient_name='Synthetic Patient', patient_phone='6900000000',
                visit_type='Έλεγχος', start_iso='2026-11-16T' + hour)
    env.llm.queue = [calls(('create_calendar_event', args))]
    result = post(env, f'Synthetic Patient 6900000000 για έλεγχο Δευτέρα {hour}').json()
    assert not result['action_completed']
    return result['confirm_id']


def test_confirm_scoped_to_session_retries_and_mail(env):
    token = proposal(env)
    assert not env.memory.items and not env.mailer.sent
    other = TestClient(env.app)
    other.get('/')
    assert not other.post('/chat', json={'message': 'Ναι', 'confirm_id': token}).json()['action_completed']
    rid = str(uuid4())
    result = post(env, 'Ναι', confirm_id=token, request_id=rid).json()
    assert result['action_completed']
    assert post(env, 'Ναι', confirm_id=token, request_id=rid).json() == result
    assert not post(env, 'Ναι', confirm_id=token).json()['action_completed']
    assert len(env.memory.items) == len(env.mailer.sent) == 1
    mail = env.mailer.sent[0]
    assert mail['subject'] == 'OffVoice · Νέο ραντεβού'
    assert 'calendar.google.com' in mail['html']
    assert private(next(iter(env.memory.items.values())))['ov_notify_pending'] == 'no'


def test_slot_rechecked_after_preview_and_no_false_email(env):
    token = proposal(env)
    book(env, '2026-11-16T15:00')
    result = post(env, 'Επιβεβαίωση', confirm_id=token).json()
    assert not result['action_completed'] and 'δεν είναι διαθέσιμη' in result['response']
    assert not env.mailer.sent and len(env.memory.items) == 1


def test_reset_or_new_question_invalidates_proposal(env):
    first = proposal(env)
    post(env, 'Άκυρο')
    assert not post(env, 'Ναι', confirm_id=first).json()['action_completed']
    second = proposal(env)
    env.client.post('/reset', json={})
    assert not post(env, 'Ναι', confirm_id=second).json()['action_completed']
    assert not env.memory.items and not env.mailer.sent


def test_no_free_text_confirmation(env):
    env.llm.queue = [{'content':'Το ραντεβού σας επιβεβαιώθηκε για τη Δευτέρα.'}]
    response = post(env, 'Τι έγινε;').json()
    assert not response['action_completed'] and 'επιβεβαιώθηκε' not in response['response']


def test_afternoon_is_included_and_filterable(env):
    day = '2026-11-16'
    am, pm, all_slots = [env.calendar.available(day, period)['available_starts']
                          for period in ('morning', 'afternoon', 'all')]
    assert len(all_slots) == 16 and am + pm == all_slots
    assert pm[0].startswith(day+'T13:00') and pm[-1].startswith(day+'T16:30')


def test_cancel_notification_is_retained_without_contact_details(env):
    booking = book(env)
    env.calendar.cancel(booking['booking_code'], uuid4().hex)
    assert 'Synthetic Patient' not in json.dumps(env.memory.items)
    env.jobs.flush_notifications()
    assert {m['subject'] for m in env.mailer.sent} == {'OffVoice · Νέο ραντεβού', 'OffVoice · Ακύρωση ραντεβού'}


def test_change_time_requires_confirmation_and_preserves_original_if_busy(env):
    a = book(env)
    env.llm.queue = [calls(('reschedule_calendar_event', {
        'booking_code':a['booking_code'], 'start_iso':'2026-11-16T12:00'}))]
    result = post(env, 'Μεταφορά στις 12:00 ' + a['booking_code']).json()
    assert not result['action_completed']
    book(env, '2026-11-16T12:00')
    assert not post(env, 'Ναι', confirm_id=result['confirm_id']).json()['action_completed']
    assert env.calendar.find(a['booking_code'])['start'] == a['start']
    assert not env.mailer.sent
