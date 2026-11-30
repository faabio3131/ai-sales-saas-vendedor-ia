"""Two synthetic fiscal accounts on the unmodified, pinned NFCore runtime.

This is fixture construction through NFCore's own types and repositories. Both
workloads have exact independent grants; the consumer never receives human
approval authority. No provider gateway or transmission permission is installed.
"""
from __future__ import annotations

import hashlib
import json
from dataclasses import replace
from datetime import UTC, datetime, timedelta

from test_governed_sales_http import KEY, human_client
from test_sales_source_preparation import HOST

from kordena_fiscal.application.service import FiscalApplicationService
from kordena_fiscal.control_plane import FiscalOrganization, FiscalUnitRegistration
from kordena_fiscal.control_plane.commercial import (
    ConfiguredFiscalOperation, ProviderBinding, UnitModuleBinding,
)
from kordena_fiscal.domain import (
    Cnpj, FiscalAccountBinding, FiscalAccountId, FiscalDocumentKind,
    FiscalEnvironment, FiscalUnitId, HostNamespace, HostScope,
)
from kordena_fiscal.runtime.fiscal_runtime import (
    CanonicalBridgeRequestExecutor, CanonicalBridgeSecurityBoundary,
    CanonicalFiscalOperationPath,
)
from kordena_fiscal.runtime.governed_sales_bridge import build_governed_handlers
from kordena_fiscal.runtime.native_sale_policy import sale_policy_key
from kordena_fiscal.runtime.sales_governance import MODULE_ID
from kordena_fiscal.security.human_identity import (
    HumanAccount, HumanIdentityService, InMemoryHumanAccountRepository,
    InMemoryWebSessionRepository, PortalRole, ScryptPasswordHasher,
)
from kordena_fiscal.security.human_mfa import HumanMfaService, InMemoryHumanMfaStore
from kordena_fiscal.security.s2s import (
    CallerIdentity, FiscalCapability, HostScopeGrant, InMemorySecurityAuditSink,
    S2SAuthorizer, WorkloadAuthenticator, WorkloadCredentialRecord,
)
from kordena_fiscal.vault.encrypted_a1 import EncryptedA1Vault
from kordena_fiscal.web import create_app
from kordena_fiscal.web.fiscal_registry import create_fiscal_registry_router

SECOND_TENANT = "commercial-tenant-b"
SECOND_UNIT = "commercial-unit"
SECOND_BINDING = "sales-bridge-binding-b"


def synthetic_material(cnpj):
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.hazmat.primitives.serialization import pkcs12
    from cryptography.x509.oid import NameOID, ObjectIdentifier
    from kordena_fiscal.vault import EphemeralCertificateMaterial

    now = datetime.now(UTC)
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Synthetic second company")])
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name)
            .public_key(key.public_key()).serial_number(x509.random_serial_number())
            .not_valid_before(now - timedelta(days=1)).not_valid_after(now + timedelta(days=1))
            .add_extension(x509.SubjectAlternativeName([
                x509.OtherName(ObjectIdentifier("2.16.76.1.3.3"), b"\x0c\x0e" + cnpj.encode()),
            ]), critical=False)
            .add_extension(x509.KeyUsage(
                digital_signature=True, content_commitment=False, key_encipherment=True,
                data_encipherment=False, key_agreement=False, key_cert_sign=False,
                crl_sign=False, encipher_only=False, decipher_only=False,
            ), critical=True).sign(key, hashes.SHA256()))
    return EphemeralCertificateMaterial(
        reference_id="synthetic-second-company", password=b"test-only",
        pkcs12_bytes=pkcs12.serialize_key_and_certificates(
            b"test-only", key, cert, None, serialization.BestAvailableEncryption(b"test-only"),
        ),
    )


