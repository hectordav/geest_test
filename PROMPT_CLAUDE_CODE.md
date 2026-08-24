# Prompt para Claude Code (VS Code)

> Copia todo lo que está debajo de la línea y pégalo como primer mensaje en Claude Code,
> dentro de una carpeta vacía. Antes de pegarlo, coloca en esa carpeta los archivos
> `db/migrations/0001_init.sql` y `docs/uml/` que ya tienes.

---

Vas a construir una API REST completa para un reto técnico. Trabaja de forma incremental:
primero el esqueleto y la capa de datos, luego endpoints, luego concurrencia, luego tests,
luego despliegue. Después de cada bloque, corre los tests y muéstrame el resultado antes de
continuar. No avances al siguiente bloque si el anterior no está verde.

## Contexto

Sistema de gestión de trabajo. Se crean tareas, se asignan a uno o varios usuarios, cada
usuario marca su parte como terminada y, cuando **todos** los asignados terminaron, la tarea
se archiva automáticamente y se notifica a un sistema externo vía webhook.

## Stack obligatorio

- Node.js 20+ con **TypeScript** en modo `strict`.
- **Fastify** (o Express si lo consideras mejor, pero justifícalo).
- **PostgreSQL** con el driver `pg` y **SQL escrito a mano**. No uses un ORM: necesito
  control explícito sobre transacciones, niveles de aislamiento y `FOR UPDATE`.
- Validación con **zod**.
- Tests con **vitest** + **supertest**, contra una base PostgreSQL real
  (usa `@testcontainers/postgresql` si Docker está disponible; si no, una BD de test por
  variable de entorno `TEST_DATABASE_URL` y limpieza con `TRUNCATE ... RESTART IDENTITY CASCADE`
  entre tests).
- Dependencias mínimas. Nada de librerías que no vaya a poder defender línea por línea.

## Estructura de carpetas esperada

```
src/
  app.ts                 # construcción de la instancia Fastify (exportable para tests)
  server.ts              # arranque HTTP + graceful shutdown
  config/env.ts          # validación de env con zod (falla al arrancar si falta algo)
  db/pool.ts             # pool de pg + helper withTransaction()
  db/migrate.ts          # runner de migraciones (lee db/migrations/*.sql en orden)
  http/errors.ts         # AppError + mapeo a códigos + error handler global
  http/idempotency.ts    # middleware/preHandler de idempotencia
  modules/users/         # routes.ts, service.ts, repository.ts, schemas.ts
  modules/tasks/
  modules/notifications/ # notifier.ts (retries), repository.ts
tests/
db/migrations/0001_init.sql   # YA EXISTE, no lo reescribas sin avisarme
docs/uml/                     # YA EXISTE
```

## Esquema de base de datos

Ya está definido en `db/migrations/0001_init.sql`. **Léelo primero** y ajusta el código al
esquema, no al revés. Si detectas un error real en el esquema, dímelo y propón la migración
`0002_*.sql` en lugar de editar la 0001.

Tablas: `users`, `tasks`, `task_assignments`, `notification_attempts`, `idempotency_keys`.

## Contrato de la API

Todas las respuestas son JSON. Los IDs son numéricos. Las fechas van en ISO-8601 UTC.

| Método | Ruta | Éxito | Notas |
|---|---|---|---|
| POST | `/users` | 201 | body `{name, lastName, email}` |
| POST | `/tasks` | 201 | body `{title, description?}`, status inicial `open` |
| POST | `/tasks/:idTask/assign` | 200 | body `{userIds: number[]}` |
| POST | `/tasks/:idTask/complete` | 200 | body `{userId: number}` |
| GET | `/tasks` | 200 | query opcional `?status=open\|archived` |
| GET | `/tasks/:idTask` | 200 | tarea completa + asignados y quién completó |
| GET | `/tasks/:idTask/notifications` | 200 | intentos de notificación |
| GET | `/users` | 200 | usuarios + sus tareas pendientes |
| GET | `/users/:idUser/tasks` | 200 | tareas del usuario + si completó su parte |

Reglas por endpoint:

- **POST /users**: `name`, `lastName` y `email` obligatorios; email validado por formato y
  único. Devuelve el usuario creado con su `id`.
- **POST /tasks**: `title` obligatorio (no vacío tras `trim`), `description` opcional.
- **POST /tasks/:idTask/assign**: error si la tarea no existe o si algún `userId` no existe
  (valida **todos** los IDs antes de insertar; comportamiento atómico: o se asignan todos o
  ninguno). Si un usuario ya estaba asignado, no duplicar (usa
  `INSERT ... ON CONFLICT (task_id, user_id) DO NOTHING`). Responde con un mensaje de éxito y
  un resumen `{assigned: [...], alreadyAssigned: [...]}`.
- **POST /tasks/:idTask/complete**: error si la tarea o el usuario no existen, o si el usuario
  no está asignado a la tarea. Marca la participación como completada. Cuando ya no queda
  ninguna participación pendiente, la tarea pasa a `archived` y **se dispara la notificación
  exactamente una vez**.

