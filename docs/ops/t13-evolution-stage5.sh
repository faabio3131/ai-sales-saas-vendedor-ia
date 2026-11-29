#!/usr/bin/env bash
# Stage 5: private runtime qualification, not part of the sealed PR43 release.
# Only synthetic, unpaired instances. Do not attach app or enable egress.
set -Eeuo pipefail
umask 077
cd "$HOME"
unset DOCKER_CONTEXT
export DOCKER_HOST=unix:///run/t13-docker/docker.sock
P=atendevende-t13-evolution
APP=ghcr.io/faabio3131/ai-sales-saas-vendedor-ia@sha256:5e5ea04b335a6588368259bb0ebb53f4ad11b0a6782c0b23ae71e521d2cfb7bd
PG=postgres@sha256:f2f98726820d0342055351c6e9d36e705f5bfffb3dd53ff556325114b08afb6d
V4_ID=sha256:77f29e7130a58874ad44b346f26a233329b82a8925061f82ee2851e087b46ba3
NG_ID=sha256:0f08911480c0dd1430bf13985cd24b372c3d7e4a5e2e81856e8cfdc6f420a60f
PG_ID=sha256:a3c40a6a77a9a545ed6d766860c45f82ab8bc254148266e56c4139f91beec635
NET=t13-evolution-commercial-private
fail() { echo "$1" >&2; exit 1; }
[[ "$(id -un)" == atendevende_t13 && "$(hostname)" == vmi3683268 ]] || fail WRONG_HOST_OR_USER
docker info --format '{{json .SecurityOptions}}' | python3 -c 'import json,sys; assert "name=rootless" in json.load(sys.stdin)'
shopt -s nullglob
stages=("$HOME"/.t13-evolution-pr43.*)
[[ "${#stages[@]}" == 1 && -d "${stages[0]}" && ! -L "${stages[0]}" ]] || fail AMBIGUOUS_STAGE
STAGE=$(realpath -e "${stages[0]}")
PRIVATE="$STAGE/private"
cd "$STAGE"
exec 9>"$STAGE/.stage4.lock"
flock -n 9 || fail CONCURRENT_OPERATION
[[ -d "$PRIVATE" && ! -L "$PRIVATE" && "$(stat -c %a "$PRIVATE")" == 700 ]]
for pair in \
 "t13-evolution-provider.compose.yaml|296de267241e6f9ff985ffc348a045fb3ed9aaec" \
 "t13-evolution-nonroot.overlay.compose.yaml|508f1de8a64894bcf273be01c20dd3b4cc90a07f" \
 "t13-evolution-gateway.conf|1fb97e56c26dbed1672f3e303db345a0b7bdbcd9"; do
 f="${pair%%|*}"; h="${pair#*|}"
 [[ "$(git hash-object "$STAGE/deploy/$f")" == "$h" ]] || fail CERTIFIED_BLOB_MISMATCH
done
compose() {
 docker compose --project-directory "$STAGE" --env-file "$PRIVATE/compose.env" -p "$P" \
  -f "$STAGE/deploy/t13-evolution-provider.compose.yaml" \
  -f "$STAGE/deploy/t13-evolution-nonroot.overlay.compose.yaml" \
  -f "$PRIVATE/isolation.compose.yaml" "$@"
}
compose config --format json | python3 -c '
import json,sys
d=json.load(sys.stdin)
assert d["name"]=="atendevende-t13-evolution"
assert set(d["services"])=={"evolution-postgres","evolution-migrate","evolution-provider","evolution-gateway"}
assert set(d["networks"])=={"provider-backend","provider-egress","commercial-private"}
assert all(n.get("internal") is True and not n.get("external") for n in d["networks"].values())
assert all(not s.get("ports") and not s.get("privileged") for s in d["services"].values())
'
PROVIDER=$(compose ps -q evolution-provider)
GATEWAY=$(compose ps -q evolution-gateway)
DB=$(compose ps -q evolution-postgres)
for pair in "$PROVIDER|$V4_ID" "$GATEWAY|$NG_ID" "$DB|$PG_ID"; do
 cid="${pair%%|*}"; expected="${pair#*|}"
 [[ -n "$cid" && "$cid" != *$'\n'* ]]
 [[ "$(docker inspect --format '{{.Image}} {{.State.Health.Status}}' "$cid")" == "$expected healthy" ]]
 [[ -z "$(docker port "$cid")" ]]
