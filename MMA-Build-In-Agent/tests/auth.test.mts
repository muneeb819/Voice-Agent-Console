import assert from "node:assert/strict";
import { decideAccess } from "../src/lib/auth.ts";

const basic = (pw: string, user = "admin") => "Basic " + Buffer.from(`${user}:${pw}`).toString("base64");
const req = (pathname: string, extra: Partial<{ authorization: string | null; gatewayToken: string | null }> = {}) => ({
  pathname, authorization: null, gatewayToken: null, ...extra,
});
const prod = { NODE_ENV: "production", CONSOLE_PASSWORD: "s3cret", GATEWAY_TOKEN: "gw-token", PATCHBAY_WEBHOOK_SECRET: "hook" };

// health is always open
assert.equal(decideAccess(req("/api/health"), { NODE_ENV: "production" }).allow, true);

// password set: pages and API need it
assert.deepEqual(decideAccess(req("/"), prod), { allow: false, status: 401, message: "Sign in required." });
assert.equal(decideAccess(req("/api/settings"), prod).allow, false);
assert.equal(decideAccess(req("/api/settings", { authorization: basic("wrong") }), prod).allow, false);
assert.equal(decideAccess(req("/api/settings", { authorization: basic("s3cret") }), prod).allow, true);
assert.equal(decideAccess(req("/api/settings", { authorization: basic("s3cret", "") }), prod).allow, true, "any user name");
assert.equal(decideAccess(req("/", { authorization: "Basic !!!notbase64" }), prod).allow, false);

// gateway token
assert.equal(decideAccess(req("/api/playbook-sessions", { gatewayToken: "gw-token" }), prod).allow, true);
assert.equal(decideAccess(req("/api/playbook-sessions", { gatewayToken: "nope" }), prod).allow, false);
assert.equal(decideAccess(req("/api/settings", { gatewayToken: "change-me" }), { ...prod, GATEWAY_TOKEN: "change-me" }).allow, false, "placeholder token never works");
assert.equal(decideAccess(req("/api/settings", { gatewayToken: "" }), { ...prod, GATEWAY_TOKEN: "" }).allow, false, "empty token never works");

// webhook: own secret, refused outright when the secret is missing or a placeholder
assert.equal(decideAccess(req("/api/webhooks/inbound"), prod).allow, true);
for (const bad of ["", "change-me", undefined]) {
  const d = decideAccess(req("/api/webhooks/inbound"), { ...prod, PATCHBAY_WEBHOOK_SECRET: bad });
  assert.equal(d.allow, false);
  assert.equal((d as { status: number }).status, 503);
}

// no password: production refuses, development is open, explicit opt-out works
const noPw = decideAccess(req("/"), { NODE_ENV: "production" });
assert.equal(noPw.allow, false);
assert.equal((noPw as { status: number }).status, 503);
assert.equal(decideAccess(req("/"), { NODE_ENV: "development" }).allow, true);
assert.equal(decideAccess(req("/"), { NODE_ENV: "production", CONSOLE_AUTH: "off" }).allow, true);

console.log("ALL AUTH CHECKS PASSED");
