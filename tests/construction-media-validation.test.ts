import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { inspectConstructionMedia, assertConstructionUploadTransition } from "../packages/storage/src/construction-media-validation.js";

const jpeg=Buffer.from([0xff,0xd8,0xff,0xe0,0x00,0x10,0x4a,0x46,0x49,0x46,0x00]);
const png=Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0x00]);
const pdf=Buffer.from("%PDF-1.7\\n");
const glb=()=>{const b=Buffer.alloc(12);b.write("glTF",0);b.writeUInt32LE(2,4);b.writeUInt32LE(12,8);return b;};

test("inspects JPEG bytes and computes a server-side SHA-256",()=>{
 const result=inspectConstructionMedia({bytes:jpeg,mediaType:"photo",declaredMimeType:"image/jpeg"});
 assert.equal(result.detectedMimeType,"image/jpeg");
 assert.equal(result.byteSize,jpeg.length);
 assert.equal(result.sha256,createHash("sha256").update(jpeg).digest("hex"));
});
test("accepts supported PNG, PDF and GLB signatures with correct media categories",()=>{
 assert.equal(inspectConstructionMedia({bytes:png,mediaType:"photo",declaredMimeType:"image/png"}).detectedMimeType,"image/png");
 assert.equal(inspectConstructionMedia({bytes:pdf,mediaType:"plan",declaredMimeType:"application/pdf"}).detectedMimeType,"application/pdf");
 assert.equal(inspectConstructionMedia({bytes:glb(),mediaType:"model_3d",declaredMimeType:"model/gltf-binary"}).detectedMimeType,"model/gltf-binary");
});
test("rejects empty, unknown, mismatched and mislabeled payloads",()=>{
 assert.throws(()=>inspectConstructionMedia({bytes:Buffer.alloc(0),mediaType:"photo",declaredMimeType:"image/jpeg"}),/EMPTY/);
 assert.throws(()=>inspectConstructionMedia({bytes:Buffer.from("not an image"),mediaType:"photo",declaredMimeType:"image/jpeg"}),/SIGNATURE/);
 assert.throws(()=>inspectConstructionMedia({bytes:jpeg,mediaType:"plan",declaredMimeType:"image/jpeg"}),/TYPE_MISMATCH/);
 assert.throws(()=>inspectConstructionMedia({bytes:jpeg,mediaType:"photo",declaredMimeType:"image/png"}),/MIME_MISMATCH/);
});
test("rejects malformed GLB header and GLTF external resource references",()=>{
 const invalid=Buffer.from(glb());invalid.writeUInt32LE(1,4);
 assert.throws(()=>inspectConstructionMedia({bytes:invalid,mediaType:"model_3d",declaredMimeType:"model/gltf-binary"}),/GLTF_BINARY_HEADER/);
 const external=Buffer.from(JSON.stringify({asset:{version:"2.0"},buffers:[{uri:"https://example.invalid/model.bin"}]}));
 assert.throws(()=>inspectConstructionMedia({bytes:external,mediaType:"model_3d",declaredMimeType:"model/gltf+json"}),/SIGNATURE/);
});
test("enforces the upload lifecycle and terminal states",()=>{
 assert.doesNotThrow(()=>assertConstructionUploadTransition("created","uploaded"));
 assert.doesNotThrow(()=>assertConstructionUploadTransition("uploaded","verified"));
 assert.doesNotThrow(()=>assertConstructionUploadTransition("created","expired"));
 assert.throws(()=>assertConstructionUploadTransition("created","verified"),/TRANSITION_INVALID/);
 assert.throws(()=>assertConstructionUploadTransition("verified","uploaded"),/TRANSITION_INVALID/);
});
