# Governed fiscal workspace: multiple companies and units

## Scope and authority

The authorized T13.7 closure removes the consumer's single-workload-per-process
restriction. One application process can resolve independent NFCore connections
for multiple authenticated companies and their explicitly configured units.
OWNER/ADMIN membership remains mandatory on every consumer request. The
existing tenant membership model does not introduce a new unit-level role.

NFCore remains the authority for its exact host grants, fiscal-account mappings,
policy, catalog approval, review, and preparation. The consumer configuration
described here **does not create or enlarge an NFCore grant**. A configured
binding without matching remote authority is rejected by the real Bridge.
There is no grant-management endpoint, credential form, issuance permission,
production enablement, or change to the independent NFCore repository.

Product, recipient and service catalog proposals use the existing governed
contract. The existing NF-e/NFC-e preparation limits remain: reviewed current
commercial source, integral PSP PIX, approved policy and references, SP/MG,
and homologation only. NFS-e remains governed service classification without
preparation or issuance. A preparation receipt is not a transmitted fiscal note.

## Private configuration

The existing flags `NFCORE_GOVERNED_UI_ENABLED=true` and
`NFCORE_SALES_GOVERNANCE_ENABLED=true` are required; legacy
`NFCORE_SALES_PREPARATION_ENABLED=true` disables this mode. No deployed flag
is changed by this implementation.

Set `NFCORE_WORKSPACE_BINDINGS_FILE` to an operator-managed absolute path.
The file contains a strict object with `contractVersion` equal to
`atendevende.nfcore-workspace-bindings/v1` and a `bindings` array. Each binding
has exactly these fields:

| Field | Meaning |
|---|---|
| `tenantId`, `unitId` | Exact consumer scope; identifiers already authorized by its membership and the NFCore grant |
| `origin` | Approved NFCore HTTPS origin, without credentials, path, query or fragment; loopback HTTP only in tests |
| `credentialId` | NFCore workload credential identity, dedicated to this scope |
| `secretFile` | Absolute private path to that workload's opaque token |
| `enabled` | Explicit local enablement boolean |
| `expiresAt` | Canonical UTC ISO timestamp after which local use stops |

The registry has a 512 KiB and 1,000-binding limit. Unknown fields, schema
versions, duplicate tenant/unit pairs, shared origin/credential identities,
shared secret-file paths, invalid origins or dates fail closed. Empty `bindings`
is a valid configuration with every workspace disabled. Disabled or expired
entries do not appear in discovery.

Both registry and tokens must be regular files owned by the process user with
no permissions for group or others (0400/0600), one hard link, and no final
symlink. The token is read only by the server and must be 32–4096 printable
ASCII characters. Errors omit file paths, credentials and provider diagnostics.
An invalid selected registry never falls back to the legacy environment pair.

If `NFCORE_WORKSPACE_BINDINGS_FILE` is absent, the previously qualified single
binding (`NFCORE_BRIDGE_TENANT_ID`, `NFCORE_BRIDGE_UNIT_ID`, origin, credential ID,
and private secret file) remains supported. Setting an empty registry path is
an error, not an instruction to use the old credential.

## Lifecycle and isolation

There is no application cache of grants, registry entries, or tokens. Discovery
and runtime creation reread private configuration. Each outbound Bridge HTTP
dispatch repeats the lookup and validates the binding and token fingerprint.
Removal, disabling, expiration, rotation, a changed origin, or a changed
credential blocks an older service instance before its next network operation.
This includes a change between approved-review lookup and preparation.

Replace registry and token files atomically with correct ownership and mode.
After rotation, create a new request; an old request must not silently switch
credentials midway through a fiscal command. No restart or cache flush is
needed. NFCore independently checks its credential and exact grant on every
request. A request already accepted remotely can still complete; its receipt
must remain auditable rather than being represented as an operation that never
happened. This guard cannot retract an already transmitted HTTP request.

An existing local preparation ACK is historical evidence. A repeated governed
preparation request revalidates the same canonical source/review at NFCore with
a separate HTTP verification key, so an old HTTP response cache cannot hide a
revoked product, recipient, policy or review. NFCore must return a replay of
the identical prepared document; the consumer then rereads the commercial
source after that HTTP exchange. A different reference, a changed source or
remote revocation blocks the response without deleting the historical ACK.
This does not retry issuance or create a second commercial preparation identity.

`GET /api/fiscal-governance/status` returns only the authenticated tenant and
its available `unitIds`, plus the existing homologation/no-issuance flags.
The compatible `unitId` is populated only when exactly one unit is available.
Multiple units require an explicit selection. Origin, private paths, token,
credential identity, other tenants, and fiscal PII are never returned.
`enabled` describes local workspace configuration, not remote readiness or a
fiscal approval. Every existing `/units/:unitId/...` command resolves the
selected scope again; no default-unit fallback is used.

The UI aborts previous requests and resets catalog/review/source/receipt state
on tenant or unit changes and on availability refresh. Responses still carry
tenant/unit bindings and are checked before rendering. No credentials or tax
classification are inferred from the selected unit.

## Executable evidence

- `tests/nfcoreFiscalMultitenant.test.ts` exercises registry validation,
  duplicate/ambiguous entries, revocation/expiry, private-file controls, legacy
  compatibility without fallback, sanitized errors, and status parsing. Its
  authenticated HTTP test uses two companies, two units in one company, three
  dedicated credentials, same external IDs, per-scope audit actors, role and
  membership denial, and a synthetic remote contract server. Transport tests
  verify revocation before a multi-step mutation and credential rotation.
- `tests/nfcoreGovernedReplay.test.ts` verifies remote revalidation, rejection
  of a changed/non-replay reference, source change during the remote check,
  preservation of historical ACKs, and active-lease exclusion.
- `tests/nfcoreFiscalUiBrowser.fixture.tsx` preserves the complete fiscal
  proposal/review/preparation journey and adds explicit multi-unit selection,
  cancellation of a delayed previous-unit response, tenant isolation, and
  state reset. It runs in the existing fiscal Chromium CI gate.
- `tests/nfcoreGovernedJournalE2E.test.ts` and the consumer-owned
  `tests/fixtures/nfcore-v1/multiscope_authority.py` exercise the unmodified
  NFCore runtime pinned at `dcef6466d4f9679c3657ac5f035cad67852b100d`.
  Two separate synthetic fiscal accounts, issuer CNPJs, ephemeral A1 material,
  exact workload grants, fiscal profiles and policies share one real server.
  Actual commercial Firestore snapshots traverse authenticated consumer HTTP,
  independent fiscal-human approval, signed preparation, persisted ACK and
  replay. Cross-company source and credential attempts, remote product
  revocation, and local binding revocation are rejected. No live credentials,
  taxpayers, PSP, tax authority transmission, or production system is used.

The exact final commit and successful CI results belong in the consolidated
closure matrix. A test definition alone is not a passing result or permission
to deploy or operate.
