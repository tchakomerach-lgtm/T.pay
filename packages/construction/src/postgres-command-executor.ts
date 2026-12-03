import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type {
  ConstructionCommandExecutor,
  ConstructionCommandPlan,
  ConstructionCommandPrincipal
} from "./command-governance.js";

type JsonRecord = Readonly<Record<string, unknown>>;

function record(value: unknown): JsonRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("BTP_EXECUTOR_PAYLOAD_INVALID");
  return value as JsonRecord;
}

function requiredString(payload: JsonRecord, key: string, max = 240): string {
  const value = payload[key];
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new Error("BTP_EXECUTOR_FIELD_INVALID:" + key);
  return value.trim();
}

function optionalString(payload: JsonRecord, key: string, max = 4000): string | null {
  const value = payload[key];
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.length > max) throw new Error("BTP_EXECUTOR_FIELD_INVALID:" + key);
  return value;
}

function requiredUuid(payload: JsonRecord, key: string): string {
  const value = requiredString(payload, key, 64);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new Error("BTP_EXECUTOR_UUID_INVALID:" + key);
  }
  return value;
}

function optionalUuid(payload: JsonRecord, key: string): string | null {
  const value = payload[key];
  if (value === undefined || value === null || value === "") return null;
  return requiredUuid(payload, key);
}

function requiredDate(payload: JsonRecord, key: string): string {
  const value = requiredString(payload, key, 10);
  if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(value)) throw new Error("BTP_EXECUTOR_DATE_INVALID:" + key);
  const parsed = new Date(value + "T00:00:00.000Z");
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw new Error("BTP_EXECUTOR_DATE_INVALID:" + key);
  return value;
}

function optionalDate(payload: JsonRecord, key: string): string | null {
  return payload[key] === undefined || payload[key] === null || payload[key] === "" ? null : requiredDate(payload, key);
}

function expectedVersion(payload: JsonRecord): number {
  const value = payload.expectedVersion;
  if (!Number.isSafeInteger(value) || Number(value) < 1) throw new Error("BTP_EXECUTOR_EXPECTED_VERSION_REQUIRED");
  return Number(value);
}

function assertUuid(value: string, field: string): void {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new Error("BTP_EXECUTOR_UUID_INVALID:" + field);
  }
}