done
docker exec "$PROVIDER" sh -ec 'test "$(id -u)" = 1000'
docker exec "$GATEWAY" sh -ec 'test "$(id -u)" = 101; nginx -t -q'
# Inspect actual attachments, not only Compose configuration. No other container may
# be attached to the three private networks during this qualification.
python3 - "$PROVIDER" "$GATEWAY" "$DB" "$P" "$NET" <<'PY'
import json,subprocess,sys
provider,gateway,db,p,net=sys.argv[1:]
expected={provider:{p+"_provider-backend",p+"_provider-egress"},gateway:{p+"_provider-backend",net},db:{p+"_provider-backend"}}
for c,ns in expected.items():
    d=json.loads(subprocess.check_output(["docker","inspect",c]))[0]
    assert set(d["NetworkSettings"]["Networks"])==ns
for n in set.union(*expected.values()):
    d=json.loads(subprocess.check_output(["docker","network","inspect",n]))[0]
    assert d["Internal"] is True
    members=set((d.get("Containers") or {}).keys())
    assert members=={c for c,ns in expected.items() if n in ns}
print("ACTUAL_PRIVATE_NETWORK_ISOLATION_PASS")
PY
app_state() {
 for svc in atendevende-api payment-reconciler; do
  c=$(docker ps -q --filter label=com.docker.compose.project=atendevende-t13 --filter "label=com.docker.compose.service=$svc")
  [[ -n "$c" && "$c" != *$'\n'* ]]
  [[ "$(docker inspect --format '{{.Config.Image}} {{.State.Health.Status}}' "$c")" == "$APP healthy" ]]
  docker inspect --format '{{.Id}}' "$c"
 done
}
BEFORE=$(app_state)
[[ "$(cat /opt/atendevendeia-t13-runtime/.t13-certified-image)" == "$APP" ]]
echo COMMERCIAL_BASELINE_PASS
# Do not operate on any existing instances. No global key leaves the provider.
docker exec "$PROVIDER" node -e '
(async()=>{const r=await fetch("http://127.0.0.1:8080/instance/fetchInstances",{headers:{apikey:process.env.AUTHENTICATION_API_KEY},signal:AbortSignal.timeout(8000)});if(!r.ok)throw Error();const a=await r.json();if(!Array.isArray(a)||a.length!==0)throw Error();console.log("EMPTY_PROVIDER_CONFIRMED")})().catch(()=>{console.error("EMPTY_PROVIDER_GATE_FAILED");process.exit(1)})
'
TEST="$PRIVATE/stage5-qualification"
[[ ! -e "$TEST" && ! -L "$TEST" ]] || fail PREVIOUS_STAGE5_EXISTS
mkdir -m 700 "$TEST"
python3 - "$TEST/fixtures.json" <<'PY'
import hashlib,json,secrets,sys
nonce=secrets.token_hex(16)
def fixture(s):
    return {"name":"avc-"+hashlib.sha256((nonce+s).encode()).hexdigest()[:40],"token":secrets.token_hex(48),"webhook":secrets.token_hex(48)}
with open(sys.argv[1],"x") as f:json.dump([fixture("A"),fixture("B")],f)
PY
# Only the two newly generated, unpaired synthetic fixtures, no QR or phone.
docker exec -i "$PROVIDER" node -e '
const fs=require("node:fs");
(async()=>{const fixtures=JSON.parse(fs.readFileSync(0,"utf8"));const key=process.env.AUTHENTICATION_API_KEY;for(const f of fixtures){const r=await fetch("http://127.0.0.1:8080/instance/create",{method:"POST",headers:{apikey:key,"Content-Type":"application/json"},body:JSON.stringify({instanceName:f.name,token:f.token,integration:"WHATSAPP-BAILEYS",qrcode:false}),signal:AbortSignal.timeout(20000)});if(!r.ok){console.error("SYNTHETIC_CREATE_HTTP_"+r.status);process.exit(1)}await r.arrayBuffer()}const r=await fetch("http://127.0.0.1:8080/instance/fetchInstances",{headers:{apikey:key},signal:AbortSignal.timeout(8000)});if(!r.ok)throw Error();const rows=await r.json();if(!Array.isArray(rows)||rows.length!==2||!fixtures.every(f=>rows.some(x=>x.name===f.name&&!x.ownerJid&&x.connectionStatus==="close")))throw Error();console.log("TWO_UNPAIRED_SYNTHETIC_INSTANCES_PASS")})().catch(()=>{console.error("SYNTHETIC_CREATE_OR_READBACK_FAILED");process.exit(1)})
' <"$TEST/fixtures.json"

