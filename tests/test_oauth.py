"""OAuth 2.1 custom-connector flow tests (offline, temp sqlite).

Covers discovery metadata, dynamic client registration, PKCE S256
authorization-code exchange, refresh-token rotation + reuse detection,
revocation, and MCP access with an OAuth token alongside pi_eda_ tokens.
The JLCEDA binding gate must still apply to OAuth-authenticated calls.

    python3 -m unittest discover -s tests -v
"""
import base64
import hashlib
import os
import secrets
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "relay"))
import eda_relay as relay  # noqa: E402

REDIRECT = "https://claude.ai/api/mcp/auth_callback"
EMAIL = "oauth-test@example.com"


def pkce():
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(
        hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    return verifier, challenge


class OAuthTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        relay.init(os.path.join(cls.tmp.name, "auth.db"))

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def register(self, **kw):
        body = {"redirect_uris": [REDIRECT], "client_name": "Test Connector"}
        body.update(kw)
        return relay.oauth_register(body)

    def authorize_params(self, client_id, challenge, **kw):
        p = {"response_type": "code", "client_id": client_id,
             "redirect_uri": REDIRECT, "code_challenge": challenge,
             "code_challenge_method": "S256", "scope": "mcp",
             "resource": relay.OAUTH_RESOURCE, "state": "xyz"}
        p.update(kw)
        return p

    def full_flow(self):
        status, client = self.register()
        self.assertEqual(status, 201)
        verifier, challenge = pkce()
        c, err = relay.oauth_validate_authorize(
            self.authorize_params(client["client_id"], challenge))
        self.assertIsNone(err)
        code = relay.oauth_create_code(client["client_id"], EMAIL, REDIRECT,
                                       challenge, "mcp")
        status, tok = relay.oauth_token({
            "grant_type": "authorization_code", "code": code,
            "redirect_uri": REDIRECT, "client_id": client["client_id"],
            "code_verifier": verifier})
        self.assertEqual(status, 200, tok)
        return client, tok

    def test_discovery_metadata(self):
        prm = relay.oauth_protected_resource_metadata()
        self.assertTrue(prm["resource"].endswith("/eda-mcp"))
        self.assertEqual(prm["authorization_servers"], [relay.OAUTH_ISSUER])
        asm = relay.oauth_authorization_server_metadata()
        self.assertEqual(asm["code_challenge_methods_supported"], ["S256"])
        self.assertIn("authorization_code", asm["grant_types_supported"])
        self.assertTrue(asm["registration_endpoint"].endswith("/oauth/register"))

    def test_register_rejects_bad_redirect(self):
        status, _ = self.register(redirect_uris=["http://evil.example/cb"])
        self.assertEqual(status, 400)
        status, _ = self.register(redirect_uris=["https://x.example/cb#frag"])
        self.assertEqual(status, 400)
        status, client = self.register(
            redirect_uris=["http://127.0.0.1:8765/callback"])
        self.assertEqual(status, 201)

    def test_authorize_requires_pkce_and_registered_redirect(self):
        _, client = self.register()
        _, challenge = pkce()
        _, err = relay.oauth_validate_authorize(self.authorize_params(
            client["client_id"], challenge, code_challenge_method="plain"))
        self.assertEqual(err["error"], "invalid_request")
        _, err = relay.oauth_validate_authorize(self.authorize_params(
            client["client_id"], challenge,
            redirect_uri="https://evil.example/cb"))
        self.assertFalse(err.get("redirect"))
        _, err = relay.oauth_validate_authorize(self.authorize_params(
            "pi_client_unknown", challenge))
        self.assertEqual(err["error"], "invalid_client")

    def test_code_exchange_and_mcp_access(self):
        _, tok = self.full_flow()
        self.assertTrue(tok["access_token"].startswith("pi_oauth_"))
        self.assertEqual(tok["token_type"], "Bearer")
        # tools/list works; tools/call still gated by JLCEDA binding
        code, obj = relay.mcp_request(
            "Bearer " + tok["access_token"],
            {"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
        self.assertEqual(code, 200)
        self.assertEqual(len(obj["result"]["tools"]), 38)
        code, obj = relay.mcp_request(
            "Bearer " + tok["access_token"],
            {"jsonrpc": "2.0", "id": 2, "method": "tools/call",
             "params": {"name": "ping", "arguments": {}}})
        self.assertEqual(code, 200)
        self.assertIn("lceda_binding_required",
                      obj["result"]["content"][0]["text"])

    def test_code_single_use_and_pkce_enforced(self):
        _, client = self.register()
        verifier, challenge = pkce()
        code = relay.oauth_create_code(client["client_id"], EMAIL, REDIRECT,
                                       challenge, "mcp")
        status, _ = relay.oauth_token({
            "grant_type": "authorization_code", "code": code,
            "redirect_uri": REDIRECT, "client_id": client["client_id"],
            "code_verifier": "wrong-verifier"})
        self.assertEqual(status, 400)
        status, tok = relay.oauth_token({
            "grant_type": "authorization_code", "code": code,
            "redirect_uri": REDIRECT, "client_id": client["client_id"],
            "code_verifier": verifier})
        self.assertEqual(status, 200)
        status, _ = relay.oauth_token({
            "grant_type": "authorization_code", "code": code,
            "redirect_uri": REDIRECT, "client_id": client["client_id"],
            "code_verifier": verifier})
        self.assertEqual(status, 400)  # replay rejected

    def test_refresh_rotation_and_reuse_kills_family(self):
        client, tok = self.full_flow()
        status, tok2 = relay.oauth_token({
            "grant_type": "refresh_token",
            "refresh_token": tok["refresh_token"],
            "client_id": client["client_id"]})
        self.assertEqual(status, 200)
        self.assertNotEqual(tok2["refresh_token"], tok["refresh_token"])
        # reusing the old refresh token revokes the family
        status, _ = relay.oauth_token({
            "grant_type": "refresh_token",
            "refresh_token": tok["refresh_token"],
            "client_id": client["client_id"]})
        self.assertEqual(status, 400)
        code, _ = relay.mcp_request(
            "Bearer " + tok2["access_token"],
            {"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
        self.assertEqual(code, 401)

    def test_revoke_and_manual_token_coexist(self):
        client, tok = self.full_flow()
        relay.oauth_revoke({"token": tok["access_token"],
                            "client_id": client["client_id"]})
        code, _ = relay.mcp_request(
            "Bearer " + tok["access_token"],
            {"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
        self.assertEqual(code, 401)
        manual = relay.create_mcp_token(EMAIL, "manual")
        code, _ = relay.mcp_request(
            "Bearer " + manual["token"],
            {"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
        self.assertEqual(code, 200)


if __name__ == "__main__":
    unittest.main()
