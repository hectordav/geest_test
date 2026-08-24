# GEEST — API de gestión de trabajo (reto técnico)

## Estado actual del repo

**Implementación completa (bloques 1-5 de la spec) y verificada.** Material semilla
reorganizado (`db/migrations/`, `docs/uml/`, `PROMPT_CLAUDE_CODE.md`) más el código de la API.

- **Bloque 1 (esqueleto + capa de datos): hecho.** `src/config/env.ts`, `src/db/pool.ts`,
  `src/db/migrate.ts`, `src/http/errors.ts`, `src/app.ts`, `src/server.ts`, `GET /health`.
- **Bloque 2 (endpoints users + tasks): hecho.** Los 9 endpoints del contrato, incluida la
  transacción de archivado con `FOR UPDATE`.
- **Bloque 3 (confiabilidad): hecho.** Idempotencia en todos los POST
  (`src/http/idempotency.ts`, preHandler + onSend), notificaciones con reintentos y backoff
  exponencial (`src/modules/notifications/notifier.ts` + `outbox.ts`).
- **Bloque 4 (tests): hecho.** 19 tests, cubren los 12 casos de la spec (CRUD, validaciones,
  no-duplicación, concurrencia con `Promise.all`, idempotencia secuencial/paralela/conflicto,
  reintentos 5xx→5xx→200).
- **Mejora extra (outbox transaccional): hecho.** `db/migrations/0002_notification_outbox.sql`
  + `src/modules/notifications/outbox.ts` (worker con `FOR UPDATE SKIP LOCKED`).
- **Bloque 5 (despliegue): artefactos listos y verificados localmente** (`Dockerfile`,
  `render.yaml`, `docker build` + arranque contra Postgres real + flujo completo probados).
  **No desplegado a un proveedor real** — requiere que el usuario conecte una cuenta/repo; ver
  README.md § Despliegue.

Tests: `npm test` (22 en verde, requiere `TEST_DATABASE_URL`). Type-check: `npx tsc --noEmit`
(limpio). README final en `README.md` (se eliminó `README.draft.md`, ya superado).

**`api/openapi.yaml` es la fuente de verdad del contrato** (rutas, campos, códigos de error).
Viene acompañado de `scripts/proof.sh` — demostración en negro contra una API corriendo, 13
checks (concurrencia, idempotencia, catálogo de errores) — y de `docs/uml/concurrency-flow.svg`.

**Nota sobre `mejoras/` y `files (1).zip`:** aparecieron a mitad de sesión sin explicación;
preguntado, el usuario primero pidió ignorarlos y luego, en un mensaje posterior, pidió
aplicarlos al proyecto. Se aplicaron: `api/openapi.yaml`, `scripts/proof.sh` (con un bug de
bash 3.2 corregido, ver decisión 6 abajo) y los diagramas se copiaron a sus rutas finales; la
migración `db/migrations/0002_notification_outbox.sql` se **reemplazó** por la versión de
`mejoras/` (más completa) porque nunca se había desplegado a ningún entorno real — no violó la
regla de "no reescribir migraciones ya escritas". El contrato de respuesta de todos los
endpoints cambió para alinearse con ese `openapi.yaml` (ver sección "Contrato de la API" más
abajo, ya actualizada a la versión final). Los archivos `mejoras/` y `files (1).zip` en sí
siguen sin tocarse — solo se copió contenido puntual a sus ubicaciones dentro del proyecto.

## Decisiones tomadas durante la implementación (no estaban en la spec original)

Documentar esto en el README final — son el tipo de cosas que hay que defender en entrevista.

1. **TypeScript instalado es v7**, que eliminó `moduleResolution: "node"`. Se usa
   `"module": "Node16"` + `"moduleResolution": "Node16"` (ambos deben ir juntos; TS7 lo exige).
   CommonJS de facto vía `"type": "commonjs"` en `package.json`.
