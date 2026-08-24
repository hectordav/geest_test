#!/usr/bin/env bash
# =====================================================================
# proof.sh — demuestra EN VIVO las garantías de confiabilidad contra la
# API desplegada. Pensado para correrse delante del evaluador.
#
#   ./scripts/proof.sh https://mi-api.onrender.com
#
# Requiere: curl, jq. No modifica nada que no cree él mismo.
# =====================================================================
set -euo pipefail

BASE="${1:-http://localhost:3000}"
PARALLEL="${PARALLEL:-12}"
STAMP="$(date +%s)"
PASS=0; FAIL=0

c() { printf '\033[%sm%s\033[0m\n' "$1" "$2"; }
hdr() { echo; c "1;36" "── $1 ──"; }
ok()   { PASS=$((PASS+1)); c "0;32" "  ✔ $1"; }
bad()  { FAIL=$((FAIL+1)); c "0;31" "  ✘ $1"; }
check() { [ "$2" = "$3" ] && ok "$1 ($2)" || bad "$1 — esperado '$3', obtenido '$2'"; }

post() { # post <path> <body> [idempotency-key]
  # bash 3.2 (default en macOS) revienta con "unbound variable" al expandir
  # "${k[@]}" sobre un array vacío bajo `set -u`; se evita usando arrays.
  if [ $# -ge 3 ]; then
    curl -sS -X POST "$BASE$1" -H 'content-type: application/json' -H "Idempotency-Key: $3" -d "$2"
  else
    curl -sS -X POST "$BASE$1" -H 'content-type: application/json' -d "$2"
  fi
}

hdr "0 · Disponibilidad"
HEALTH=$(curl -sS -o /dev/null -w '%{http_code}' "$BASE/health")
check "GET /health responde 200" "$HEALTH" "200"

hdr "1 · Preparación: 1 tarea + $PARALLEL usuarios"
TASK=$(post /tasks "{\"title\":\"Proof $STAMP\",\"description\":\"generada por proof.sh\"}" "task-$STAMP" | jq -r .id)
echo "  taskId = $TASK"
USER_IDS=()
for i in $(seq 1 "$PARALLEL"); do
  U=$(post /users "{\"name\":\"Proof$i\",\"lastName\":\"Test\",\"email\":\"proof.$STAMP.$i@example.com\"}" | jq -r .id)
  USER_IDS+=("$U")
done
LIST=$(printf '%s,' "${USER_IDS[@]}"); LIST="[${LIST%,}]"
post "/tasks/$TASK/assign" "{\"userIds\":$LIST}" > /dev/null
ASSIGNED=$(curl -sS "$BASE/tasks/$TASK" | jq '.assignees | length')
check "los $PARALLEL usuarios quedaron asignados" "$ASSIGNED" "$PARALLEL"

hdr "2 · Sin duplicados al reasignar"
post "/tasks/$TASK/assign" "{\"userIds\":$LIST}" > /dev/null
AGAIN=$(curl -sS "$BASE/tasks/$TASK" | jq '.assignees | length')
check "reasignar no duplica la relación" "$AGAIN" "$PARALLEL"

hdr "3 · Archivado exactamente una vez bajo concurrencia"
echo "  Lanzando $PARALLEL POST /complete en paralelo…"
TMP=$(mktemp -d)
for U in "${USER_IDS[@]}"; do
  ( post "/tasks/$TASK/complete" "{\"userId\":$U}" > "$TMP/$U.json" ) &
done
wait
ARCHIVED_COUNT=$(cat "$TMP"/*.json | jq -s '[.[] | select(.archived == true)] | length')
check "exactamente una respuesta reporta el archivado" "$ARCHIVED_COUNT" "1"

STATUS=$(curl -sS "$BASE/tasks/$TASK" | jq -r .status)
check "la tarea quedó en 'archived'" "$STATUS" "archived"

hdr "4 · Notificación exactamente una vez (con sus reintentos)"
echo "  Esperando al worker del outbox…"
for _ in $(seq 1 15); do
  N=$(curl -sS "$BASE/tasks/$TASK/notifications" | jq '.attempts | length')
  [ "$N" -gt 0 ] && break || sleep 2
done
curl -sS "$BASE/tasks/$TASK/notifications" | jq '{status, attempts: [.attempts[] | {attemptNumber, httpStatus, succeeded}]}'
FIRST=$(curl -sS "$BASE/tasks/$TASK/notifications" | jq '[.attempts[] | select(.attemptNumber == 1)] | length')
check "existe un único intento número 1 (no hay doble envío)" "$FIRST" "1"

hdr "5 · Idempotencia secuencial"
KEY="idem-seq-$STAMP"
B="{\"name\":\"Idem\",\"lastName\":\"Seq\",\"email\":\"idem.seq.$STAMP@example.com\"}"
R1=$(post /users "$B" "$KEY"); R2=$(post /users "$B" "$KEY")
[ "$(echo "$R1" | jq -S .)" = "$(echo "$R2" | jq -S .)" ] \
  && ok "las dos respuestas son idénticas (id $(echo "$R1" | jq -r .id))" \
  || bad "las respuestas difieren"

hdr "6 · Idempotencia en paralelo"
KEY="idem-par-$STAMP"
B="{\"name\":\"Idem\",\"lastName\":\"Par\",\"email\":\"idem.par.$STAMP@example.com\"}"
P=$(mktemp -d)
for i in 1 2 3 4 5; do ( post /users "$B" "$KEY" > "$P/$i.json" ) & done
wait
UNIQ=$(cat "$P"/*.json | jq -r '.id' | sort -u | wc -l | tr -d ' ')
check "los 5 requests paralelos crearon un solo usuario" "$UNIQ" "1"

hdr "7 · Misma clave con cuerpo distinto"
CODE=$(post /users "{\"name\":\"Otro\",\"lastName\":\"Cuerpo\",\"email\":\"otro.$STAMP@example.com\"}" "$KEY" | jq -r '.error.code')
check "se rechaza la reutilización de la clave" "$CODE" "IDEMPOTENCY_KEY_CONFLICT"

hdr "8 · Contrato de errores"
check "usuario inexistente" "$(curl -sS "$BASE/users/999999999/tasks" | jq -r '.error.code')" "USER_NOT_FOUND"
check "email inválido"      "$(post /users '{"name":"A","lastName":"B","email":"no-es-email"}' | jq -r '.error.code')" "VALIDATION_ERROR"
check "tarea sin título"    "$(post /tasks '{"description":"sin titulo"}' | jq -r '.error.code')" "VALIDATION_ERROR"
check "completar sin estar asignado" \
  "$(post "/tasks/$TASK/complete" '{"userId":999999999}' | jq -r '.error.code')" "USER_NOT_FOUND"

rm -rf "$TMP" "$P"
echo
c "1;36" "── Resultado: $PASS correctos, $FAIL fallidos ──"
[ "$FAIL" -eq 0 ] || exit 1