### Formato de error obligatorio

```json
{ "error": { "code": "...", "message": "..." } }
```

Catálogo de códigos (respétalo tal cual, incluido el status HTTP):

| code | HTTP | Cuándo |
|---|---|---|
| `VALIDATION_ERROR` | 400 | falta un campo, tipo incorrecto, email inválido, `status` inválido |
| `USER_NOT_FOUND` | 404 | id de usuario inexistente |
| `TASK_NOT_FOUND` | 404 | id de tarea inexistente |
| `USER_NOT_ASSIGNED` | 409 | el usuario no está asignado a la tarea |
| `TASK_ALREADY_ARCHIVED` | 409 | se intenta completar/asignar sobre una tarea archivada |
| `EMAIL_ALREADY_EXISTS` | 409 | email duplicado |
| `IDEMPOTENCY_KEY_CONFLICT` | 409 | misma `Idempotency-Key` con un body distinto |
| `IDEMPOTENT_REQUEST_IN_PROGRESS` | 409 | duplicado en paralelo que excedió el tiempo de espera |
| `INTERNAL_ERROR` | 500 | fallback; nunca filtres stack traces al cliente |

Añade a cada error el detalle de validación en `error.details` cuando aplique (zod lo da
casi hecho). Un error handler global es la única forma en que se serializan errores: ningún
`res.send({error: ...})` suelto en los controladores.

## Confiabilidad — esta es la parte que se evalúa de verdad

### 1. Idempotencia en todos los POST

- Header `Idempotency-Key` (si no viene, la operación se ejecuta normal; documenta ese
  supuesto).
- Clave lógica: `(idempotency_key, endpoint)` donde `endpoint` es `MÉTODO + ruta con params`,
  p. ej. `POST /tasks/42/complete`.
- `request_hash` = SHA-256 del body **canonicalizado** (claves ordenadas recursivamente) para
  detectar la reutilización de una clave con otro body → `IDEMPOTENCY_KEY_CONFLICT`.
- Flujo:
  1. `INSERT INTO idempotency_keys (...) VALUES (...) ON CONFLICT DO NOTHING RETURNING id`.
  2. Si insertó → soy el dueño: ejecuto el handler, guardo `response_status` y `response_body`,
     paso `state='completed'`.
  3. Si no insertó → leo la fila existente. Si `state='completed'` y el hash coincide,
     **devuelvo la respuesta almacenada byte a byte**. Si sigue `in_progress`, hago polling
     (p. ej. cada 50 ms hasta 5 s) esperando a que el dueño termine; si expira el tiempo,
     devuelvo `IDEMPOTENT_REQUEST_IN_PROGRESS`.
  4. Si el handler falla con 5xx, borra la fila para que un reintento legítimo pueda volver a
     intentarlo. Si falla con 4xx determinista, guarda la respuesta (el error también es
     idempotente).
- Devuelve el header `Idempotent-Replay: true` en las respuestas replicadas. Es un extra
  barato y demuestra intención.

### 2. Archivado sin duplicados

Todo el `complete` va dentro de **una sola transacción**:

```sql
-- 1. Bloquea la tarea: serializa a los completes concurrentes de la misma tarea.
SELECT id, status FROM tasks WHERE id = $1 FOR UPDATE;

-- 2. Marca la parte del usuario (idempotente por naturaleza).
UPDATE task_assignments
   SET is_completed = TRUE, completed_at = now()
 WHERE task_id = $1 AND user_id = $2 AND is_completed = FALSE;

-- 3. Archiva sólo si ya no queda nadie pendiente. La condición status='open'
--    garantiza que exactamente una transacción obtenga la fila devuelta.
UPDATE tasks
   SET status = 'archived', archived_at = now()
 WHERE id = $1
   AND status = 'open'
   AND NOT EXISTS (
     SELECT 1 FROM task_assignments
      WHERE task_id = $1 AND is_completed = FALSE
   )
RETURNING id, title, archived_at;
```

Si el paso 3 devuelve fila → esta transacción, y sólo esta, dispara la notificación
**después del COMMIT** (nunca dentro de la transacción: no se hacen llamadas de red con un
lock tomado). Si no devuelve fila, no hace nada.

Escribe un test que lance los dos últimos `complete` con `Promise.all` y verifique que
`notification_attempts` tiene exactamente los intentos de un solo envío.

### 3. Notificaciones con reintentos

- `POST` a `process.env.NOTIFY_URL` con
  `{ taskId, title, archivedAt }` (`archivedAt` en ISO-8601 con `Z`).
- Reintenta ante 5xx, timeout o error de red. **No** reintenta ante 4xx (es un error
  determinista del destino).
- Máximo 3 intentos, backoff exponencial: 1 s, 2 s, 4 s + jitter. Timeout por intento: 5 s
  (`AbortController`).
- Cada intento se persiste en `notification_attempts`: `attempt_number`, `attempted_at`,
  `http_status` (NULL si no hubo respuesta), `succeeded`, `error_message`, `duration_ms`,
  `request_body`.