# TLS client in separate disposable container. Only CA + synthetic tokens are supplied.
# Do not print response bodies, credentials or QR payloads.
cat > "$TEST/gateway-probe.js" <<'JS'
const fs=require("node:fs"), https=require("node:https");
const fixtures=JSON.parse(fs.readFileSync(0,"utf8"));
const host="evolution-app.atendevendeia.com.br";
const ca=fs.readFileSync("/run/evolution/ca.crt");
function assert(ok,code){if(!ok)throw new Error(code)}
function request(path,token,method="GET",body,mode="trusted"){
 return new Promise((resolve,reject)=>{
  const data=body===undefined?undefined:Buffer.from(JSON.stringify(body));
  const req=https.request({hostname:host,port:443,path,method,
   ...(mode==="untrusted"?{}:{ca}),
   ...(mode==="wrong-host"?{servername:"invalid.example"}:{}),
   rejectUnauthorized:true,headers:{...(token?{apikey:token}:{}),...(data?{"Content-Type":"application/json","Content-Length":data.length}:{})}},
   r=>{let chunks=[],size=0;r.on("data",b=>{size+=b.length;if(size>256000){req.destroy(new Error("RESPONSE_LIMIT"));return}chunks.push(b)});r.on("end",()=>{let json;try{json=JSON.parse(Buffer.concat(chunks))}catch{}resolve({status:r.statusCode,json})});r.on("error",reject)});
  req.setTimeout(12000,()=>req.destroy(new Error("REQUEST_TIMEOUT")));
  req.on("error",reject);req.end(data);
 })
}
function statePath(f){return "/instance/connectionState/"+f.name}
function fetchPath(f){return "/instance/fetchInstances?instanceName="+f.name}
function denied(r,code){assert([401,403,404].includes(r.status),code)}
async function tlsNegative(mode,expected){
 let code;
 try{await request(statePath(fixtures[0]),fixtures[0].token,"GET",undefined,mode)}catch(e){code=e.code}
 assert(expected.includes(code),"TLS_NEGATIVE_"+mode);
}
(async()=>{
 const [a,b]=fixtures;
 await tlsNegative("untrusted",["SELF_SIGNED_CERT_IN_CHAIN","UNABLE_TO_VERIFY_LEAF_SIGNATURE","UNABLE_TO_GET_ISSUER_CERT_LOCALLY","DEPTH_ZERO_SELF_SIGNED_CERT","UNABLE_TO_GET_ISSUER_CERT"]);
 await tlsNegative("wrong-host",["ERR_TLS_CERT_ALTNAME_INVALID"]);
 console.log("TLS_CA_AND_HOSTNAME_NEGATIVE_PASS");
 assert((await request(statePath(a))).status===401,"MISSING_TOKEN");
 assert((await request(statePath(a),"z".repeat(48))).status===401,"INVALID_TOKEN");
 assert((await request("/instance/fetchInstances",a.token)).status===400,"UNSCOPED_FETCH");
 assert((await request("/instance/create",a.token,"POST",{})).status===404,"ADMIN_ROUTE_NOT_DENIED");
 assert((await request(statePath(a),a.token,"POST",{})).status===405,"METHOD_NOT_DENIED");
 for(const [own,other] of [[a,b],[b,a]]){
  let r=await request(statePath(own),own.token);
  assert(r.status===200&&r.json?.instance?.instanceName===own.name&&r.json.instance.state==="close","OWN_STATE");
  r=await request(fetchPath(own),own.token);
  assert(r.status===200&&Array.isArray(r.json)&&r.json.length===1&&r.json[0].name===own.name&&!r.json[0].ownerJid,"OWN_SCOPE");
  denied(await request(statePath(other),own.token),"CROSS_STATE");
  denied(await request(fetchPath(other),own.token),"CROSS_FETCH");
  denied(await request("/instance/logout/"+other.name,own.token,"DELETE"),"CROSS_LOGOUT");
  const hook={webhook:{enabled:true,url:"https://example.invalid/t13-synthetic",byEvents:false,base64:false,events:["MESSAGES_UPSERT","MESSAGES_UPDATE"],headers:{"x-av-evolution-auth":own.webhook}}};
  denied(await request("/webhook/set/"+other.name,own.token,"POST",hook),"CROSS_WEBHOOK_WRITE");
  denied(await request("/webhook/find/"+other.name,own.token),"CROSS_WEBHOOK_READ");
  r=await request("/webhook/set/"+own.name,own.token,"POST",hook);
  assert(r.status>=200&&r.status<300,"OWN_WEBHOOK_WRITE");
  r=await request("/webhook/find/"+own.name,own.token);
  const w=r.json?.webhook??r.json;
  assert(r.status===200&&w?.enabled===true&&w.url===hook.webhook.url&&w.webhookByEvents===false&&w.webhookBase64===false&&Array.isArray(w.events)&&w.events.length===2&&w.events.includes("MESSAGES_UPSERT")&&w.events.includes("MESSAGES_UPDATE")&&w.headers?.["x-av-evolution-auth"]===own.webhook,"OWN_WEBHOOK_READBACK");
 }
 console.log("TLS_TRUSTED_GATEWAY_PASS");
 console.log("TWO_TOKEN_BIDIRECTIONAL_ISOLATION_PASS");
 console.log("WEBHOOK_SCOPE_AND_READBACK_PASS");
 console.log("ADMIN_METHOD_AND_UNSCOPED_ROUTE_DENIAL_PASS");
})().catch(e=>{console.error("GATEWAY_PROBE_FAILED:"+(/^[A-Z0-9_]+$/.test(e.message)?e.message:"TRANSPORT_OR_TLS"));process.exit(1)});
JS
# Node runtime uses a mounted read-only script; private parent is never mounted.
# File modes are relaxed only for public script/CA, not fixture secrets.
chmod 444 "$TEST/gateway-probe.js"
probe_gateway() {
 docker run --rm -i --pull never --network "$NET" --read-only --cap-drop ALL \
  --security-opt no-new-privileges:true \
  --mount "type=bind,src=$PRIVATE/ca.crt,dst=/run/evolution/ca.crt,readonly" \
  --mount "type=bind,src=$TEST/gateway-probe.js,dst=/probe.js,readonly" \
  --entrypoint node "$APP" /probe.js <"$TEST/fixtures.json"
}
probe_gateway

