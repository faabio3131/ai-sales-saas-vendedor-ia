#!/usr/bin/env bash
# T13.7 Stage 4 recovery R2: reuse private files after inaccessible CWD error.
# Execute only on the authorized commercial VPS, as atendevende_t13.
# No production API restart, FM resources, pairing, or external egress.
set -Eeuo pipefail
umask 077
export LC_ALL=C
# runuser may inherit /root; enter an accessible directory before Docker Compose.
cd "$HOME"
unset DOCKER_CONTEXT
export DOCKER_HOST=unix:///run/t13-docker/docker.sock
PROJECT=atendevende-t13-evolution
APP_IMAGE=ghcr.io/faabio3131/ai-sales-saas-vendedor-ia@sha256:5e5ea04b335a6588368259bb0ebb53f4ad11b0a6782c0b23ae71e521d2cfb7bd
V4=atendevende/evolution-commercial-candidate:2.3.8-security-v4-runtime-20261125
V4_ID=sha256:77f29e7130a58874ad44b346f26a233329b82a8925061f82ee2851e087b46ba3
PG=postgres@sha256:f2f98726820d0342055351c6e9d36e705f5bfffb3dd53ff556325114b08afb6d
PG_ID=sha256:a3c40a6a77a9a545ed6d766860c45f82ab8bc254148266e56c4139f91beec635
NGINX=nginx@sha256:8eb04fe3b385090e9aa02961f77398ad09b6bf33ab07f6669a5bb7acce22c0d3
NGINX_ID=sha256:0f08911480c0dd1430bf13985cd24b372c3d7e4a5e2e81856e8cfdc6f420a60f
fail() { printf '%s\n' "$1" >&2; exit 1; }
echo "===== T13.7 EVOLUTION STAGE 4 - RESUME R2 ====="
[[ "$(id -un)" == atendevende_t13 ]] || fail WRONG_USER
[[ "$(hostname)" == vmi3683268 ]] || fail WRONG_HOST
for c in docker git openssl python3 curl flock timeout; do
  command -v "$c" >/dev/null || fail "MISSING_TOOL:$c"
done
docker info --format '{{json .SecurityOptions}}' |
  python3 -c 'import json,sys; assert "name=rootless" in json.load(sys.stdin)'
echo ROOTLESS_DOCKER_PASS

shopt -s nullglob
stages=("$HOME"/.t13-evolution-pr43.*)
[[ "${#stages[@]}" == 1 && -d "${stages[0]}" && ! -L "${stages[0]}" ]] || fail AMBIGUOUS_STAGE_DIRECTORY
STAGE=$(realpath -e "${stages[0]}")
PRIVATE="$STAGE/private"
cd "$STAGE"
[[ -r . && -x . && "$(pwd -P)" == "$STAGE" ]] || fail WORKDIR_UNAVAILABLE
echo WORKDIR_PERMISSION_PASS
exec 9>"$STAGE/.stage4.lock"
flock -n 9 || fail STAGE4_ALREADY_RUNNING
[[ -d "$PRIVATE" && ! -L "$PRIVATE" ]] || fail PRIVATE_DIRECTORY_NOT_FOUND
for kind in container volume network; do
  case "$kind" in
    container) ids=$(docker ps -aq --filter "label=com.docker.compose.project=$PROJECT") ;;
    volume) ids=$(docker volume ls -q --filter "label=com.docker.compose.project=$PROJECT") ;;
    network) ids=$(docker network ls -q --filter "label=com.docker.compose.project=$PROJECT") ;;
  esac
  [[ -z "$ids" ]] || fail "EXISTING_PROJECT_$kind"
done
if docker network inspect t13-evolution-commercial-private >/dev/null 2>&1; then
  fail EXISTING_PRIVATE_NETWORK
fi

check_blob() {
  [[ -f "$STAGE/deploy/$1" && ! -L "$STAGE/deploy/$1" ]] || fail "MISSING_BLOB:$1"
  [[ "$(git hash-object "$STAGE/deploy/$1")" == "$2" ]] || fail "BLOB_MISMATCH:$1"
  echo "BLOB_VERIFIED:$1"
}
check_blob t13-evolution-provider.compose.yaml 296de267241e6f9ff985ffc348a045fb3ed9aaec
check_blob t13-evolution-nonroot.overlay.compose.yaml 508f1de8a64894bcf273be01c20dd3b4cc90a07f
check_blob t13-prepare-evolution-package.sh 1d05309723e84b1620a47685f7b3e99a8adb81c6
check_blob t13-evolution-gateway.conf 1fb97e56c26dbed1672f3e303db345a0b7bdbcd9
for pair in "$V4|$V4_ID" "$PG|$PG_ID" "$NGINX|$NGINX_ID"; do
  ref="${pair%%|*}"; expected="${pair#*|}"
  [[ "$(docker image inspect --format '{{.Id}}' "$ref")" == "$expected" ]] || fail IMAGE_ID_MISMATCH