2. **`@testcontainers/postgresql` no funciona en esta máquina.** El contenedor de Postgres
   arranca y queda `healthy` en ~1s (verificado con `docker inspect`/`docker logs`), pero el
   wait-strategy interno de la librería (`inspectContainerUntilPortsExposed`) nunca detecta el
   puerto expuesto y agota siempre su timeout de 10s — es una incompatibilidad de esa librería
   con Docker Desktop 29.4.3 en esta máquina, no un problema de la infraestructura ni del
   esquema. Se removió la dependencia y se usa el fallback que la propia spec contempla:
   Postgres real vía `docker-compose.yml` (servicio `db`, puerto **5433** porque el 5432 ya lo
   ocupa un Postgres nativo local) + variable `TEST_DATABASE_URL` + `TRUNCATE ... RESTART
   IDENTITY CASCADE` entre tests (`tests/helpers/testDb.ts`). Antes de correr `npm test`:
   `docker compose up -d db` y exportar `TEST_DATABASE_URL` (ver `.env.example`).
3. **BIGINT como number, no string.** `pg` devuelve columnas `BIGINT` (OID 20) como string por
   defecto para no perder precisión. El contrato pide "IDs numéricos" y los IDs de este reto son
   autoincrementales pequeños, así que `src/db/pool.ts` registra un type parser global
   (`types.setTypeParser(20, ...)`) para que todos los IDs lleguen como `number` en el JSON.
4. **zod instalado es v4**; `.email()`/`.url()` encadenados siguen funcionando (verificado con
   tests), aunque la API "moderna" de v4 preferiría `z.email()`/`z.url()` a nivel top-level.
5. **Notificación de un solo intento en el bloque 2** (`src/modules/notifications/notifier.ts`):
   ya escribía en `notification_attempts` con el esquema final, pero sin retry/backoff — eso se
   agregó en el bloque de confiabilidad, y luego se reemplazó por completo por el outbox (ver
   más abajo) al aplicar `mejoras/`.
6. **Bug real encontrado en `scripts/proof.sh` (copiado de `mejoras/`):** bajo `set -u`,
   `"${k[@]}"` sobre un array vacío revienta con "unbound variable" en bash 3.2 (el default de
   macOS; esta máquina no tiene Homebrew bash instalado). Se corrigió la función `post()` en la
   copia del proyecto (`scripts/proof.sh`) evitando el array; `mejoras/proof.sh` se dejó igual.
7. **`notification_outbox` no tiene estado `processing`** (el enum de `mejoras/` es solo
   `pending|delivered|failed`). El worker (`src/modules/notifications/outbox.ts`) resuelve el
   "en curso" extendiendo `next_attempt_at` como *lease* de 6s al reclamar (por encima del
   timeout de 5s del intento): si el proceso muere a mitad de un envío, el trabajo vuelve a ser
   reclamable solo, sin necesitar un tercer estado. Esto no está en la migración SQL de
   `mejoras/` (que documenta la query de reclamo sin el lease) — es una decisión propia para que
   la garantía de "como mucho un intento en vuelo" sea real y no solo aspiracional.
8. **Consolas interactivas montadas en el propio servidor** (`src/docs.ts`): Swagger UI en
   `/docs` (default) y Scalar en `/docs/scalar`, ambas leyendo `api/openapi.yaml` en modo
   `static` de `@fastify/swagger` — nada de mantener el spec dos veces. `@scalar/fastify-api-
   reference` es un paquete ESM puro; como el proyecto es CommonJS (`"type": "commonjs"`), se
   importa con `await import(...)` dinámico en vez de `import ... from`, que hubiera fallado en
   tiempo de compilación (TS1479). Deliberadamente sin gatear por `NODE_ENV`: el punto de estas
   rutas es que el evaluador las use también contra el deploy real.

## Qué es esto

Reto técnico: construir una API REST de gestión de tareas. Se crean tareas, se asignan a uno
o varios usuarios, cada usuario marca su parte como terminada y cuando **todos** los asignados
terminaron, la tarea se archiva automáticamente y se notifica a un sistema externo vía webhook.

