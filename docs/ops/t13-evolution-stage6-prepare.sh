#!/usr/bin/env bash
# T13.7 - create an unpaired, privately scoped pilot instance.
# No IAM write, external egress, application restart, or WhatsApp connection.
set -Eeuo pipefail
umask 077
cd "$HOME"
unset DOCKER_CONTEXT
export DOCKER_HOST=unix:///run/t13-docker/docker.sock
P=atendevende-t13-evolution
APP=ghcr.io/faabio3131/ai-sales-saas-vendedor-ia@sha256:5e5ea04b335a6588368259bb0ebb53f4ad11b0a6782c0b23ae71e521d2cfb7bd
V4_ID=sha256:77f29e7130a58874ad44b346f26a233329b82a8925061f82ee2851e087b46ba3
TENANT=tenant-pilot-001
UNIT=main
PROJECT=ai-sales-saas-vendedor-ia-prod
fail(){ echo "$1" >&2; exit 1; }
[[ "$(id -un)" == atendevende_t13 && "$(hostname)" == vmi3683268 ]] || fail WRONG_HOST_OR_USER
[[ -t 0 ]] || fail INTERACTIVE_TERMINAL_REQUIRED
docker info --format '{{json .SecurityOptions}}' | python3 -c 'import json,sys;assert "name=rootless" in json.load(sys.stdin)'
shopt -s nullglob
stages=("$HOME"/.t13-evolution-pr43.*)
[[ "${#stages[@]}" == 1 && -d "${stages[0]}" && ! -L "${stages[0]}" ]] || fail AMBIGUOUS_STAGE
STAGE=$(realpath -e "${stages[0]}")
PRIVATE="$STAGE/private"
cd "$STAGE"
exec 9>"$STAGE/.stage4.lock"
flock -n 9 || fail CONCURRENT_OPERATION
[[ -d "$PRIVATE" && ! -L "$PRIVATE" && "$(stat -c %a "$PRIVATE")" == 700 ]]
TEST="$PRIVATE/stage5-qualification"
[[ -d "$TEST" && ! -L "$TEST" && "$(stat -c %a "$TEST")" == 700 ]]
[[ -f "$TEST/fixtures.json" && ! -L "$TEST/fixtures.json" && "$(stat -c %a "$TEST/fixtures.json")" == 600 ]]
[[ -f "$TEST/evolution-synthetic.dump" && ! -L "$TEST/evolution-synthetic.dump" ]]
[[ -f "$TEST/evolution-synthetic.dump.sha256" && ! -L "$TEST/evolution-synthetic.dump.sha256" ]]
[[ "$(sha256sum "$TEST/evolution-synthetic.dump" | cut -d ' ' -f 1)" == "$(cut -d ' ' -f 1 "$TEST/evolution-synthetic.dump.sha256")" ]]
echo STAGE5_BACKUP_INTEGRITY_PASS
get_cid(){
 local c
 c=$(docker ps -q --filter "label=com.docker.compose.project=$1" --filter "label=com.docker.compose.service=$2")
 [[ -n "$c" && "$c" != *$'\n'* ]]
 docker inspect --format '{{.Id}}' "$c"
}
API=$(get_cid atendevende-t13 atendevende-api)
WORKER=$(get_cid atendevende-t13 payment-reconciler)
PROVIDER=$(get_cid "$P" evolution-provider)
GATEWAY=$(get_cid "$P" evolution-gateway)
DB=$(get_cid "$P" evolution-postgres)
for c in "$API" "$WORKER"; do
 [[ "$(docker inspect --format '{{.Config.Image}} {{.State.Health.Status}}' "$c")" == "$APP healthy" ]]
done
[[ "$(docker inspect --format '{{.Image}} {{.State.Health.Status}}' "$PROVIDER")" == "$V4_ID healthy" ]]
for c in "$GATEWAY" "$DB"; do
 [[ "$(docker inspect --format '{{.State.Health.Status}}' "$c")" == healthy ]]
done
[[ "$(cat /opt/atendevendeia-t13-runtime/.t13-certified-image)" == "$APP" ]]
for c in "$PROVIDER" "$GATEWAY" "$DB"; do [[ -z "$(docker port "$c")" ]]; done
python3 - "$PROVIDER" "$GATEWAY" "$DB" "$P" <<'PY'
import json,subprocess,sys
provider,gateway,db,p=sys.argv[1:]
expected={provider:{p+"_provider-backend",p+"_provider-egress"},gateway:{p+"_provider-backend","t13-evolution-commercial-private"},db:{p+"_provider-backend"}}
for c,ns in expected.items():
    d=json.loads(subprocess.check_output(["docker","inspect",c]))[0]
    assert set(d["NetworkSettings"]["Networks"])==ns
