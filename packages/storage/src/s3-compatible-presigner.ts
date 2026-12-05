import { createHash, createHmac } from "node:crypto";

export interface S3CompatibleStorageConfig {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}

export interface PresignedObjectUrl {
  url: string;
  method: "GET" | "PUT";
  expiresAt: string;
  requiredHeaders: Record<string, string>;
}

const MAX_PRESIGN_SECONDS = 300;
const encode = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const hmac = (key: Buffer | string, value: string) => createHmac("sha256", key).update(value).digest();
const amzDate = (date: Date) => date.toISOString().replace(/[:-]|\.\d{3}/g, "");
const shortDate = (date: Date) => amzDate(date).slice(0, 8);

function assertConfig(config: S3CompatibleStorageConfig): URL {
  let endpoint: URL;
  try { endpoint = new URL(config.endpoint); } catch { throw new Error("OBJECT_STORAGE_ENDPOINT_INVALID"); }
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new Error("OBJECT_STORAGE_ENDPOINT_MUST_BE_HTTPS_ORIGIN");
  }
  if (!config.bucket.trim() || !config.region.trim() || !config.accessKeyId.trim() || !config.secretAccessKey) {
    throw new Error("OBJECT_STORAGE_CONFIGURATION_INCOMPLETE");
  }
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(config.bucket)) throw new Error("OBJECT_STORAGE_BUCKET_INVALID");
  if (!/^[a-z0-9-]{1,64}$/.test(config.region)) throw new Error("OBJECT_STORAGE_REGION_INVALID");
  return endpoint;
}

function assertObjectKey(key: string): void {
  if (!key || key.length > 1024 || key.startsWith("/") || key.includes("\\") || /[\u0000-\u001f\u007f]/.test(key)) {
    throw new Error("OBJECT_STORAGE_KEY_INVALID");
  }
  const segments = key.split("/");
  if (segments.some(segment => !segment || segment === "." || segment === "..")) throw new Error("OBJECT_STORAGE_KEY_INVALID");
}

function signingKey(secret: string, date: string, region: string): Buffer {
  const dateKey = hmac("AWS4" + secret, date);
  const regionKey = hmac(dateKey, region);
  const serviceKey = hmac(regionKey, "s3");
  return hmac(serviceKey, "aws4_request");
}

function canonicalQuery(entries: Array<[string, string]>): string {
  return entries.map(([key, value]) => [encode(key), encode(value)] as const)
    .sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]))
    .map(([key, value]) => key + "=" + value).join("&");
}

export function createS3CompatiblePresigner(config: S3CompatibleStorageConfig, now: () => Date = () => new Date()) {
  const endpoint = assertConfig(config);
  const host = endpoint.host;
  const basePath = endpoint.pathname.replace(/\/$/, "");

  function presign(method: "GET" | "PUT", objectKey: string, expiresInSeconds: number, contentType?: string): PresignedObjectUrl {
    assertObjectKey(objectKey);
    if (!Number.isInteger(expiresInSeconds) || expiresInSeconds < 1 || expiresInSeconds > MAX_PRESIGN_SECONDS) {
      throw new Error("OBJECT_STORAGE_PRESIGN_TTL_INVALID");
    }
    if (method === "PUT" && (!contentType || contentType.length > 128 || /[\r\n]/.test(contentType))) {
      throw new Error("OBJECT_STORAGE_CONTENT_TYPE_INVALID");
    }
    const instant = now();
    if (!Number.isFinite(instant.getTime())) throw new Error("OBJECT_STORAGE_CLOCK_INVALID");
    const date = amzDate(instant);
    const day = shortDate(instant);
    const scope = day + "/" + config.region + "/s3/aws4_request";
    const canonicalUri = (basePath + "/" + encode(config.bucket) + "/" + objectKey.split("/").map(encode).join("/")) || "/";
    const signedHeaders = method === "PUT" ? "content-type;host" : "host";
    const headers = method === "PUT" ? "content-type:" + contentType!.trim() + "\nhost:" + host + "\n" : "host:" + host + "\n";
    const entries: Array<[string, string]> = [
      ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
      ["X-Amz-Credential", config.accessKeyId + "/" + scope],
      ["X-Amz-Date", date],
      ["X-Amz-Expires", String(expiresInSeconds)],
      ["X-Amz-SignedHeaders", signedHeaders]
    ];
    if (config.sessionToken) entries.push(["X-Amz-Security-Token", config.sessionToken]);
    const query = canonicalQuery(entries);
    const canonicalRequest = method + "\n" + canonicalUri + "\n" + query + "\n" + headers + signedHeaders + "\nUNSIGNED-PAYLOAD";
    const stringToSign = ["AWS4-HMAC-SHA256", date, scope, sha256(canonicalRequest)].join("\n");
    const signature = createHmac("sha256", signingKey(config.secretAccessKey, day, config.region)).update(stringToSign).digest("hex");
    const url = endpoint.origin + canonicalUri + "?" + query + "&X-Amz-Signature=" + signature;
    return {
      url,
      method,
      expiresAt: new Date(instant.getTime() + expiresInSeconds * 1000).toISOString(),
      requiredHeaders: method === "PUT" ? { "content-type": contentType!.trim() } : {}
    };
  }

  return Object.freeze({
    presignUpload(input: { objectKey: string; contentType: string; expiresInSeconds?: number }): PresignedObjectUrl {
      return presign("PUT", input.objectKey, input.expiresInSeconds ?? 120, input.contentType);
    },
    presignDownload(input: { objectKey: string; expiresInSeconds?: number }): PresignedObjectUrl {
      return presign("GET", input.objectKey, input.expiresInSeconds ?? 60);
    }
  });
}