Las dos partes que realmente se evalúan son **concurrencia** (archivado exactamente una vez,
sin duplicados) e **idempotencia** (todos los POST protegidos con `Idempotency-Key`).

## Stack obligatorio

- Node.js 20+, TypeScript en modo `strict`.
- Fastify (Express solo si se justifica explícitamente por qué).
- PostgreSQL con `pg`, **SQL escrito a mano — sin ORM** (se necesita control explícito de
  transacciones, niveles de aislamiento y `FOR UPDATE`).
- Validación con zod.
- Tests con vitest + supertest contra Postgres real (`@testcontainers/postgresql` si hay
  Docker; si no, `TEST_DATABASE_URL` + `TRUNCATE ... RESTART IDENTITY CASCADE` entre tests).
- Dependencias mínimas: nada que no se pueda defender línea por línea en una entrevista.

## Estructura de carpetas esperada

```
src/
  app.ts                 # instancia Fastify, exportable para tests
  server.ts              # arranque HTTP + graceful shutdown
  config/env.ts          # validación de env con zod (falla al arrancar si falta algo)
  db/pool.ts             # pool de pg + helper withTransaction()
  db/migrate.ts          # runner de migraciones (lee db/migrations/*.sql en orden)
  http/errors.ts         # AppError + mapeo a códigos + error handler global
  http/idempotency.ts    # preHandler de idempotencia
  modules/users/         # routes.ts, service.ts, repository.ts, schemas.ts
  modules/tasks/
  modules/notifications/ # notifier.ts (retries), repository.ts
tests/
db/migrations/0001_init.sql   # YA EXISTE — no reescribir sin avisar; si hay un error real
                               # en el esquema, proponer 0003_*.sql en vez de tocarla
                               # (0002_notification_outbox.sql sí se reescribió una vez, antes
                               # de que existiera ningún deploy real — ver decisiones)
docs/uml/
api/openapi.yaml               # fuente de verdad del contrato
scripts/proof.sh                # demostración en vivo del contrato contra una API corriendo
```

## Modelo de datos

Seis tablas (`db/migrations/0001_init.sql` + `0002_notification_outbox.sql`):

- `users` — email `CITEXT` único (case-insensitive), validación de formato también a nivel BD.
- `tasks` — `status` enum `open|archived`; invariante por CHECK: `archived <=> archived_at NOT NULL`.
- `task_assignments` — puente N:M `users`↔`tasks` con `is_completed` propio; `UNIQUE(task_id, user_id)`
  resuelve la carrera de dos `assign` paralelos; índice parcial sobre filas pendientes acelera
  "¿queda alguien sin completar?".
- `notification_attempts` — bitácora de intentos de webhook, `UNIQUE(task_id, attempt_number)`.
- `idempotency_keys` — `UNIQUE(idempotency_key, endpoint)`; `state` `in_progress|completed`.
- `notification_outbox` — mejora extra (versión de `mejoras/`, ver más abajo): `payload` +
  `target_url` congelados al encolar, `status` enum `pending|delivered|failed`, `attempts`/
  `max_attempts`, `next_attempt_at` (también usado como lease de reclamo), `locked_at`/
  `locked_by` (visibilidad operativa), `UNIQUE(task_id)` — una tarea archiva una sola vez, así
  que solo puede haber un trabajo de notificación por tarea.

## Contrato de la API (`api/openapi.yaml` es la fuente de verdad)

Todas las respuestas JSON, IDs numéricos, fechas ISO-8601 UTC. **Las entidades se devuelven
directamente, sin envoltorio** (`POST /users` → `{id, ...}`, no `{user: {...}}`). Bodies de
request estrictos (`additionalProperties: false` en el spec ⇒ `.strict()` en los schemas zod).

