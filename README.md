# Thryve Project

This project is a full-stack app for SOP retrieval and chat, running on a public DigitalOcean server.

---

## 🌐 Live Demo

**Access the app here:**  
🔗 [https://thryveclubs.pro/](https://thryveclubs.pro/)

---

# 🚀 Deploying Changes to Thryve Ops

To update the live Thryve Ops server, follow these steps:

## 1. Clone the Repository Locally

First, clone the repository to your local machine:

```bash
git clone https://github.com/dkandle77/thryve-project.git
cd thryve-project
```

Make your changes locally, then commit and push them to the remote repository:

```bash
git add .
git commit -m "Describe your changes"
git push
```

## 2. Connect to the DigitalOcean Server

SSH into the live server:

```bash
ssh root@161.35.13.244
```

## 3. Sync the Changes on the Server

Once connected, navigate to the project directory and pull the latest changes:

```bash
cd thryve-ops
git pull
```

Your changes are now deployed to the live server.

---

## 🔐 RBAC & Auth0 Configuration

1. Open the Auth0 dashboard for tenant `dev-imk3ks3pr5qozrin` and open the **Thryve Clubs API** (`https://thryveclubs.pro/api`).
2. Enable **RBAC** and leave "Add Permissions in the Access Token" disabled (tokens now carry a custom namespace instead).
3. Create roles named `super-admin`, `club-manager`, and `member`, assigning them to users as appropriate.
4. Add a post-login Action that copies `event.user.app_metadata` into the namespace `https://thryveclubs.pro/claims` with keys:
   - `site_role`: `super-admin` or `member`
   - `primary_club`: `{ club_id, club_slug }`
   - `club_roles`: array of objects `{ club_id?, club_slug?, role }`

The Action should write the structure to `event.accessToken[namespace]` so the backend can parse it.

---

## 🗄️ Database Migration Notes

Run the following SQL against each environment before deploying the new RBAC build:

```sql
ALTER TABLE users ADD COLUMN site_role ENUM('super-admin','member') NOT NULL DEFAULT 'member';
ALTER TABLE user_memberships MODIFY COLUMN role ENUM('member','manager') NOT NULL;
ALTER TABLE user_memberships DROP INDEX idx_memberships_club,
  ADD INDEX idx_memberships_club_role (club_id, role);
```

Seed at least one `super-admin` user and an example `club-manager` entry in `user_memberships` so the UI exposes the new tabs during validation.

---

## ✅ Verification Checklist

- Login as each role (super admin, club manager, member) and call `/auth/sync` to confirm the response includes `site_role` and the correct memberships.
- From the mobile app, confirm:
  - Members only see the **Home** tab and receive read-only messaging in the SOP browser.
  - Managers gain edit controls for clubs they manage.
  - Super admins see the **Admin** tab and can call maintenance endpoints.
- Run FastAPI tests (see `backend/tests/`) to ensure unauthorized combinations return HTTP 403.
- Inspect an issued access token with [jwt.io](https://jwt.io) and verify the `https://thryveclubs.pro/claims` payload contains the expected role data.
- Watch the backend logs for Qdrant/MySQL updates after SOP edits to ensure no permissions errors surface.
