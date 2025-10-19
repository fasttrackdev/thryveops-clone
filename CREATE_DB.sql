-- This is the file that I used to create the DB. It is not actually used here but this is a reference in case
-- the database has to be destroyed and reinitialized
-- log in with:

-- mysql \
--   --user=doadmin \
--   --password={see digitalocean.com} \
--   --host=thryve-db-mysql-nyc1-88379-do-user-24112646-0.l.db.ondigitalocean.com \
--   --port=25060 \
--   --ssl-mode=REQUIRED \
--   --ssl-ca=./ca-certificate.crt \
--   defaultdb

-- run with: source CREATE_DB.sql

-- Recommended once per session
SET NAMES utf8mb4 COLLATE utf8mb4_0900_ai_ci;

-- 1) Core identity
CREATE TABLE IF NOT EXISTS users (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  auth0_sub       VARCHAR(128)    NOT NULL,              -- e.g. "auth0|abc123"
  email           VARCHAR(320)    NULL,
  name            VARCHAR(255)    NULL,
  avatar_url      TEXT            NULL,
  profile_json    JSON            NOT NULL DEFAULT (JSON_OBJECT()),
  site_role       ENUM('super-admin','member') NOT NULL DEFAULT 'member',
  created_at      DATETIME(6)     NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  last_login_at   DATETIME(6)     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_users_auth0_sub (auth0_sub),
  UNIQUE KEY uq_users_email (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 2) Tenants (clubs)
CREATE TABLE IF NOT EXISTS clubs (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  slug            VARCHAR(120)    NOT NULL,              -- "pine-hills-gc"
  name            VARCHAR(255)    NOT NULL,
  created_at      DATETIME(6)     NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (id),
  UNIQUE KEY uq_clubs_slug (slug)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 3) User memberships (user can belong to multiple clubs with different roles)
CREATE TABLE IF NOT EXISTS user_memberships (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id         BIGINT UNSIGNED NOT NULL,
  club_id         BIGINT UNSIGNED NOT NULL,
  role            ENUM('member','manager') NOT NULL,
  is_primary      BOOLEAN         NOT NULL DEFAULT FALSE,
  created_at      DATETIME(6)     NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (id),
  UNIQUE KEY uq_user_club (user_id, club_id),
  KEY idx_memberships_user (user_id),
  KEY idx_memberships_club_role (club_id, role),
  CONSTRAINT fk_memberships_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_memberships_club FOREIGN KEY (club_id) REFERENCES clubs(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 4) Signup allowlists per club
CREATE TABLE IF NOT EXISTS club_signup_allowlist (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  club_id         BIGINT UNSIGNED NOT NULL,
  email           VARCHAR(255)    NOT NULL,
  created_at      DATETIME(6)     NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (id),
  UNIQUE KEY uq_signup_allowlist_club_email (club_id, email),
  KEY idx_signup_allowlist_club (club_id),
  CONSTRAINT fk_signup_allowlist_club FOREIGN KEY (club_id) REFERENCES clubs(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 5) Conversations (scoped to user and optionally a club)
CREATE TABLE IF NOT EXISTS conversations (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id         BIGINT UNSIGNED NOT NULL,
  club_id         BIGINT UNSIGNED NULL,
  title           VARCHAR(255)    NULL,
  status          ENUM('active','archived','deleted') NOT NULL DEFAULT 'active',
  metadata        JSON            NOT NULL DEFAULT (JSON_OBJECT()),
  created_at      DATETIME(6)     NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at      DATETIME(6)     NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  PRIMARY KEY (id),
  KEY idx_conversations_user (user_id),
  KEY idx_conversations_club (club_id),
  CONSTRAINT fk_conversations_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_conversations_club FOREIGN KEY (club_id) REFERENCES clubs(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 6) Messages (append-only log)
CREATE TABLE IF NOT EXISTS messages (
  id                 BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  conversation_id    BIGINT UNSIGNED NOT NULL,
  author_role        ENUM('user','assistant','system','tool') NOT NULL,
  content            MEDIUMTEXT      NOT NULL,                 -- MEDIUMTEXT ~16MB
  tokens_in          INT             NULL,
  tokens_out         INT             NULL,
  metadata           JSON            NOT NULL DEFAULT (JSON_OBJECT()),
  created_at         DATETIME(6)     NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (id),
  KEY idx_messages_conv_created (conversation_id, created_at),
  CONSTRAINT fk_messages_conversation FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 7) Optional: per-user settings
CREATE TABLE IF NOT EXISTS user_settings (
  user_id        BIGINT UNSIGNED NOT NULL,
  locale         VARCHAR(16)     NOT NULL DEFAULT 'en-US',
  time_zone      VARCHAR(64)     NOT NULL DEFAULT 'America/Denver',
  notifications  JSON            NOT NULL DEFAULT (JSON_OBJECT()),
  updated_at     DATETIME(6)     NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  PRIMARY KEY (user_id),
  CONSTRAINT fk_settings_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 8) Optional: integrations per club
CREATE TABLE IF NOT EXISTS club_integrations (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  club_id       BIGINT UNSIGNED NOT NULL,
  provider      VARCHAR(64)     NOT NULL,                     -- 'openai','qdrant','intercom',...
  config        JSON            NOT NULL DEFAULT (JSON_OBJECT()),
  created_at    DATETIME(6)     NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (id),
  UNIQUE KEY uq_club_provider (club_id, provider),
  KEY idx_integrations_club (club_id),
  CONSTRAINT fk_integrations_club FOREIGN KEY (club_id) REFERENCES clubs(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 9) First-login upsert pattern (run from your backend with parameters)
-- Ensures a single row per Auth0 identity and refreshes email/name/last_login_at.
-- (Example with named params; adapt to your library.)
-- INSERT INTO users (auth0_sub, email, name, last_login_at)
-- VALUES (:sub, :email, :name, CURRENT_TIMESTAMP(6))
-- ON DUPLICATE KEY UPDATE
--   email = VALUES(email),
--   name = VALUES(name),
--   last_login_at = VALUES(last_login_at);