- El envío es asíncrono respecto al request HTTP: `POST /complete` responde de inmediato,
  no espera los reintentos.
- `GET /tasks/:idTask/notifications` devuelve los intentos ordenados por `attempt_number`.

## Tests (vitest)

Mínimo, cubriendo:

1. `POST /users` feliz + falta de campo + email inválido + email duplicado.
2. `POST /tasks` feliz + sin título + con descripción vacía.
3. `assign` con usuario inexistente → 404 y **nada insertado**.
4. `assign` dos veces con el mismo usuario → sin duplicados en BD.
5. `complete` de un usuario no asignado → `USER_NOT_ASSIGNED`.
6. Ciclo completo: 2 usuarios → ambos completan → tarea `archived` + 1 notificación.
7. **Concurrencia**: los dos últimos `complete` en paralelo → 1 archivado, 1 notificación.
8. **Idempotencia secuencial**: mismo key + mismo body → misma respuesta, un solo efecto.
9. **Idempotencia paralela**: `Promise.all` de dos requests idénticos → dos respuestas
   idénticas, un solo usuario creado.
10. Mismo key con body distinto → `IDEMPOTENCY_KEY_CONFLICT`.
11. Reintentos: servidor de prueba que responde 500, 500, 200 → 3 filas en
    `notification_attempts`, la última con `succeeded=true`.
12. Filtros de `GET /tasks?status=`.

Documenta en el README el comando exacto (`npm test`).

## Mejora extra (sección "Tu nivel" del reto)

Implementa **el patrón outbox con worker en segundo plano** para las notificaciones:

- En la misma transacción que archiva la tarea, inserta el trabajo de notificación en una
  tabla `notification_outbox` (`task_id`, `payload`, `status`, `attempts`, `next_attempt_at`,
  `locked_at`).
- Un worker en el mismo proceso hace polling cada pocos segundos con
  `SELECT ... FOR UPDATE SKIP LOCKED` y ejecuta los envíos, registrando en
  `notification_attempts`.
- Crea la migración `0002_notification_outbox.sql`.

Problema que resuelve: con envío in-process, si el contenedor se reinicia o se duerme (algo
garantizado en un tier gratuito) entre el archivado y el tercer reintento, la notificación se
pierde para siempre y no queda rastro. El outbox hace que el compromiso de notificar sea
transaccional con el archivado: si la tarea está archivada, el trabajo existe en la BD y se
completará aunque el proceso muera. También elimina la posibilidad de doble envío por dos
instancias, gracias a `SKIP LOCKED`.

En el README explica: qué problema resuelve, por qué era necesario y por qué sobre las
alternativas (cola externa tipo Redis/BullMQ → añade infraestructura y coste; reintento
in-process → no sobrevive a reinicios; cron externo → dependencia de un tercero y peor
observabilidad).

## Despliegue

- Genera `Dockerfile` multi-stage y `render.yaml` (o el equivalente del proveedor).
- Las migraciones deben correr automáticamente al arrancar (`npm run migrate && node dist/server.js`),
  de forma idempotente.
- Endpoint `GET /health` que verifique la conexión a la BD (`SELECT 1`) y devuelva 200/503.
- `.env.example` con: `DATABASE_URL`, `NOTIFY_URL`, `PORT`, `NODE_ENV`, `LOG_LEVEL`.
- Nunca commitees `.env`.

## README (máximo 2 páginas)

Debe incluir: cómo correr local (con comandos), decisiones técnicas y su justificación,
supuestos tomados ante ambigüedades, funcionalidades recortadas, la mejora extra explicada,
dónde está desplegada la API y cómo acceder. Incluye una colección de ejemplos `curl` que
recorra el flujo completo contra la URL pública.

## Supuestos que ya decidí (documéntalos, no me preguntes)

1. Completar dos veces la misma parte devuelve 200 con éxito y no cambia nada (es idempotente
   por naturaleza y un doble clic no debe ser un error).
2. Asignar usuarios a una tarea ya archivada devuelve `TASK_ALREADY_ARCHIVED`.
3. Una tarea sin asignados **no** se archiva sola; se archiva al completarse la última
   participación existente.
4. No hay autenticación: está fuera del alcance del reto y lo declaro explícitamente.
5. El email es único a nivel de sistema y case-insensitive.
6. Sin `Idempotency-Key`, el POST se ejecuta normalmente (sin protección).
7. Las tareas y usuarios no se borran; no hay endpoints DELETE.

## Cómo quiero que trabajes

- No escribas los 30 archivos de golpe. Bloque → tests → me muestras → sigues.
- Comentarios en el código sólo donde expliquen el *porqué* (concurrencia, locks,
  idempotencia). Nada de comentarios que repitan el código.
- Cada decisión no obvia debe quedar registrada en el README, porque tendré que defenderla en
  una entrevista.
- Si algo del enunciado te parece ambiguo, decide, dilo en una línea y sigue adelante.