# Restart only the dedicated Evolution provider. Recheck all previous gates.
docker restart "$PROVIDER" >/dev/null
ready=0
for i in $(seq 1 90); do
 if [[ "$(docker inspect --format '{{.State.Health.Status}}' "$PROVIDER")" == healthy ]]; then ready=1; break; fi
 sleep 2
done
[[ "$ready" == 1 ]]
probe_gateway
echo EVOLUTION_RESTART_SCOPE_PERSISTENCE_PASS

# Real logical backup of the dedicated database containing ONLY synthetic fixtures.
# Archive and table inventory are private and retained; no data printed.
docker exec "$DB" sh -ec '
 export PGPASSWORD="$(cat /run/secrets/evolution-postgres-password)"
 exec pg_dump -h 127.0.0.1 -U evolution_commercial -d evolution_commercial -Fc --no-owner --no-acl
' >"$TEST/evolution-synthetic.dump"
[[ -s "$TEST/evolution-synthetic.dump" ]]
sha256sum "$TEST/evolution-synthetic.dump" >"$TEST/evolution-synthetic.dump.sha256"
sha256sum -c "$TEST/evolution-synthetic.dump.sha256" >/dev/null
echo POSTGRES_PRIVATE_BACKUP_PASS
db_inventory() {
 docker exec -i "$1" sh -ec '
  export PGPASSWORD="$(cat /run/secrets/evolution-postgres-password)"
  exec psql -X -h 127.0.0.1 -U evolution_commercial -d evolution_commercial -v ON_ERROR_STOP=1 -At -F "|"
 ' <<'SQL'
SELECT 'migration_count', count(*) FROM _prisma_migrations;
SELECT 'migration_pending',count(*) FROM _prisma_migrations WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL;
SELECT format('SELECT %L,count(*) FROM %I.%I;', table_name,table_schema,table_name)
 FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'
 ORDER BY table_name
\gexec
SQL
}
db_inventory "$DB" >"$TEST/source-inventory.txt"
grep -Fxq 'migration_count|57' "$TEST/source-inventory.txt"
grep -Fxq 'migration_pending|0' "$TEST/source-inventory.txt"