done
echo PINNED_LOCAL_IMAGES_PASS
docker run --rm --pull never --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges --user 1000:1000 \
  --mount "type=bind,src=$STAGE/package/package.json,dst=/evolution/package.json,readonly" \
  --entrypoint /bin/sh "$V4" -ec '
    test "$(stat -c "%a %u:%g" /evolution/package.json)" = "400 1000:1000"
    echo "00560ed4b68ce149ebc65a2cf2633c492b837f6567e3256c255f531e9a1c1f76  /evolution/package.json" | sha256sum -c -
  '
echo V4_PACKAGE_READBACK_PASS
api_ids() {
  for service in atendevende-api payment-reconciler; do
    cid=$(docker ps -q --filter label=com.docker.compose.project=atendevende-t13 --filter "label=com.docker.compose.service=$service")
    [[ -n "$cid" && "$cid" != *$'\n'* ]] || return 1
    [[ "$(docker inspect --format '{{.Config.Image}} {{.State.Health.Status}}' "$cid")" == "$APP_IMAGE healthy" ]] || return 1
    docker inspect --format '{{.Id}}' "$cid" || return 1
  done
}
BEFORE=$(api_ids) || fail COMMERCIAL_BASELINE_UNHEALTHY
[[ "$(cat /opt/atendevendeia-t13-runtime/.t13-certified-image)" == "$APP_IMAGE" ]] || fail BASELINE_DIGEST_MISMATCH
curl -fsS --max-time 10 http://127.0.0.1:18080/api/health |
  python3 -c 'import json,sys; d=json.load(sys.stdin); assert d["status"]=="ok" and d["governance"]["tenantIsolationEnforced"] is True'
echo COMMERCIAL_BASELINE_PASS

# Resume only after prior attempt stopped at Compose config validation.
# Never recreate the existing credentials or change their ownership.
[[ "$(stat -c '%a' "$PRIVATE")" == 700 ]] || fail PRIVATE_DIR_MODE
for f in provider.env compose.env isolation.compose.yaml ca.key ca.crt server.key server.crt postgres.password; do
  [[ -f "$PRIVATE/$f" && ! -L "$PRIVATE/$f" ]] || fail "MISSING_PRIVATE_FILE:$f"
done
[[ "$(stat -c '%a' "$PRIVATE/provider.env")" == 600 ]]
[[ "$(stat -c '%a' "$PRIVATE/compose.env")" == 600 ]]
[[ "$(stat -c '%a' "$PRIVATE/isolation.compose.yaml")" == 600 ]]
[[ "$(stat -c '%a' "$PRIVATE/ca.key")" == 400 ]]
[[ "$(stat -c '%a' "$PRIVATE/server.key")" == 400 ]]
[[ "$(stat -c '%a' "$PRIVATE/postgres.password")" == 440 ]]
# Validate configuration and credential consistency locally; never print contents.
python3 - "$PRIVATE" "$STAGE" "$PG" "$NGINX" "$V4" <<'PY'
import pathlib, re, sys
p, stage = map(pathlib.Path, sys.argv[1:3])
pg, nginx, v4 = sys.argv[3:6]
def read_env(name):
    lines = (p/name).read_text().splitlines()
    pairs = [line.split("=", 1) for line in lines if line]
    assert all(len(x)==2 for x in pairs), "ENV_FORMAT"
    assert len(dict(pairs)) == len(pairs), "ENV_DUPLICATE_KEYS"
    return dict(pairs)
