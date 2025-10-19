from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from backend import main


@pytest.mark.parametrize(
    "raw,expected",
    [
        ("super-admin", "super-admin"),
        ("Super Admin", "super-admin"),
        ("super_admin", "super-admin"),
        ("superadmin", "super-admin"),
        (None, "member"),
        ("member", "member"),
    ],
)
def test_normalize_site_role_variants(raw, expected):
    assert main._normalize_site_role(raw) == expected


client = TestClient(main.app)


@pytest.fixture(autouse=True)
def reset_overrides():
    original_overrides = dict(main.app.dependency_overrides)
    original_pool = getattr(main.app.state, "db_pool", None)
    original_search = main.qdrant_client.search
    original_loader = main.load_sops_from_db_and_upsert
    original_delete_user = main._delete_user
    yield
    main.app.dependency_overrides = original_overrides
    main.app.state.db_pool = original_pool
    main.qdrant_client.search = original_search
    main.load_sops_from_db_and_upsert = original_loader
    main._delete_user = original_delete_user


def _context(**overrides):
    base = {
        "site_role": "member",
        "member_club_ids": {1},
        "manager_club_ids": set(),
        "primary_club_id": 1,
        "memberships": [{"club_id": 1, "role": "member", "is_primary": 1}],
        "user": {"id": 123, "site_role": "member"},
        "claims": {},
        "custom_claims": {},
    }
    base.update(overrides)
    return base


@pytest.mark.parametrize("site_role", ["member", "club-manager"])
def test_admin_reindex_forbidden_for_non_super_admin(site_role):
    async def override_context():
        return _context(site_role=site_role)

    main.app.state.db_pool = object()
    main.app.dependency_overrides[main.get_auth_context] = override_context

    response = client.post("/admin/reindex")
    assert response.status_code == 403
    assert response.json()["detail"] in {"insufficient_site_role"}


def test_admin_ai_usage_forbidden_for_non_super_admin():
    async def override_context():
        return _context(site_role="member")

    main.app.dependency_overrides[main.get_auth_context] = override_context
    response = client.get("/admin/ai-usage")
    assert response.status_code == 403


def test_admin_reindex_allowed_for_super_admin():
    async def override_context():
        return _context(site_role="super-admin")

    async def fake_loader(_pool):
        fake_loader.called = True

    fake_loader.called = False
    main.app.state.db_pool = object()
    main.app.dependency_overrides[main.get_auth_context] = override_context
    main.load_sops_from_db_and_upsert = fake_loader

    response = client.post("/admin/reindex")
    assert response.status_code == 200
    assert response.json()["ok"] is True
    assert fake_loader.called is True


def test_member_cannot_search_other_club():
    async def override_context():
        return _context(member_club_ids={1}, primary_club_id=1)

    main.app.dependency_overrides[main.get_auth_context] = override_context
    response = client.post("/search", params={"club_id": 99}, json={"query": "test"})
    assert response.status_code == 403
    assert response.json()["detail"] == "club_access_denied"


def test_manager_can_search_managed_club():
    async def override_context():
        return _context(
            member_club_ids={5},
            manager_club_ids={5},
            primary_club_id=5,
            memberships=[{"club_id": 5, "role": "manager", "is_primary": 1}],
        )

    class DummyResult(SimpleNamespace):
        pass

    dummy = DummyResult(payload={"text": "Example SOP", "sop_id": 42}, score=0.98)

    def fake_search(**kwargs):
        fake_search.called = True
        return [dummy]

    fake_search.called = False
    main.qdrant_client.search = lambda *args, **kwargs: fake_search(**kwargs)
    main.app.dependency_overrides[main.get_auth_context] = override_context

    response = client.post("/search", params={"club_id": 5}, json={"query": "rain"})
    assert response.status_code == 200
    assert response.json()[0]["text"] == "Example SOP"
    assert fake_search.called is True


def test_admin_users_forbidden_for_non_super_admin():
    async def override_context():
        return _context(site_role="member")

    main.app.dependency_overrides[main.get_auth_context] = override_context
    response = client.get("/admin/users")
    assert response.status_code == 403


def test_admin_update_membership_forbidden_for_non_super_admin():
    async def override_context():
        return _context(site_role="member")

    main.app.dependency_overrides[main.get_auth_context] = override_context
    response = client.put(
        "/admin/users/123/memberships",
        json={"club_id": 1, "role": "manager"},
    )
    assert response.status_code == 403


def test_admin_delete_user_forbidden_for_non_super_admin():
    async def override_context():
        return _context(site_role="member")

    main.app.dependency_overrides[main.get_auth_context] = override_context
    response = client.delete("/admin/users/555")
    assert response.status_code == 403


def test_admin_delete_user_cannot_delete_self():
    async def override_context():
        return _context(site_role="super-admin", user={"id": 99, "site_role": "super-admin"})

    main.app.dependency_overrides[main.get_auth_context] = override_context
    response = client.delete("/admin/users/99")
    assert response.status_code == 400
    assert response.json()["detail"] == "cannot_delete_self"


def test_admin_delete_user_allowed_for_super_admin():
    async def override_context():
        return _context(site_role="super-admin", user={"id": 1, "site_role": "super-admin"})

    async def fake_delete(pool, user_id):
        fake_delete.called_with = (pool, user_id)
        return True

    fake_delete.called_with = None
    main.app.state.db_pool = object()
    main._delete_user = fake_delete
    main.app.dependency_overrides[main.get_auth_context] = override_context

    response = client.delete("/admin/users/777")
    assert response.status_code == 200
    assert response.json()["deleted_user_id"] == 777
    assert fake_delete.called_with == (main.app.state.db_pool, 777)
