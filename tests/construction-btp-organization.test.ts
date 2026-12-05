import test from "node:test";
import assert from "node:assert/strict";
import {
  assertOrganizationCapabilityEligible,
  getOrganizationCapabilityManifest
} from "../packages/organization/src/capability-catalog.js";

test("construction_company is a first-class organization type with a complete declarative BTP capability set", () => {
  const manifest = getOrganizationCapabilityManifest("construction_company");
  const btp = manifest.filter(item => item.id.startsWith("btp."));
  assert.ok(btp.length >= 18);
  assert.ok(btp.some(item => item.id === "btp.projects"));
  assert.ok(btp.some(item => item.id === "btp.sites"));
  assert.ok(btp.some(item => item.id === "btp.cost_control"));
  assert.ok(btp.some(item => item.id === "btp.quality"));
  assert.ok(btp.some(item => item.id === "btp.safety"));
  assert.ok(btp.some(item => item.id === "btp.ai_assistant"));
});

test("BTP capabilities are never implicitly activated before their runtime implementation and approval", () => {
  const manifest = getOrganizationCapabilityManifest("construction_company").filter(item => item.id.startsWith("btp."));
  assert.ok(manifest.length > 0);
  assert.equal(manifest.find(item => item.id === "btp.dashboard")?.implementationState, "contract_only");
  assert.equal(manifest.find(item => item.id === "btp.realtime")?.implementationState, "contract_only");
  for (const capability of manifest) {
    assert.equal(capability.eligible, true);
    assert.ok(capability.implementationState === "planned" || capability.implementationState === "contract_only");
    assert.equal(capability.provisioning, "approval_required");
    assert.equal(capability.activation, "pending_implementation");
  }
});

test("BTP capabilities are not eligible for unrelated organization types", () => {
  assert.throws(
    () => assertOrganizationCapabilityEligible("company", "btp.projects"),
    /ORGANIZATION_CAPABILITY_NOT_ELIGIBLE/
  );
  assert.throws(
    () => assertOrganizationCapabilityEligible("construction_company", "hospital.beds"),
    /ORGANIZATION_CAPABILITY_NOT_ELIGIBLE/
  );
});
