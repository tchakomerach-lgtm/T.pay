import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

test("migration 102 constrains agent-device binding to the same organization", async () => {
  const sql = await readFile(join(process.cwd(), "migrations/144_microfinance_field_device_tenant_fk.sql"), "utf8");
  assert.match(sql, /UNIQUE INDEX IF NOT EXISTS ux_api_devices_organization_device/);
  assert.ok(sql.includes("FOREIGN KEY (organization_id, device_id)"));
  assert.ok(sql.includes("REFERENCES api_devices (organization_id, id)"));
});