def seed_second_account(db, scope, policy_root, first_material, patch):
    now = datetime.now(UTC)
    second = replace(scope, tenant_id="tenant-b", unit_id="unit")
    cnpj = "11222333000181"
    with db() as uow:
        original = uow.control_plane.resolve_profile(
            host_namespace=HOST, tenant_id=scope.tenant_id, unit_id=scope.unit_id,
            environment=scope.environment, instant=now,
        )
        product = uow.commercial.resolve_product_profile(
            tenant_id=scope.tenant_id, unit_id=scope.unit_id, environment=scope.environment,
            product_id="p1", instant=now,
        )
        assert original is not None and product is not None
        issuer = replace(original, profile_id="issuer-b", scope=second, cnpj=Cnpj(cnpj))
        uow.control_plane.add_organization(FiscalOrganization("tenant-b", "Synthetic B"))
        uow.control_plane.add_unit(FiscalUnitRegistration(
            "tenant-b", "unit", "Synthetic B", frozenset({FiscalEnvironment.HOMOLOGATION}),
        ))
        uow.control_plane.add_profile(issuer)
        uow.commercial.add_product_profile(replace(product, profile_id="product-b", scope=second))
        uow.bindings.add(FiscalAccountBinding(
            binding_id=SECOND_BINDING,
            host_scope=HostScope(HostNamespace(HOST), SECOND_TENANT, SECOND_UNIT),
            fiscal_account_id=FiscalAccountId("tenant-b"), fiscal_unit_id=FiscalUnitId("unit"),
        ))
        uow.commercial.put_module_binding(UnitModuleBinding(
            "tenant-b", "unit", FiscalEnvironment.HOMOLOGATION, MODULE_ID,
        ))
        for kind in (FiscalDocumentKind.NFE, FiscalDocumentKind.NFCE):
            uow.commercial.put_provider_binding(ProviderBinding(
                binding_id="second-" + kind.value, tenant_id="tenant-b", unit_id="unit",
                environment=FiscalEnvironment.HOMOLOGATION, document_kind=kind,
                jurisdiction=issuer.address.jurisdiction, operation=ConfiguredFiscalOperation.AUTHORIZE,
                provider_id="sefaz-mg-homologacao-" + kind.value + "4",
            ))
        uow.commit()
    for kind in (FiscalDocumentKind.NFE, FiscalDocumentKind.NFCE):
        policy = json.loads((policy_root / (sale_policy_key(scope, kind) + ".json")).read_bytes())
        policy.update(tenant_id="tenant-b", unit_id="unit", issuer_profile_id=issuer.profile_id,
                      policy_id="synthetic-second-company")
        raw = json.dumps(policy).encode()
        name = sale_policy_key(second, kind)
        (policy_root / (name + ".json")).write_bytes(raw)
        (policy_root / (name + ".sha256")).write_text(hashlib.sha256(raw).hexdigest())
    materials = {("tenant", "unit", original.cnpj.value): first_material,
                 ("tenant-b", "unit", cnpj): synthetic_material(cnpj)}

    class ScopedVault:
        def resolve(self, *, scope, issuer_cnpj):
            assert scope.environment is FiscalEnvironment.HOMOLOGATION
            assert scope.host_namespace == HOST
            return materials[(scope.tenant_id, scope.unit_id, issuer_cnpj)]

    patch.setattr(EncryptedA1Vault, "from_environ", staticmethod(lambda: ScopedVault()))


def create_multiscope_app(db, primary_secret, second_secret):
    now = datetime.now(UTC)
    caps = frozenset({FiscalCapability.FISCAL_GOVERNANCE_READ,
                      FiscalCapability.FISCAL_GOVERNANCE_PROPOSE,
                      FiscalCapability.SALE_GOVERNED_PREPARE, FiscalCapability.SALE_PREPARE})
    credentials = []
    for tenant, unit, credential_id, secret in (
        ("commercial-tenant", "commercial-unit", "sales-fixture", primary_secret),
        (SECOND_TENANT, SECOND_UNIT, "sales-fixture-b", second_secret),
    ):
        caller = CallerIdentity(
            "synthetic-" + credential_id, HostNamespace(HOST), caps,
            (HostScopeGrant(tenant, unit),), frozenset({FiscalEnvironment.HOMOLOGATION}),
        )
        credentials.append(WorkloadCredentialRecord.from_secret(
            credential_id=credential_id, caller=caller, secret=secret,
            valid_from=now - timedelta(minutes=1), expires_at=now + timedelta(hours=2),
        ))
    path = CanonicalFiscalOperationPath(FiscalApplicationService(db), handlers=build_governed_handlers(db, KEY))
    security = CanonicalBridgeSecurityBoundary(
        authenticator=WorkloadAuthenticator(tuple(credentials)),
        authorizer=S2SAuthorizer(bindings=path, audit_sink=InMemorySecurityAuditSink()),
    )
    hasher = ScryptPasswordHasher()
    accounts = tuple(HumanAccount(
        account_id="synthetic-" + tenant + "-" + role.value,
        email=tenant + "-" + role.value + "@example.test",
        password_hash=hasher.hash("synthetic-fixture-password"), tenant_id=tenant,
        role=role, unit_ids=frozenset({"unit"}),
    ) for tenant in ("tenant", "tenant-b")
      for role in (PortalRole.OWNER, PortalRole.ACCOUNTANT, PortalRole.OPERATOR))
    identity = HumanIdentityService(
        accounts=InMemoryHumanAccountRepository(accounts), sessions=InMemoryWebSessionRepository(), password_hasher=hasher,
    )
    store = InMemoryHumanMfaStore()
    mfa = HumanMfaService(store=store, encryption_key=KEY)
    app = create_app(
        security=security, executor=CanonicalBridgeRequestExecutor(path), human_identity=identity, human_mfa=mfa,
        fiscal_registry_router=create_fiscal_registry_router(db, identity, mfa, KEY),
    )
    return app, identity, store, accounts


def second_reviewer(world):
    app, identity, store, accounts = world
    return human_client((app, identity, store, tuple(a for a in accounts if a.tenant_id == "tenant-b")), PortalRole.ACCOUNTANT)