for n in set.union(*expected.values()):
    d=json.loads(subprocess.check_output(["docker","network","inspect",n]))[0]
    assert d["Internal"] is True
    assert set((d.get("Containers") or {}).keys())=={c for c,ns in expected.items() if n in ns}
print("PRIVATE_NETWORK_ISOLATION_PASS")
PY
docker exec "$API" node -e '
for(const k of ["EVOLUTION_PAIRING_ENABLED","EVOLUTION_INBOUND_ENABLED","ATENDEVENDE_PILOT_LIVE_ENABLED","ATENDEVENDE_PILOT_GO_LIVE_APPROVED"]){if(process.env[k]!=="false")process.exit(1)}
if(process.env.EVOLUTION_ATTENDANCE_ENABLED==="true")process.exit(1);
console.log("COMMERCIAL_FLAGS_FALSE_PASS")'
docker exec -i "$PROVIDER" node -e '
const fs=require("node:fs");
(async()=>{const f=JSON.parse(fs.readFileSync(0,"utf8"));if(!Array.isArray(f)||f.length!==2||new Set(f.map(x=>x.name)).size!==2)throw Error();
const r=await fetch("http://127.0.0.1:8080/instance/fetchInstances",{headers:{apikey:process.env.AUTHENTICATION_API_KEY},signal:AbortSignal.timeout(8000)});
if(!r.ok)throw Error();const rows=await r.json();if(!Array.isArray(rows)||rows.length!==2||!f.every(x=>rows.some(y=>y.name===x.name&&y.connectionStatus==="close"&&!y.ownerJid)))throw Error();
console.log("EXACT_TWO_UNPAIRED_FIXTURES_PASS")})().catch(()=>{console.error("PROVIDER_INVENTORY_GATE_FAILED");process.exit(1)})' <"$TEST/fixtures.json"
PILOT="$PRIVATE/stage6-pilot"
[[ ! -e "$PILOT" && ! -L "$PILOT" ]] || fail PREVIOUS_PILOT_PREPARATION_EXISTS
printf 'Informe o telefone de homologacao (DDD + numero, sem espacos): '
IFS= read -r -s PHONE
printf '\n'
if [[ "$PHONE" =~ ^[1-9][0-9]{9,10}$ ]]; then PHONE="55$PHONE"; fi
[[ "$PHONE" =~ ^55[1-9][0-9]{9,10}$ ]] || fail PHONE_FORMAT_INVALID
# The phone is passed on stdin, never as a command-line argument.
printf '%s' "$PHONE" | docker exec -i "$API" node -e '
const fs=require("node:fs"),{createHash}=require("node:crypto");
const {initializeApp,applicationDefault}=require("firebase-admin/app"),{getFirestore}=require("firebase-admin/firestore");
(async()=>{const t="tenant-pilot-001",u="main",project="ai-sales-saas-vendedor-ia-prod",phone=fs.readFileSync(0,"utf8");
if(process.env.FIREBASE_PROJECT_ID!==project||!/^55[1-9][0-9]{9,10}$/.test(phone))throw Error("SCOPE");
const hash=a=>createHash("sha256").update(JSON.stringify(a)).digest("hex"), k=hash([t,u]);
const db=getFirestore(initializeApp({projectId:project,credential:applicationDefault()}));
try{
 const [sub,profile,modules,meta,evo,res,users]=await Promise.all([
  db.collection("subscriptions").doc(t).get(),db.collection("businessProfiles").doc(k).get(),
  db.collection("unitCapabilityAssignments").doc(k).get(),db.collection("merchantWhatsAppConnections").doc(k).get(),
  db.collection("merchantEvolutionConnections").doc(k).get(),db.collection("evolutionPhoneReservations").doc(hash([phone])).get(),
  db.collection("users").where("tenantId","==",t).limit(25).get()]);
 const s=sub.data(),now=Date.now();
 if(!s||s.tenantId!==t||s.status!=="ACTIVE"||!["BASIC","STANDARD","PRO","PREMIUM"].includes(s.planCode)||!(Date.parse(s.periodStart)<=now&&Date.parse(s.periodEnd)>now))throw Error("PLAN");
 if(!profile.exists||profile.get("tenantId")!==t||profile.get("unitId")!==u||!modules.exists||modules.get("tenantId")!==t||modules.get("unitId")!==u)throw Error("PROFILE");
 if(meta.get("status")==="ACTIVE"||evo.exists||res.exists)throw Error("EXISTING_CHANNEL_OR_PHONE_RESERVATION");
 if(!users.docs.some(x=>x.get("role")==="OWNER"&&x.get("status")==="ACTIVE"))throw Error("OWNER");
 console.log("PILOT_AND_PHONE_RESERVATION_PREFLIGHT_PASS")
}finally{await db.terminate()}})().catch(e=>{console.error("PILOT_PREFLIGHT_FAILED:"+(/^(SCOPE|PLAN|PROFILE|EXISTING_CHANNEL_OR_PHONE_RESERVATION|OWNER)$/.test(e.message)?e.message:"FIRESTORE"));process.exit(1)})'
mkdir -m 700 "$PILOT"
printf '%s' "$PHONE" | python3 -c '
import hashlib,json,secrets,sys
t,u="tenant-pilot-001","main"
h=hashlib.sha256(json.dumps([t,u],separators=(",",":")).encode()).hexdigest()
p=sys.stdin.read()
cred={"tenantId":t,"unitId":u,"instanceName":"avc-"+h[:40],"apiKey":secrets.token_hex(48),"webhookToken":secrets.token_hex(48),"expectedOwnerPhone":p}
with open(sys.argv[1],"x") as f: json.dump(cred,f,separators=(",",":"))
' "$PILOT/evolution-credential.json"
unset PHONE
[[ "$(stat -c %a "$PILOT/evolution-credential.json")" == 600 ]]
# Create without phone, QR, or webhook. Global key never leaves provider.
docker exec -i "$PROVIDER" node -e '
const fs=require("node:fs"),crypto=require("node:crypto");
(async()=>{const c=JSON.parse(fs.readFileSync(0,"utf8"));const h=crypto.createHash("sha256").update(JSON.stringify([c.tenantId,c.unitId])).digest("hex");if(c.tenantId!=="tenant-pilot-001"||c.unitId!=="main"||c.instanceName!=="avc-"+h.slice(0,40)||!(/^[a-f0-9]{96}$/).test(c.apiKey)||!(/^[a-f0-9]{96}$/).test(c.webhookToken)||c.apiKey===c.webhookToken)throw Error();
const base="http://127.0.0.1:8080",admin=process.env.AUTHENTICATION_API_KEY;
const r=await fetch(base+"/instance/create",{method:"POST",headers:{apikey:admin,"Content-Type":"application/json"},body:JSON.stringify({instanceName:c.instanceName,token:c.apiKey,integration:"WHATSAPP-BAILEYS",qrcode:false}),signal:AbortSignal.timeout(20000)});
if(!r.ok){console.error("PILOT_CREATE_HTTP_"+r.status);process.exit(1)}await r.arrayBuffer();
const q=await fetch(base+"/instance/connectionState/"+c.instanceName,{headers:{apikey:c.apiKey},signal:AbortSignal.timeout(8000)});
const x=await q.json();if(!q.ok||x.instance?.instanceName!==c.instanceName||x.instance.state!=="close")throw Error();
const f=await fetch(base+"/instance/fetchInstances?instanceName="+c.instanceName,{headers:{apikey:c.apiKey},signal:AbortSignal.timeout(8000)});
const rows=await f.json();if(!f.ok||!Array.isArray(rows)||rows.length!==1||rows[0].name!==c.instanceName||rows[0].ownerJid)throw Error();
console.log("PILOT_UNPAIRED_INSTANCE_PASS")})().catch(()=>{console.error("PILOT_CREATE_OR_READBACK_FAILED");process.exit(1)})' <"$PILOT/evolution-credential.json"
[[ "$(get_cid atendevende-t13 atendevende-api)" == "$API" ]]
[[ "$(get_cid atendevende-t13 payment-reconciler)" == "$WORKER" ]]
echo "SECRET_ID=$(python3 -c 'import hashlib,json;print("avevo-"+hashlib.sha256(json.dumps(["tenant-pilot-001","main"],separators=(",",":")).encode()).hexdigest()[:48])')"
echo "PRIVATE_CREDENTIAL_PREPARED"
echo "===== STAGE6_PILOT_PRIVATE_PREPARATION_PASS ====="
echo "No IAM writes, no phone pairing, no external egress. Preserve private file for secure operator provisioning."