| Método | Ruta | Éxito |
|---|---|---|
| POST | `/users` | 201 — `{name, lastName, email}` → `User` |
| POST | `/tasks` | 201 — `{title, description?}` → `Task` (status inicial `open`, `assignees: []`) |
| POST | `/tasks/:idTask/assign` | 200 — `{userIds: number[]}` (sin duplicados) → `{message, assigned, alreadyAssigned}` |
| POST | `/tasks/:idTask/complete` | 200 — `{userId}` → `{message, taskStatus, archived, remaining}` |
| GET | `/tasks` | 200 — filtro opcional `?status=open\|archived` → `Task[]` (con `assignees`, `pendingCount`) |
| GET | `/tasks/:idTask` | 200 — `Task` con `assignees` y `pendingCount` |
| GET | `/tasks/:idTask/notifications` | 200 — `{taskId, status, attempts}`; `status` = estado del outbox (`pending\|delivered\|failed\|not_applicable`) |
| GET | `/users` | 200 — `User[]` + `pendingTasks: TaskSummary[]` |
| GET | `/users/:idUser/tasks` | 200 — `TaskSummary[]` + `completedByUser`, `completedAt` |
| GET | `/health` | 200 — `{status, db, uptimeSeconds}` / 503 si falla `SELECT 1` |
| GET | `/docs`, `/docs/scalar` | Consolas interactivas ("try it out" real) generadas desde `api/openapi.yaml` vía `src/docs.ts` — Swagger UI y Scalar, no son parte del dominio |

Formato de error único: `{ "error": { "code", "message", "details"? } }`, con `details` como
`[{field, issue}]` en errores de validación, serializado **solo** por un error handler global
(ningún `res.send({error})` suelto en controladores).

Catálogo de códigos (respetar tal cual, incluido el status HTTP):

| code | HTTP |
|---|---|
| `VALIDATION_ERROR` | 400 |
| `USER_NOT_FOUND` | 404 |
| `TASK_NOT_FOUND` | 404 |
| `USER_NOT_ASSIGNED` | 409 |
| `TASK_ALREADY_ARCHIVED` | 409 |
| `EMAIL_ALREADY_EXISTS` | 409 |
| `IDEMPOTENCY_KEY_CONFLICT` | 409 |
| `IDEMPOTENT_REQUEST_IN_PROGRESS` | 409 |
| `INTERNAL_ERROR` | 500 (nunca filtrar stack traces) |

## Reglas de negocio no obvias

- Completar dos veces la misma participación → 200, sin cambios (idempotente por naturaleza).
- Asignar sobre una tarea archivada → `TASK_ALREADY_ARCHIVED`.
- Una tarea sin asignados no se archiva sola.
- Sin `Idempotency-Key` en el header, el POST se ejecuta sin protección (documentar, no bloquear).
- Email único a nivel de sistema, case-insensitive.
- Sin autenticación (fuera de alcance, declarado).
- No hay borrado de usuarios ni tareas (sin endpoints DELETE).
- `assign` valida **todos** los `userId` antes de insertar cualquiera (todo o nada) y usa
  `ON CONFLICT (task_id, user_id) DO NOTHING` para no duplicar asignaciones existentes.
- `userIds` duplicados en el mismo request de `assign` → `VALIDATION_ERROR` (no se deduplica en
  silencio; el contrato exige `uniqueItems`).
- Bodies con campos no declarados en el contrato → `VALIDATION_ERROR` (`.strict()` en zod).

## Idempotencia (todos los POST)

Clave lógica `(idempotency_key, endpoint)` con `endpoint = "MÉTODO /ruta/con/params"`.
`request_hash` = SHA-256 del body canonicalizado (claves ordenadas recursivamente).

1. `INSERT ... ON CONFLICT DO NOTHING RETURNING id` — si inserta, soy el dueño: ejecuto,
   guardo `response_status`/`response_body`, `state='completed'`.
