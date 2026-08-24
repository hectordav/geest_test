# Reto GEEST — API de gestión de trabajo

**API en producción:** https://geest.spreadmonitorvenezuela.com · **Health check:** https://geest.spreadmonitorvenezuela.com/health
**Contrato:** [`api/openapi.yaml`](api/openapi.yaml) — fuente de verdad de rutas, campos y códigos de error.

## Consola interactiva ("probarlo como Postman" desde el navegador)

Con el servidor corriendo (local o desplegado), dos consolas — generadas 100% desde
`api/openapi.yaml`, sin mantenimiento aparte — permiten ejecutar cada endpoint contra el
backend real y ver la respuesta real, sin instalar nada:

- **`/docs`** — Swagger UI (el estándar más reconocido; botón "Try it out" en cada endpoint).
- **`/docs/scalar`** — [Scalar](https://scalar.com) (interfaz más moderna, mismo backend).

Sirven exactamente para lo que pide un evaluador: entrar a la URL pública, elegir un endpoint,
rellenar el body/params y mandar el request real — igual que Postman, pero sin salir del
navegador ni compartir una colección aparte.

## Resumen del proyecto (`/explain`)

**https://geest.spreadmonitorvenezuela.com/explain** — página de una sola vista pensada para
presentar el proyecto sin entrar al código: qué se construyó, el modelo de datos (con el
diagrama entidad-relación) y cómo se resuelve la concurrencia (con el diagrama de secuencia de
dos usuarios completando al mismo tiempo). Los diagramas se abren en grande con un clic. Sirve
tanto de documentación para un cliente no técnico como de material de defensa en entrevista.
Código fuente en [`explain/index.html`](explain/index.html), servido por la propia API en
`GET /explain` (`src/explain.ts`).

## Stack

Node.js 20+ · TypeScript (strict) · Fastify · PostgreSQL (driver `pg`, SQL a mano) · zod ·
vitest + supertest, contra Postgres real (sin mocks).

## Requisitos

- Node.js 20 o superior y npm.
- Docker + Docker Compose (para Postgres local; no hace falta instalar Postgres a mano).

## Cómo ejecutarlo localmente

```bash
git clone https://github.com/hectordav/geest_test.git && cd geest_test
cp .env.example .env          # ajusta DATABASE_URL y NOTIFY_URL si hace falta
npm run db:up                 # Postgres local vía docker compose (puerto 5433)
npm install
npm run migrate               # aplica db/migrations/*.sql en orden, idempotente
npm run dev                   # http://localhost:3000 (consola: /docs o /docs/scalar)
export TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5433/geest_test
npm test                      # suite completa (incluye concurrencia e idempotencia)
npm run proof -- http://localhost:3000   # demostración en vivo del contrato (ver más abajo)
```

`npm run db:up` expone Postgres en el puerto **5433**, no 5432: esta máquina ya tenía un
Postgres nativo corriendo ahí. El script de init de compose crea también `geest_test`, una base
separada para no mezclar datos de dev con los `TRUNCATE` de los tests.

## Modelo de datos

UML en `docs/uml/er-diagram.svg` (fuente Mermaid en `docs/uml/er-diagram.mmd`). El flujo de
concurrencia del archivado está en `docs/uml/concurrency-flow.svg`. Esquema versionado en
`db/migrations/`.

Seis tablas: `users`, `tasks`, `task_assignments` (relación N:M con estado propio de cada
participación), `notification_attempts` (bitácora de intentos de webhook), `idempotency_keys` y
`notification_outbox` (mejora extra, ver más abajo).

## Contrato de la API (resumen — el detalle vive en `api/openapi.yaml`)

Las respuestas devuelven la entidad directamente, sin envoltorio (`POST /users` → `{id, name,
...}`, no `{user: {...}}`). Los bodies de request son estrictos: un campo no declarado en el
contrato → `VALIDATION_ERROR`. `GET /tasks/:idTask` y `GET /tasks` incluyen `assignees` (con
`completed`/`completedAt` por usuario) y `pendingCount`. `POST /tasks/:idTask/complete` devuelve
`{message, taskStatus, archived, remaining}` — `archived` indica si *esta* llamada fue la que
archivó la tarea; `remaining` son las participaciones que quedan pendientes. `GET
/tasks/:idTask/notifications` devuelve `{taskId, status, attempts}`, donde `status` es el estado
del trabajo en el outbox (`pending` | `delivered` | `failed` | `not_applicable` si la tarea aún
no se archivó). Los errores de validación listan `details: [{field, issue}]`.

## Decisiones técnicas

**PostgreSQL y no SQLite.** El reto se juega en la concurrencia. Postgres da bloqueo a nivel
de fila (`SELECT ... FOR UPDATE`), `INSERT ... ON CONFLICT` y `SKIP LOCKED`; SQLite serializa
con un lock de escritura global y en un free tier con filesystem efímero perdería los datos en
cada redeploy.

**Sin ORM.** La corrección del archivado y de la idempotencia depende de SQL concreto
(condiciones en el `UPDATE`, locks, `ON CONFLICT`). Un ORM lo esconde detrás de una capa que
tendría que pelear en vez de aprovechar.

**Estado de la participación en la tabla puente.** `task_assignments.is_completed` permite
responder "¿queda alguien pendiente?" con un solo `NOT EXISTS`, que es exactamente la
condición de archivado. Un índice parcial sobre las filas pendientes lo hace barato.

**Archivado exactamente una vez.** El `UPDATE tasks ... WHERE status = 'open' AND NOT EXISTS
(pendientes)` sólo devuelve fila para una transacción; las demás ven cero filas y no hacen
nada. La notificación se encola únicamente en la rama que obtuvo la fila, y siempre dentro de
la misma transacción que archiva (ver outbox más abajo) — nunca se hace I/O de red con un lock
tomado. Test de concurrencia en `tests/concurrency.test.ts` y demostración en vivo en
`scripts/proof.sh` (paso 3, con 12 `complete` en paralelo).

**Idempotencia con la tabla como árbitro.** El `INSERT ... ON CONFLICT DO NOTHING` sobre
`UNIQUE (idempotency_key, endpoint)` decide qué request ejecuta la operación; el motor resuelve
la carrera, no la aplicación. El duplicado paralelo espera (polling breve, 50ms hasta 5s) a que
el dueño guarde su respuesta y la replica idéntica, con el header `Idempotent-Replay: true`.
Se guarda un hash SHA-256 del body canonicalizado para distinguir el reintento legítimo de la
reutilización indebida de la clave. `endpoint` es el método + la ruta tal como llegó (ej.
`POST /tasks/42/complete`), no el patrón de la ruta.

**Errores centralizados.** Un único error handler serializa
`{ "error": { "code", "message", "details"? } }`; los servicios sólo lanzan `AppError`. Así
ningún endpoint puede desviarse del contrato.

**IDs como number, no string.** `pg` devuelve `BIGINT` como string por defecto para no perder
precisión; como el contrato pide "IDs numéricos" y son autoincrementales pequeños, se registra
un type parser global (`src/db/pool.ts`) para que lleguen como `number` en el JSON.

## Mejora extra: outbox transaccional para las notificaciones

*Qué problema resuelve.* Con reintentos in-process, si el contenedor se reinicia o se duerme
—garantizado en cualquier tier gratuito— entre el archivado y el último reintento, la
notificación se pierde sin dejar rastro y el estado queda inconsistente: tarea archivada,
cliente sin avisar.

*Por qué era necesaria.* El requisito real no es "hacer 3 intentos", es "el sistema del cliente
se entera". Insertar el trabajo en `notification_outbox` dentro de la misma transacción que
archiva (`db/migrations/0002_notification_outbox.sql`) convierte esa promesa en un dato
durable: si la tarea está archivada, el envío existe y se completará aunque el proceso muera.
`target_url` congela el `NOTIFY_URL` vigente al encolar (si el env cambia después, el trabajo
sigue apuntando a donde se prometió avisar) y `UNIQUE(task_id)` hace que dos intentos de encolar
el mismo evento sean imposibles a nivel de motor, no de disciplina de aplicación.

Un worker (`src/modules/notifications/outbox.ts`) reclama trabajos con `FOR UPDATE SKIP LOCKED`
— dos instancias nunca se llevan el mismo. Como el `outbox_status` no tiene un estado
"procesando", cada reclamo extiende `next_attempt_at` como *lease* (6s, por encima del timeout
de 5s del propio intento): si el proceso muere a mitad de un envío, el trabajo vuelve a ser
reclamable en cuanto expira la lease, sin necesitar un estado adicional. `locked_at`/`locked_by`
quedan como visibilidad operativa de qué worker tomó qué, y sostienen la detección de "trabajos
zombis" si se quisiera auditar a mano. Cada intento fallido reprograma su propio reintento con
backoff (además del poll periódico de 500ms, que es la red de seguridad ante un reinicio del
proceso) y queda registrado en `notification_attempts`.

*Por qué sobre las alternativas.* Una cola externa (Redis + BullMQ) resuelve lo mismo pero
añade infraestructura, coste y un punto de fallo para un caso de uso de tres reintentos. Un
cron externo mete una dependencia de terceros y peor observabilidad. El outbox vive en la BD
que ya existe y es transaccional con el dominio.

## Supuestos ante ambigüedades

1. Completar dos veces la misma parte responde 200 sin cambiar nada: un doble clic no es un error.
2. Asignar sobre una tarea archivada → `TASK_ALREADY_ARCHIVED` (409).
3. Una tarea sin asignados no se archiva sola.
4. Sin `Idempotency-Key`, el POST se ejecuta sin protección de idempotencia.
5. Email único a nivel de sistema y case-insensitive (`citext`).
6. Sin autenticación: fuera del alcance declarado del reto.
7. No hay borrado de usuarios ni tareas.
8. `userIds` en `/assign` no admite duplicados dentro del mismo request (`uniqueItems` del
   contrato): se rechaza como `VALIDATION_ERROR` en vez de deduplicar en silencio.
9. `@testcontainers/postgresql` resultó incompatible con el Docker Desktop de la máquina de
   desarrollo (el contenedor queda `healthy` en ~1s, pero el wait-strategy de la librería nunca
   detecta el puerto expuesto). Se usa el fallback que la propia spec preveía: Postgres real vía
   `docker compose` + `TEST_DATABASE_URL` + `TRUNCATE` entre tests.

## Despliegue

**Desplegado en producción:** https://geest.spreadmonitorvenezuela.com, en un servidor propio
(Ubuntu 22.04 + nginx + systemd), no en un PaaS. La app corre como servicio systemd
(`geest-backend.service`, usuario sin privilegios, hardening de sandboxing) escuchando solo en
`127.0.0.1`; nginx es el único punto de entrada público, con TLS (Let's Encrypt), rate limiting
y cabeceras de seguridad. Postgres corre en un contenedor Docker aislado, accesible solo desde
localhost. Migraciones automáticas en cada arranque del servicio (`ExecStartPre` corre
`dist/db/migrate.js` antes de `dist/server.js`), de forma idempotente.

`Dockerfile` y `render.yaml` también están listos y **verificados** (build, arranque contra
Postgres real y `scripts/proof.sh` completo contra el contenedor, 13/13) para quien prefiera
desplegar en un PaaS tipo Render en vez del servidor propio: conectar el repo, aplicar
`render.yaml` como Blueprint, y fijar `NOTIFY_URL` (la única env var sin `sync: false` por
defecto que hay que completar a mano).

Variables requeridas: `DATABASE_URL`, `NOTIFY_URL`, `PORT`, `HOST`, `NODE_ENV`, `LOG_LEVEL`.

## Recortes por tiempo

Sin paginación en los listados (`GET /users`, `GET /tasks`), sin rate limiting, sin
autenticación (declarado como fuera de alcance), sin métricas Prometheus/tracing, sin `DELETE`
para usuarios ni tareas, sin linter configurado.

## Tests

```bash
npm run db:up
export TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5433/geest_test
npm test
```

22 tests: CRUD de `users`/`tasks`, validaciones (incluidos body estricto y `userIds` sin
duplicados) y códigos de error, no-duplicación en `assign`, ciclo completo de archivado,
concurrencia (`Promise.all` sobre los dos últimos `complete`), idempotencia (secuencial,
paralela y conflicto de key) y reintentos de notificación (5xx, 5xx, 200 → 3 intentos
registrados, estado final `delivered`).

### Demostración en vivo (`scripts/proof.sh`)

Además de la suite de vitest, `scripts/proof.sh <URL>` ejercita el mismo contrato en negro
contra una API corriendo (local o desplegada): 12 usuarios asignados y completados en paralelo,
verificación de que solo una respuesta archiva, idempotencia secuencial y paralela, y el
catálogo de errores. Pensado para correr delante de un evaluador. Corrió 13/13 tanto en local
como dentro del contenedor Docker durante el desarrollo.

## Flujo de ejemplo

```bash
BASE=http://localhost:3000
curl -s -X POST $BASE/users -H 'content-type: application/json' \
  -d '{"name":"Ada","lastName":"Lovelace","email":"ada@example.com"}'
curl -s -X POST $BASE/tasks -H 'content-type: application/json' \
  -H 'Idempotency-Key: demo-1' -d '{"title":"Migrar API","description":"v2"}'
curl -s -X POST $BASE/tasks/1/assign -H 'content-type: application/json' -d '{"userIds":[1,2]}'
curl -s -X POST $BASE/tasks/1/complete -H 'content-type: application/json' -d '{"userId":1}'
curl -s $BASE/tasks/1
curl -s $BASE/tasks/1/notifications
```
