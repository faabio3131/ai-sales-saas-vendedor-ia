"""Synthetic cross-system fixture: real NFCore authority with consumer-derived source."""
from __future__ import annotations

import argparse
import json
import os
import secrets
import tempfile
from pathlib import Path

import uvicorn
from fastapi.testclient import TestClient
from pytest import MonkeyPatch

from test_bling_canonical import mapping, signing_material
from test_governed_sales_http import (
    PREPARE, PROPOSE, RECIPIENT, SERVICE, approve, command, create_fixture_app,
    enable_module, human_client, ref,
)
from test_sales_source_preparation import _headers, sales_setup

from kordena_fiscal.persistence.sqlite import SqliteFiscalDatabase
from kordena_fiscal.runtime.sales_governance import CONTRACT
from kordena_fiscal.security.human_identity import PortalRole
from kordena_fiscal.web.human_auth import SESSION_COOKIE, CSRF_COOKIE, CSRF_HEADER


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--port", required=True, type=int)
    args = parser.parse_args()
    if not 1024 <= args.port <= 65535 or args.output.exists() or args.output.is_symlink():
        raise ValueError("invalid synthetic fixture destination")
    for name in tuple(os.environ):
        if name.startswith("NFCORE_"):
            del os.environ[name]
    source = json.loads(args.source.read_text(encoding="utf-8"))
    assert source["tenant_id"] == "commercial-tenant"
    assert source["unit_id"] == "commercial-unit"
    assert source["amount_minor"] == 1000 and source["currency"] == "BRL"
    secret = secrets.token_urlsafe(48)
    with tempfile.TemporaryDirectory(prefix="nfcore-consumer-journal-") as directory:
        root = Path(directory)
        db = SqliteFiscalDatabase(root / "fixture.sqlite")
        db.initialize()
        with MonkeyPatch.context() as patch:
            _, _, body, policies, _calls, _root = sales_setup.__wrapped__(
                db, mapping.__wrapped__(), signing_material.__wrapped__(), root, patch,
            )
            enable_module(db)
            world = create_fixture_app(db, secret=secret)
            web = TestClient(world[0], base_url="https://nfcore.test")
            reviewer = human_client(world, PortalRole.ACCOUNTANT)

            def seed(proposal, key):
                reply = web.post(PROPOSE, json=proposal, headers=_headers(
                    key, Authorization="Bearer " + secret,
                ))
                reply.raise_for_status()
                return ref(approve(reviewer, proposal, reply.json(), "approve-" + key))

            product = seed(command("product", "fixture-product", {
                "product_id": "p1", "profile_version": 1,
            }), "product")
            recipient = seed(command("recipient", "fixture-recipient", RECIPIENT), "recipient")
            service = seed(command("service", "fixture-service", SERVICE), "service")
            approved = seed(command("review", source["snapshot_id"], {
                "source": source, "document_kind": "nfce", "issued_at": body["issued_at"],
                "jurisdiction": body["jurisdiction"], "policy_sha256": policies["nfce"],
                "recipient_ref": recipient,
                "lines": [{k: v for k, v in body["items"][0].items() if k != "product_id"}
                          | {"ref": product}],
                "payments": body["payments"], "change_amount": "0.00",
            }), "review")
            config = {
                "synthetic": True, "base_url": f"http://127.0.0.1:{args.port}",
                "headers": _headers("fixture-prepare", Authorization="Bearer " + secret),
                "path": PREPARE, "request": {
                    "contract_version": CONTRACT, "source": source, "review": approved,
                },
                "recipient": recipient, "product": product, "service": service,
                "policy_sha256": policies["nfce"],
                "issued_at": body["issued_at"],
                # Private harness-only synthetic human authority. Never pass
                # these headers to the commercial runtime or any browser.
                "reviewer_test": {
                    "Cookie": f"{SESSION_COOKIE}={reviewer.cookies[SESSION_COOKIE]}; "
                              f"{CSRF_COOKIE}={reviewer.cookies[CSRF_COOKIE]}",
                    CSRF_HEADER: reviewer.cookies[CSRF_COOKIE],
                },
            }
            fd = os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            try:
                with os.fdopen(fd, "w", encoding="utf-8") as stream:
                    json.dump(config, stream)
                uvicorn.run(world[0], host="127.0.0.1", port=args.port, access_log=False)
            finally:
                args.output.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