export class PostgresConstructionCommandExecutor implements ConstructionCommandExecutor {
  async execute(plan: ConstructionCommandPlan, principal: ConstructionCommandPrincipal, transaction: unknown): Promise<Readonly<Record<string, unknown>>> {
    const client = transaction as PoolClient;
    if (!client || typeof client.query !== "function") throw new Error("BTP_EXECUTOR_TRANSACTION_REQUIRED");
    if (plan.tenantId !== principal.tenantId || plan.organizationId !== principal.organizationId) {
      throw new Error("BTP_EXECUTOR_SCOPE_MISMATCH");
    }
    const payload = record(plan.payload);

    switch (plan.kind) {
      case "project.create": {
        const id = randomUUID();
        const code = requiredString(payload, "code", 64);
        const name = requiredString(payload, "name");
        const currency = (optionalString(payload, "currency", 3) ?? "XOF").toUpperCase();
        if (!/^[A-Z]{3}$/.test(currency)) throw new Error("BTP_EXECUTOR_CURRENCY_INVALID");
        const result = await client.query(
          "INSERT INTO construction_projects (id,tenant_id,organization_id,code,name,description,client_id,currency,planned_start_date,planned_end_date,site_address,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::date,$10::date,$11,$12) RETURNING id,code,name,status,currency,version,created_at",
          [
            id, plan.tenantId, plan.organizationId, code, name,
            optionalString(payload, "description"), optionalUuid(payload, "clientId"),
            currency,
            optionalDate(payload, "plannedStartDate"), optionalDate(payload, "plannedEndDate"),
            optionalString(payload, "siteAddress"), principal.actorId
          ]
        );
        return { entity: "project", ...result.rows[0] };
      }
      case "project.update": {
        if (!plan.targetId) throw new Error("BTP_EXECUTOR_TARGET_REQUIRED");
        assertUuid(plan.targetId, "targetId");
        const version = expectedVersion(payload);
        const columns: Readonly<Record<string, string>> = {
          name: "name", description: "description", plannedStartDate: "planned_start_date",
          plannedEndDate: "planned_end_date", siteAddress: "site_address"
        };
        const values: unknown[] = [plan.tenantId, plan.organizationId, plan.targetId, version];
        const sets: string[] = [];
        for (const [field, column] of Object.entries(columns)) {
          if (payload[field] === undefined) continue;
          let value: unknown = payload[field];
          if (field === "name") value = requiredString(payload, field);
          else if (field === "description" || field === "siteAddress") value = optionalString(payload, field);
          else if (field === "plannedStartDate" || field === "plannedEndDate") value = optionalDate(payload, field);
          values.push(value);
          sets.push(column + "=$" + values.length + (field === "plannedStartDate" || field === "plannedEndDate" ? "::date" : ""));
        }
        if (!sets.length) throw new Error("BTP_EXECUTOR_NO_MUTABLE_FIELDS");
        const result = await client.query(
          "UPDATE construction_projects SET " + sets.join(",") + ",version=version+1,updated_at=now() WHERE tenant_id=$1 AND organization_id=$2 AND id=$3 AND version=$4 RETURNING id,code,name,status,version,updated_at",
          values
        );
        if (!result.rows[0]) throw new Error("BTP_PROJECT_NOT_FOUND_OR_VERSION_CONFLICT");
        return { entity: "project", ...result.rows[0] };
      }
      case "task.create": {
        const id = randomUUID();
        const projectId = requiredUuid(payload, "projectId");
        const siteId = optionalUuid(payload, "siteId");
        const title = requiredString(payload, "title");
        const priority = optionalString(payload, "priority", 16) ?? "normal";
        if (!["low", "normal", "high", "urgent"].includes(priority)) throw new Error("BTP_EXECUTOR_PRIORITY_INVALID");
        const result = await client.query(
          "INSERT INTO construction_tasks (id,tenant_id,organization_id,project_id,site_id,title,description,assigned_to,due_date,priority,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::date,$10,$11) RETURNING id,project_id,site_id,title,status,priority,version,created_at",
          [
            id, plan.tenantId, plan.organizationId, projectId, siteId, title,
            optionalString(payload, "description"), optionalUuid(payload, "assigneeId"),
            optionalDate(payload, "dueDate"), priority, principal.actorId
          ]
        );
        return { entity: "task", ...result.rows[0] };
      }
      case "task.update": {
        if (!plan.targetId) throw new Error("BTP_EXECUTOR_TARGET_REQUIRED");
        assertUuid(plan.targetId, "targetId");
        const version = expectedVersion(payload);
        const columns: Readonly<Record<string, string>> = {
          title: "title", description: "description", assigneeId: "assigned_to",
          dueDate: "due_date", priority: "priority"
        };
        const values: unknown[] = [plan.tenantId, plan.organizationId, plan.targetId, version];
        const sets: string[] = [];
        for (const [field, column] of Object.entries(columns)) {
          if (payload[field] === undefined) continue;
          let value: unknown = payload[field];
          if (field === "title") value = requiredString(payload, field);
          else if (field === "description") value = optionalString(payload, field);
          else if (field === "assigneeId") value = optionalUuid(payload, field);
          else if (field === "dueDate") value = optionalDate(payload, field);
          else if (field === "priority") {
            value = requiredString(payload, field, 16);
            if (!["low", "normal", "high", "urgent"].includes(String(value))) throw new Error("BTP_EXECUTOR_PRIORITY_INVALID");
          }
          values.push(value);
          sets.push(column + "=$" + values.length + (field === "dueDate" ? "::date" : ""));
        }
        if (!sets.length) throw new Error("BTP_EXECUTOR_NO_MUTABLE_FIELDS");
        const result = await client.query(
          "UPDATE construction_tasks SET " + sets.join(",") + ",version=version+1,updated_at=now() WHERE tenant_id=$1 AND organization_id=$2 AND id=$3 AND version=$4 RETURNING id,project_id,site_id,title,status,priority,version,updated_at",
          values
        );
        if (!result.rows[0]) throw new Error("BTP_TASK_NOT_FOUND_OR_VERSION_CONFLICT");
        return { entity: "task", ...result.rows[0] };
      }
      case "site_diary.create": {
        const id = randomUUID();
        const projectId = requiredUuid(payload, "projectId");
        const siteId = requiredUuid(payload, "siteId");
        const entryDate = requiredDate(payload, "entryDate");
        const workSummary = requiredString(payload, "workSummary", 8000);
        const weatherSummary = optionalString(payload, "weatherSummary", 1000);
        const blockers = payload.blockers ?? [];
        if (!Array.isArray(blockers) || blockers.length > 30 || blockers.some(value => typeof value !== "string" || value.length > 1000)) {
          throw new Error("BTP_EXECUTOR_BLOCKERS_INVALID");
        }
        const crewCount = payload.crewCount;
        if (crewCount !== undefined && (!Number.isSafeInteger(crewCount) || Number(crewCount) < 0 || Number(crewCount) > 10000)) {
          throw new Error("BTP_EXECUTOR_CREW_COUNT_INVALID");
        }
        const result = await client.query(
          "INSERT INTO construction_site_diary_entries (id,tenant_id,organization_id,project_id,site_id,entry_date,weather_summary,work_summary,blockers,crew_count,created_by) VALUES ($1,$2,$3,$4,$5,$6::date,$7,$8,$9::jsonb,$10,$11) RETURNING id,project_id,site_id,entry_date,status,version,created_at",
          [id, plan.tenantId, plan.organizationId, projectId, siteId, entryDate, weatherSummary, workSummary, JSON.stringify(blockers), crewCount ?? null, principal.actorId]
        );
        return { entity: "site_diary", ...result.rows[0] };
      }
      default:
        throw new Error("BTP_COMMAND_EXECUTOR_NOT_IMPLEMENTED:" + plan.kind);
    }
  }
}