2. Si no inserta, leo la fila: si `completed` y el hash coincide, devuelvo la respuesta
   guardada byte a byte. Si `in_progress`, hago polling (~50ms hasta 5s); si expira,
   `IDEMPOTENT_REQUEST_IN_PROGRESS`.
3. Si el handler falla con 5xx, borro la fila (permite reintento legítimo). Si falla con
   4xx determinista, guardo la respuesta (el error también es idempotente).
4. Header `Idempotent-Replay: true` en respuestas replicadas.
5. Body distinto con la misma key → `IDEMPOTENCY_KEY_CONFLICT`.

## Archivado sin duplicados (concurrencia)

Todo el `complete` en **una sola transacción**:

1. `SELECT id, status FROM tasks WHERE id = $1 FOR UPDATE` — serializa completes concurrentes
   de la misma tarea.
2. `UPDATE task_assignments SET is_completed=TRUE, completed_at=now() WHERE task_id=$1 AND
   user_id=$2 AND is_completed=FALSE`.
3. `UPDATE tasks SET status='archived', archived_at=now() WHERE id=$1 AND status='open' AND
   NOT EXISTS (pendientes) RETURNING ...` — la condición `status='open'` garantiza que solo
   una transacción reciba la fila.
4. Si el paso 3 devuelve fila, esa transacción (y solo esa) dispara la notificación
   **después del COMMIT** — nunca red con un lock tomado.

Test obligatorio: dos últimos `complete` en `Promise.all` → exactamente los intentos de un
solo envío en `notification_attempts`.

## Notificaciones con reintentos (outbox)

`enqueueNotification` inserta en `notification_outbox` **dentro de la misma transacción** que
archiva la tarea (`target_url` = `NOTIFY_URL` vigente en ese momento). Tras el COMMIT, un
empujón inmediato (`processOutboxOnce()`) más un poll periódico de 500ms (red de seguridad ante
reinicios) hacen que un worker reclame trabajos con `FOR UPDATE SKIP LOCKED` y los procese.

Cada intento: `POST` a `target_url` con `{taskId, title, archivedAt}` (ISO-8601 con `Z`),
timeout 5s (`AbortController`), reintenta en 5xx/timeout/error de red, **no** reintenta en 4xx.
Máx. `max_attempts` (3 por defecto), backoff 1s/2s/4s + jitter, reprogramado en `next_attempt_at`
y empujado con un `setTimeout` propio (no depende solo del poll). Cada intento se persiste en
`notification_attempts`; el job pasa a `delivered`/`failed` en `notification_outbox` cuando
termina. El envío es asíncrono respecto al request HTTP (`/complete` responde de inmediato).

## Despliegue

- Dockerfile multi-stage + `render.yaml` (o equivalente).
- Migraciones automáticas al arrancar (`npm run migrate && node dist/server.js`), idempotentes.
- `GET /health` verifica BD (`SELECT 1`) → 200/503.
- `.env.example`: `DATABASE_URL`, `NOTIFY_URL`, `PORT`, `NODE_ENV`, `LOG_LEVEL`. Nunca commitear `.env`.

## Cómo trabajar en este repo

- Incremental: esqueleto y capa de datos → endpoints → concurrencia → tests → despliegue.
  Correr los tests y mostrar el resultado antes de avanzar de bloque. No seguir si el bloque
  anterior no está en verde.
- No escribir muchos archivos de golpe: bloque → tests → mostrar → seguir.
- Comentarios en código solo donde expliquen el *porqué* (concurrencia, locks, idempotencia);
  nunca comentarios que repitan el código.
- Toda decisión no obvia debe quedar en el README (se defiende en entrevista).
- Ante ambigüedad del enunciado: decidir, documentarlo en una línea, seguir — no preguntar.
- README final máximo 2 páginas: cómo correr local, decisiones técnicas y justificación,
  supuestos, funcionalidades recortadas, mejora extra explicada, URL de despliegue, ejemplos
  `curl` del flujo completo.