assert read_env("compose.env") == {
    "EVOLUTION_POSTGRES_IMAGE":pg,
    "EVOLUTION_GATEWAY_IMAGE":nginx,
    "EVOLUTION_PROVIDER_IMAGE":v4,
    "EVOLUTION_POSTGRES_PASSWORD_FILE":str(p/"postgres.password"),
    "EVOLUTION_PROVIDER_ENV_FILE":str(p/"provider.env"),
    "EVOLUTION_PROVIDER_PACKAGE_JSON_FILE":str(stage/"package/package.json"),
    "EVOLUTION_GATEWAY_CONF":str(stage/"deploy/t13-evolution-gateway.conf"),
    "EVOLUTION_TLS_CERT_FILE":str(p/"server.crt"),
    "EVOLUTION_TLS_KEY_FILE":str(p/"server.key"),
}, "COMPOSE_ENV_MISMATCH"
assert (p/"isolation.compose.yaml").read_text() == "networks:\n  provider-egress:\n    internal: true\n", "ISOLATION_OVERLAY_MISMATCH"
password = (p/"postgres.password").read_text().rstrip("\n")
assert re.fullmatch(r"[0-9a-f]{64}",password), "PASSWORD_FORMAT"
env = read_env("provider.env")
assert re.fullmatch(r"[0-9a-f]{96}",env.get("AUTHENTICATION_API_KEY","")), "ADMIN_KEY_FORMAT"
dsn = "postgresql://evolution_commercial:"+password+"@evolution-postgres:5432/evolution_commercial?schema=public"
assert env.get("DATABASE_URL")==dsn and env.get("DATABASE_CONNECTION_URI")==dsn, "DSN_MISMATCH"
assert env == {
    "SERVER_TYPE":"http","SERVER_PORT":"8080",
    "SERVER_URL":"https://evolution-app.atendevendeia.com.br",
    "DATABASE_ENABLED":"true","DATABASE_PROVIDER":"postgresql",
    "DATABASE_URL":dsn,"DATABASE_CONNECTION_URI":dsn,
    "DATABASE_CONNECTION_CLIENT_NAME":"evolution_commercial",
    "DATABASE_SAVE_DATA_INSTANCE":"true","AUTHENTICATION_TYPE":"apikey",
    "AUTHENTICATION_API_KEY":env["AUTHENTICATION_API_KEY"],
    "AUTHENTICATION_EXPOSE_IN_FETCH_INSTANCES":"false",
    "CACHE_REDIS_ENABLED":"false","CACHE_LOCAL_ENABLED":"true",
    "WEBHOOK_GLOBAL_ENABLED":"false","RABBITMQ_ENABLED":"false",
    "SQS_ENABLED":"false","KAFKA_ENABLED":"false","PUSHER_ENABLED":"false",
    "WEBSOCKET_ENABLED":"false","CHATWOOT_ENABLED":"false","LOG_LEVEL":"ERROR",
    "LOG_BAILEYS":"error","DEL_INSTANCE":"false",
}, "PROVIDER_ENV_MISMATCH"
print("EXISTING_PRIVATE_CONFIG_PASS")
PY
openssl verify -CAfile "$PRIVATE/ca.crt" \
  -verify_hostname evolution-app.atendevendeia.com.br "$PRIVATE/server.crt" >/dev/null
# Verify actual container-user access to previously mapped secret files.
PG_UID=$(docker run --rm --pull never --network none --entrypoint id "$PG" -u postgres)
PG_GID=$(docker run --rm --pull never --network none --entrypoint id "$PG" -g postgres)
[[ "$PG_UID" =~ ^[0-9]+$ && "$PG_GID" =~ ^[0-9]+$ ]]
docker run --rm --pull never --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges --user "$PG_UID:$PG_GID" \
  --mount "type=bind,src=$PRIVATE/postgres.password,dst=/private-password,readonly" \
  --entrypoint /bin/sh "$PG" -ec 'test -r /private-password && test -s /private-password'
docker run --rm --pull never --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges --user 101:101 \
  --mount "type=bind,src=$PRIVATE/server.key,dst=/private-key,readonly" \
  --entrypoint /bin/sh "$NGINX" -ec 'test -r /private-key && test -s /private-key'
echo EXISTING_CREDENTIALS_AND_TLS_REUSED_PASS

compose() {
  docker compose --project-directory "$STAGE" --env-file "$PRIVATE/compose.env" \
    -p "$PROJECT" -f "$STAGE/deploy/t13-evolution-provider.compose.yaml" \
    -f "$STAGE/deploy/t13-evolution-nonroot.overlay.compose.yaml" \
    -f "$PRIVATE/isolation.compose.yaml" "$@"
}
# No automatic deletion, retry or changes to pre-existing infrastructure.
cleanup_failure() {
  rc=$?
  if (( rc != 0 )); then
    echo "PROVISIONING_FAILED_NO_PROMOTION (exit=$rc)" >&2
    compose ps -a || true
    compose stop >/dev/null 2>&1 || true
    echo "Preserved private diagnostics; do not repeat blindly." >&2
  fi
}
compose config --quiet
compose config --format json | python3 -c '
import json,sys
d=json.load(sys.stdin)
assert d["name"]=="atendevende-t13-evolution"
assert set(d["services"])=={"evolution-postgres","evolution-migrate","evolution-provider","evolution-gateway"}
assert set(d["networks"])=={"provider-backend","provider-egress","commercial-private"}
assert all(n.get("internal") is True and not n.get("external") for n in d["networks"].values())
assert d["networks"]["commercial-private"]["name"]=="t13-evolution-commercial-private"
assert all(not s.get("ports") and not s.get("privileged") and not s.get("network_mode") for s in d["services"].values())
assert all(not v.get("external") for v in d["volumes"].values())
print("COMPOSE_ISOLATION_CONFIG_PASS")
'
echo COMPOSE_CONFIG_PASS
trap cleanup_failure EXIT