# Restore into a disposable, network-none PostgreSQL, NEVER the definitive DB.
RESTORE="t13-evolution-restore-$(openssl rand -hex 6)"
RID=""
cleanup() { if [[ -n "$RID" ]]; then docker rm -f -v "$RID" >/dev/null 2>&1 || true; fi; }
trap cleanup EXIT
RID=$(docker run --rm -d --pull never --network none --name "$RESTORE" \
 --label com.atendevendeia.purpose=t13-stage5-disposable-restore \
 --security-opt no-new-privileges:true --memory 512m --cpus 0.75 \
 -e POSTGRES_DB=evolution_commercial -e POSTGRES_USER=evolution_commercial \
 -e POSTGRES_PASSWORD_FILE=/run/secrets/evolution-postgres-password \
 --mount "type=bind,src=$PRIVATE/postgres.password,dst=/run/secrets/evolution-postgres-password,readonly" \
 "$PG")
[[ -n "$RID" && "$RID" != "$DB" ]]
[[ "$(docker inspect --format '{{.HostConfig.NetworkMode}}' "$RID")" == none ]]
ready=0
for i in $(seq 1 180); do
 if docker exec "$RID" sh -ec '
  test "$(cat /proc/1/comm)" = postgres
  export PGPASSWORD="$(cat /run/secrets/evolution-postgres-password)"
  test "$(psql -X -h 127.0.0.1 -U evolution_commercial -d evolution_commercial -v ON_ERROR_STOP=1 -Atc "SELECT 1")" = 1
 ' >/dev/null 2>&1; then ready=1; break; fi
 sleep 2
done
[[ "$ready" == 1 ]] || fail DISPOSABLE_POSTGRES_NOT_READY
docker exec -i "$RID" sh -ec '
 export PGPASSWORD="$(cat /run/secrets/evolution-postgres-password)"
 exec pg_restore -h 127.0.0.1 -U evolution_commercial -d evolution_commercial --exit-on-error --no-owner --no-acl
' <"$TEST/evolution-synthetic.dump" >"$TEST/restore.log" 2>&1
db_inventory "$RID" >"$TEST/restored-inventory.txt"
cmp -s "$TEST/source-inventory.txt" "$TEST/restored-inventory.txt"
echo POSTGRES_DISPOSABLE_RESTORE_INVENTORY_PASS
docker rm -f -v "$RID" >/dev/null
RID=""
trap - EXIT
[[ "$(app_state)" == "$BEFORE" ]]
curl -fsS --max-time 10 http://127.0.0.1:18080/api/health |
 python3 -c 'import json,sys;d=json.load(sys.stdin);assert d["status"]=="ok" and d["governance"]["tenantIsolationEnforced"] is True'
for cid in "$DB" "$PROVIDER" "$GATEWAY"; do
 [[ "$(docker inspect --format '{{.State.Health.Status}}' "$cid")" == healthy ]]
done
echo COMMERCIAL_API_AND_WORKER_PRESERVED
echo "===== EVOLUTION_V4_PRIVATE_QUALIFICATION_PASS ====="
echo "Two unpaired synthetic instances and private backup retained for audited cleanup."
echo "Egress, pairing, inbound, attendance and commercial activation remain disabled."
# LOW-02, real device revocation, IAM and real WhatsApp E2E are not certified here.
