import test from "node:test";
import assert from "node:assert/strict";
import { createS3CompatiblePresigner } from "../packages/storage/src/s3-compatible-presigner.js";

const config = {
  endpoint: "https://account-id.r2.cloudflarestorage.com",
  bucket: "tpay-private-media",
  region: "auto",
  accessKeyId: "test-access-key",
  secretAccessKey: "test-secret-key"
};
const fixedNow = () => new Date("2026-12-05T12:00:00.000Z");

test("presigns a private upload with a short expiry and an exact content-type header", () => {
  const result = createS3CompatiblePresigner(config, fixedNow).presignUpload({
    objectKey: "construction/tenant-a/org-a/project-a/asset-001.jpg",
    contentType: "image/jpeg",
    expiresInSeconds: 120
  });
  const url = new URL(result.url);
  assert.equal(result.method, "PUT");
  assert.equal(result.expiresAt, "2026-12-05T12:02:00.000Z");
  assert.equal(result.requiredHeaders["content-type"], "image/jpeg");
  assert.equal(url.protocol, "https:");
  assert.equal(url.searchParams.get("X-Amz-Expires"), "120");
  assert.equal(url.searchParams.get("X-Amz-SignedHeaders"), "content-type;host");
  assert.match(url.searchParams.get("X-Amz-Signature") ?? "", /^[a-f0-9]{64}$/);
  assert.ok(!result.url.includes(config.secretAccessKey));
});

test("presigns a read-only download with a shorter default expiry", () => {
  const result = createS3CompatiblePresigner(config, fixedNow).presignDownload({
    objectKey: "construction/tenant-a/org-a/project-a/asset-001.jpg"
  });
  const url = new URL(result.url);
  assert.equal(result.method, "GET");
  assert.deepEqual(result.requiredHeaders, {});
  assert.equal(url.searchParams.get("X-Amz-Expires"), "60");
  assert.equal(url.searchParams.get("X-Amz-SignedHeaders"), "host");
});

test("rejects insecure endpoints and incomplete credentials", () => {
  assert.throws(() => createS3CompatiblePresigner({ ...config, endpoint: "http://localhost:9000" }), /HTTPS/);
  assert.throws(() => createS3CompatiblePresigner({ ...config, secretAccessKey: "" }), /INCOMPLETE/);
});

test("rejects traversal keys, malformed content types and excessive TTL", () => {
  const signer = createS3CompatiblePresigner(config, fixedNow);
  assert.throws(() => signer.presignUpload({ objectKey: "../private/file.jpg", contentType: "image/jpeg" }), /KEY_INVALID/);
  assert.throws(() => signer.presignDownload({ objectKey: "a//b.jpg" }), /KEY_INVALID/);
  assert.throws(() => signer.presignUpload({ objectKey: "a/b.jpg", contentType: "image/jpeg\r\nX-Evil: yes" }), /CONTENT_TYPE_INVALID/);
  assert.throws(() => signer.presignDownload({ objectKey: "a/b.jpg", expiresInSeconds: 301 }), /TTL_INVALID/);
});