compose up -d --no-build --pull never --wait --wait-timeout 420 evolution-postgres
echo POSTGRES_HEALTH_PASS
compose up -d --no-deps --no-build --pull never evolution-migrate
MIGRATE=$(compose ps -aq evolution-migrate)
[[ -n "$MIGRATE" && "$MIGRATE" != *$'\n'* ]]
RESULT=$(timeout 600 docker wait "$MIGRATE")
docker logs "$MIGRATE" >"$PRIVATE/migration.log" 2>&1
[[ "$RESULT" == 0 ]]
grep -q EVOLUTION_MIGRATIONS_AND_CLIENT_READY "$PRIVATE/migration.log"
PGCID=$(compose ps -q evolution-postgres)
MIGRATIONS=$(docker exec "$PGCID" sh -ec '
  export PGPASSWORD="$(cat /run/secrets/evolution-postgres-password)"
  psql -X -h 127.0.0.1 -U evolution_commercial -d evolution_commercial -At -F "|" -v ON_ERROR_STOP=1 \
    -c "SELECT count(*), count(*) FILTER (WHERE finished_at IS NULL AND rolled_back_at IS NULL), count(*) FILTER (WHERE rolled_back_at IS NOT NULL) FROM _prisma_migrations;"
')
[[ "$MIGRATIONS" == "57|0|0" ]]
echo "MIGRATIONS_PASS:$MIGRATIONS"

compose up -d --no-deps --no-build --pull never --wait --wait-timeout 420 evolution-provider
PROVIDER=$(compose ps -q evolution-provider)
docker exec "$PROVIDER" sh -ec 'test "$(id -u)" = 1000; test -r /evolution/node_modules/.prisma/client/index.js; test -w /evolution/instances'
[[ "$(docker inspect --format '{{.HostConfig.ReadonlyRootfs}}' "$PROVIDER")" == true ]]
[[ "$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/evolution/node_modules/.prisma"}}{{.RW}}{{end}}{{end}}' "$PROVIDER")" == false ]]
echo EVOLUTION_UID1000_READONLY_PASS

compose up -d --no-deps --no-build --pull never --wait --wait-timeout 180 evolution-gateway
GATEWAY=$(compose ps -q evolution-gateway)
[[ "$(docker exec "$GATEWAY" id -u)" == 101 ]]
docker exec "$GATEWAY" nginx -t -q
echo GATEWAY_UID101_PASS

for pair in "evolution-postgres|$PG_ID" "evolution-provider|$V4_ID" "evolution-gateway|$NGINX_ID"; do
  service="${pair%%|*}"; expected="${pair#*|}"
  cid=$(compose ps -q "$service")
  [[ "$(docker inspect --format '{{.Image}} {{.State.Health.Status}}' "$cid")" == "$expected healthy" ]]
  [[ -z "$(docker port "$cid")" ]]
  echo "${service}_HEALTHY_NO_PUBLIC_PORTS"
done
for network in "${PROJECT}_provider-backend" "${PROJECT}_provider-egress" t13-evolution-commercial-private; do
  [[ "$(docker network inspect --format '{{.Internal}}' "$network")" == true ]]
  [[ "$(docker network inspect --format '{{index .Labels "com.docker.compose.project"}}' "$network")" == "$PROJECT" ]]
  echo "INTERNAL_NETWORK_PASS:$network"
done
[[ "$(api_ids)" == "$BEFORE" ]]
curl -fsS --max-time 10 http://127.0.0.1:18080/api/health |
  python3 -c 'import json,sys; d=json.load(sys.stdin); assert d["status"]=="ok" and d["governance"]["tenantIsolationEnforced"] is True'
echo COMMERCIAL_API_AND_WORKER_PRESERVED
compose ps -a
echo "===== EVOLUTION_V4_INFRASTRUCTURE_PASS ====="
# Further TLS end-to-end, token scoping, backup/restore, IAM, pairing and LOW-02
# qualification are separate gates; never infer them from this marker.
