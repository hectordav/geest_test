-- =====================================================================
-- RETO GEEST — Migración 0001: esquema inicial
-- Motor: PostgreSQL 14+
-- Ejecutar:  psql "$DATABASE_URL" -f db/migrations/0001_init.sql
-- =====================================================================

BEGIN;

-- citext permite unicidad de email case-insensitive sin normalizar a mano.
-- Si el proveedor no permite extensiones, sustituir por TEXT + índice
-- UNIQUE sobre lower(email).
CREATE EXTENSION IF NOT EXISTS citext;

-- ---------------------------------------------------------------------
-- Tipos
-- ---------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'task_status') THEN
    CREATE TYPE task_status AS ENUM ('open', 'archived');
  END IF;
END$$;

-- ---------------------------------------------------------------------
-- users
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name        VARCHAR(120)  NOT NULL,
  last_name   VARCHAR(120)  NOT NULL,
  email       CITEXT        NOT NULL,
  created_at  TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ   NOT NULL DEFAULT now(),

  CONSTRAINT uq_users_email       UNIQUE (email),
  CONSTRAINT ck_users_name_len    CHECK (length(btrim(name)) > 0),
  CONSTRAINT ck_users_lastname_len CHECK (length(btrim(last_name)) > 0),
  -- Validación de formato en BD como última línea de defensa.
  -- La validación "de negocio" vive en la capa de aplicación (zod).
  CONSTRAINT ck_users_email_format CHECK (email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$')
);

-- ---------------------------------------------------------------------
-- tasks
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tasks (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  title        VARCHAR(200) NOT NULL,
  description  TEXT         NULL,
  status       task_status  NOT NULL DEFAULT 'open',
  archived_at  TIMESTAMPTZ  NULL,
  created_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),

  CONSTRAINT ck_tasks_title_len CHECK (length(btrim(title)) > 0),
  -- Invariante: archived <=> archived_at no nulo.
  CONSTRAINT ck_tasks_archived_consistency CHECK (
    (status = 'archived' AND archived_at IS NOT NULL) OR
    (status = 'open'     AND archived_at IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS ix_tasks_status ON tasks (status);

-- ---------------------------------------------------------------------
-- task_assignments  (tabla puente N:M users <-> tasks, con estado propio)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS task_assignments (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  task_id       BIGINT      NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  user_id       BIGINT      NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  is_completed  BOOLEAN     NOT NULL DEFAULT FALSE,
  completed_at  TIMESTAMPTZ NULL,
  assigned_at   TIMESTAMPTZ NOT NULL DEFAULT now(),

  -- Garantiza "no duplicar la relación" a nivel de motor, no de aplicación:
  -- resuelve la carrera de dos POST /assign paralelos.
  CONSTRAINT uq_assignment_task_user UNIQUE (task_id, user_id),
  CONSTRAINT ck_assignment_completed_consistency CHECK (
    (is_completed AND completed_at IS NOT NULL) OR
    (NOT is_completed AND completed_at IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS ix_assignments_user ON task_assignments (user_id);
-- Acelera la pregunta clave: "¿queda alguien pendiente en esta tarea?"
CREATE INDEX IF NOT EXISTS ix_assignments_task_pending
  ON task_assignments (task_id) WHERE is_completed = FALSE;

-- ---------------------------------------------------------------------
-- notification_attempts  (bitácora de intentos de webhook)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS notification_attempts (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  task_id         BIGINT      NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  attempt_number  SMALLINT    NOT NULL,
  http_status     SMALLINT    NULL,          -- NULL = no hubo respuesta (timeout / DNS / conexión)
  succeeded       BOOLEAN     NOT NULL DEFAULT FALSE,
  error_message   TEXT        NULL,
  duration_ms     INTEGER     NULL,
  request_body    JSONB       NOT NULL,      -- payload exacto enviado (auditoría)
  attempted_at    TIMESTAMPTZ NOT NULL DEFAULT now(),

  -- Evita registrar dos veces el mismo intento si el worker se reintenta.
  CONSTRAINT uq_attempt_task_number UNIQUE (task_id, attempt_number),
  CONSTRAINT ck_attempt_number_range CHECK (attempt_number BETWEEN 1 AND 3)
);

CREATE INDEX IF NOT EXISTS ix_attempts_task ON notification_attempts (task_id, attempt_number);

-- ---------------------------------------------------------------------
-- idempotency_keys
-- ---------------------------------------------------------------------
-- state = 'in_progress' -> hay un request en vuelo; un duplicado paralelo
--                          debe esperar (poll) hasta que pase a 'completed'.
-- state = 'completed'   -> se replica la respuesta almacenada tal cual.
CREATE TABLE IF NOT EXISTS idempotency_keys (
  id               BIGINT       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idempotency_key  VARCHAR(255) NOT NULL,
  endpoint         VARCHAR(255) NOT NULL,   -- p. ej. 'POST /tasks/42/complete'
  request_hash     CHAR(64)     NOT NULL,   -- SHA-256 del body canonicalizado
  state            VARCHAR(16)  NOT NULL DEFAULT 'in_progress',
  response_status  SMALLINT     NULL,
  response_body    JSONB        NULL,
  created_at       TIMESTAMPTZ  NOT NULL DEFAULT now(),
  completed_at     TIMESTAMPTZ  NULL,
  expires_at       TIMESTAMPTZ  NOT NULL DEFAULT (now() + INTERVAL '24 hours'),

  -- El INSERT que gana esta unicidad es el único que ejecuta la operación.
  CONSTRAINT uq_idempotency_key_endpoint UNIQUE (idempotency_key, endpoint),
  CONSTRAINT ck_idempotency_state CHECK (state IN ('in_progress', 'completed'))
);

CREATE INDEX IF NOT EXISTS ix_idempotency_expires ON idempotency_keys (expires_at);

-- ---------------------------------------------------------------------
-- updated_at automático
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_users_updated_at ON users;
CREATE TRIGGER trg_users_updated_at
  BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_tasks_updated_at ON tasks;
CREATE TRIGGER trg_tasks_updated_at
  BEFORE UPDATE ON tasks
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

COMMIT;
