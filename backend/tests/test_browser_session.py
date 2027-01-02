import asyncio
import time
from types import SimpleNamespace
from unittest.mock import Mock

import httpx
import jwt
import pytest

import browser_session as bs
import dependencies
import main
from routers import auth

ORIGIN = 'https://portal.example'
HEADERS = {'origin': ORIGIN, 'x-aether-browser': '1'}


def test_cookie_session_round_trip(monkeypatch, tmp_path):
    monkeypatch.setattr(bs.settings, 'APP_FRONTEND_URL', ORIGIN)
    monkeypatch.setattr('rate_limit._DB', tmp_path / 'session.sqlite')
    monkeypatch.setattr(auth, 'forget_session', Mock())
    identity = SimpleNamespace(id='test', email='qa@example.org', user_metadata={})
    token = jwt.encode({'sub': 'test', 'email': identity.email, 'exp': int(time.time())+900,
                        'user_metadata': {'other': 'must-stay-private'}}, 'x'*32)
    session = SimpleNamespace(access_token=token, refresh_token='test-refresh')
    client = Mock()
    client.auth.sign_in_with_password.return_value = SimpleNamespace(session=session, user=identity)
    client.auth.refresh_session.return_value = SimpleNamespace(session=session, user=identity)
    client.auth.verify_otp.return_value = SimpleNamespace(session=session, user=identity)
    monkeypatch.setattr(auth, 'get_auth_client', lambda: client)
    monkeypatch.setattr(dependencies, '_cached_identity', lambda value: identity if value == token else None)

    async def check():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app),
                                     base_url='https://api.example', headers=HEADERS) as c:
            assert not (await c.post('/auth/session/probe')).json()['supported']
            assert (await c.post('/auth/session/probe')).json()['supported']
            body = {'email': identity.email, 'password': 'testing-password'}
            refused = await c.post('/auth/login', json=body, headers={'origin': 'https://other.invalid'})
            assert refused.status_code == 403
            client.auth.sign_in_with_password.assert_not_called()
            for path, data in [('/auth/login', body),
                               ('/auth/verify-signup', {'email': identity.email, 'code':'012345'}),
                               ('/auth/refresh', {'refresh_token':'cookie'})]:
                res = await c.post(path, json=data)
                assert res.status_code == 200
                assert token not in res.text and 'test-refresh' not in res.text
                assert 'must-stay-private' not in res.text
                cookies = res.headers.get_list('set-cookie')
                assert len(cookies) == 2
                for cookie in cookies:
                    assert all(flag in cookie for flag in ['HttpOnly','Secure','SameSite=None','Partitioned'])
                nonce = res.json()['browser_session']['nonce']
                c.headers['X-Aether-Session'] = nonce
                assert (await c.get('/auth/me')).status_code == 200
                assert (await c.get('/auth/me', headers={'X-Aether-Session':'0'*32})).status_code == 401
                assert (await c.get('/auth/me', headers={'origin':'https://other.invalid'})).status_code == 403
            client.auth.refresh_session.assert_called_once_with('test-refresh')
            assert (await c.post('/auth/logout')).status_code == 200
            assert bs.ACCESS not in c.cookies and bs.REFRESH not in c.cookies
            assert (await c.get('/auth/me')).status_code == 401
            c.headers.clear()
            legacy = await c.post('/auth/login', json=body)
            assert legacy.json()['access_token'] == token
            denied = await c.post('/auth/session/migrate', headers={'Authorization':'Bearer '+token}, json={})
            assert denied.status_code == 400 and token not in denied.text
            migrated = await c.post('/auth/session/migrate', headers={**HEADERS,'Authorization':'Bearer '+token},
                                    json={'refresh_token':'test-refresh'})
            assert migrated.status_code == 200 and token not in migrated.text
            assert bs.ACCESS in c.cookies
    asyncio.run(check())


@pytest.mark.parametrize('status', [402, 429, 400])
def test_groq_billing_block_stops_fallback(monkeypatch, status):
    from services import ai_service as ai
    from unittest.mock import AsyncMock
    monkeypatch.setattr(ai.settings, 'GROQ_API_KEY', 'test')
    monkeypatch.setattr(ai.settings, 'OPENAI_API_KEY', 'test')
    monkeypatch.setattr(ai.chatgpt_local, 'is_connected', lambda: False)
    monkeypatch.setattr(ai, 'reserve', Mock())
    fake = AsyncMock()
    fake.__aenter__.return_value.post.return_value = httpx.Response(status, text='blocked_api_access')
    monkeypatch.setattr(ai.httpx, 'AsyncClient', lambda **kw: fake)
    result = asyncio.run(ai.analyze_incident({'title':'test'}))
    assert result['explanation']
    assert fake.__aenter__.return_value.post.await_count == 1
