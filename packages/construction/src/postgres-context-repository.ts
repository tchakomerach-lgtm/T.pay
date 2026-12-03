import type { Pool, PoolClient } from "pg";
import type { ConstructionCommandPrincipal } from "./command-governance.js";

/** Returns only minimal, tenant-scoped facts needed to resolve a user's natural-language reference. */
export class PostgresConstructionContextRepository {
  constructor(private readonly pool: Pool) {}

  async getAuthorizedFacts(principal: ConstructionCommandPrincipal): Promise<readonly string[]> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN READ ONLY");
      await client.query(
        "SELECT set_config('tpay.tenant_id',$1,true),set_config('tpay.organization_id',$2,true)",
        [principal.tenantId, principal.organizationId]
      );
      const projects = await client.query(
        "SELECT id,code,name,status,version,planned_start_date,planned_end_date FROM construction_projects WHERE tenant_id=$1 AND organization_id=$2 ORDER BY updated_at DESC LIMIT 20",
        [principal.tenantId, principal.organizationId]
      );
      const sites = await client.query(
        "SELECT id,project_id,code,name,status FROM construction_sites WHERE tenant_id=$1 AND organization_id=$2 ORDER BY updated_at DESC LIMIT 15",
        [principal.tenantId, principal.organizationId]
      );
      const tasks = await client.query(
        "SELECT id,project_id,site_id,title,status,priority,due_date,version FROM construction_tasks WHERE tenant_id=$1 AND organization_id=$2 ORDER BY updated_at DESC LIMIT 30",
        [principal.tenantId, principal.organizationId]
      );
      const facts: string[] = [];
      for (const row of projects.rows) facts.push("PROJECT " + JSON.stringify(row));
      for (const row of sites.rows) facts.push("SITE " + JSON.stringify(row));
      for (const row of tasks.rows) facts.push("TASK " + JSON.stringify(row));
      return facts.slice(0, 30);
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  }
}
