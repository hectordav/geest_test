-- =====================================================================
-- RETO GEEST — Migración 0002: outbox transaccional de notificaciones
--
-- Mejora extra. El compromiso "notificar al archivar" deja de vivir en la
-- memoria del proceso y pasa a ser un dato durable, escrito en la MISMA
-- transacción que archiva la tarea. Si el contenedor muere entre el
-- archivado y el último reintento, el trabajo sigue existiendo.
-- =====================================================================

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'outbox_status') THEN
    CREATE TYPE outbox_status AS ENUM ('pending', 'delivered', 'failed');
  END IF;
END$$;

CREATE TABLE IF NOT EXISTS notification_outbox (
  id               BIGINT        GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  task_id          BIGINT        NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,

  -- Payload congelado en el momento del archivado. Si mañana cambia el
  -- título de la tarea, el webhook sigue reflejando lo que era verdad
  -- cuando ocurrió el evento.
  payload          JSONB         NOT NULL,
  target_url       TEXT          NOT NULL,   -- NOTIFY_URL vigente al encolar

  status           outbox_status NOT NULL DEFAULT 'pending',
  attempts         SMALLINT      NOT NULL DEFAULT 0,
  max_attempts     SMALLINT      NOT NULL DEFAULT 3,

  next_attempt_at  TIMESTAMPTZ   NOT NULL DEFAULT now(),
  locked_at        TIMESTAMPTZ   NULL,       -- worker que lo tomó (visibilidad operativa)
  locked_by        VARCHAR(64)   NULL,       -- instancia/hostname
  last_error       TEXT          NULL,

  created_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
  completed_at     TIMESTAMPTZ   NULL,

  -- Una tarea se archiva exactamente una vez => un solo trabajo por tarea.
  -- Esta restricción es la red de seguridad de la garantía "notificación
  -- enviada exactamente una vez": aunque un bug intentara encolar dos veces,
  -- el motor lo impide.
  CONSTRAINT uq_outbox_task UNIQUE (task_id),
  CONSTRAINT ck_outbox_attempts CHECK (attempts >= 0 AND attempts <= max_attempts),
  CONSTRAINT ck_outbox_terminal CHECK (
    (status = 'pending'   AND completed_at IS NULL) OR
    (status <> 'pending'  AND completed_at IS NOT NULL)
  )
);

-- Índice que sostiene el polling del worker: sólo filas realmente elegibles.
CREATE INDEX IF NOT EXISTS ix_outbox_claimable
  ON notification_outbox (next_attempt_at)
  WHERE status = 'pending';

-- Detección de trabajos zombis (worker que murió con el lock tomado).
CREATE INDEX IF NOT EXISTS ix_outbox_locked
  ON notification_outbox (locked_at)
  WHERE locked_at IS NOT NULL;

COMMENT ON TABLE notification_outbox IS
  'Patrón outbox: el trabajo de notificación se inserta en la misma transacción que archiva la tarea.';

-- ---------------------------------------------------------------------
-- Consulta de referencia del worker (documentada aquí a propósito: es la
-- pieza que hace que dos instancias no envíen el mismo webhook).
--
--   UPDATE notification_outbox SET
--          locked_at = now(), locked_by = $1, attempts = attempts + 1
--    WHERE id IN (
--          SELECT id FROM notification_outbox
--           WHERE status = 'pending' AND next_attempt_at <= now()
--           ORDER BY next_attempt_at
--           FOR UPDATE SKIP LOCKED
--           LIMIT $2)
--   RETURNING *;
--
-- SKIP LOCKED hace que cada worker se lleve filas distintas sin bloquearse.
-- ---------------------------------------------------------------------

COMMIT;
