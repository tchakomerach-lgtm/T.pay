import { createHash } from "node:crypto";

export type ConstructionMediaType = "photo" | "video" | "model_3d" | "plan";
export type ConstructionMediaMime =
  | "image/jpeg" | "image/png" | "image/webp"
  | "video/mp4" | "video/webm"
  | "model/gltf-binary" | "model/gltf+json"
  | "application/pdf";

export interface ConstructionMediaInspection {
  mediaType: ConstructionMediaType;
  detectedMimeType: ConstructionMediaMime;
  byteSize: number;
  sha256: string;
}

const MAX_BYTES: Record<ConstructionMediaMime, number> = {
  "image/jpeg": 20 * 1024 * 1024,
  "image/png": 20 * 1024 * 1024,
  "image/webp": 20 * 1024 * 1024,
  "video/mp4": 512 * 1024 * 1024,
  "video/webm": 512 * 1024 * 1024,
  "model/gltf-binary": 100 * 1024 * 1024,
  "model/gltf+json": 20 * 1024 * 1024,
  "application/pdf": 100 * 1024 * 1024
};

const ALLOWED: Record<ConstructionMediaType, readonly ConstructionMediaMime[]> = {
  photo: ["image/jpeg", "image/png", "image/webp"],
  video: ["video/mp4", "video/webm"],
  model_3d: ["model/gltf-binary", "model/gltf+json"],
  plan: ["application/pdf"]
};

function detectedMime(bytes: Buffer): ConstructionMediaMime | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]))) return "image/png";
  if (bytes.length >= 12 && bytes.toString("ascii",0,4)==="RIFF" && bytes.toString("ascii",8,12)==="WEBP") return "image/webp";
  if (bytes.length >= 12 && bytes.toString("ascii",4,8)==="ftyp") return "video/mp4";
  if (bytes.length >= 4 && bytes.readUInt32BE(0)===0x1a45dfa3) return "video/webm";
  if (bytes.length >= 12 && bytes.toString("ascii",0,4)==="glTF") return "model/gltf-binary";
  if (bytes.length >= 5 && bytes.subarray(0,5).toString("ascii")==="%PDF-") return "application/pdf";
  if (bytes.length >= 2 && bytes[0]===0x7b) {
    try {
      const parsed=JSON.parse(bytes.toString("utf8")) as {asset?:{version?:string};buffers?:Array<{uri?:string}>;images?:Array<{uri?:string}>};
      if(parsed?.asset?.version==="2.0" &&
        !(parsed.buffers??[]).some(x=>typeof x.uri==="string"&&!x.uri.startsWith("data:")) &&
        !(parsed.images??[]).some(x=>typeof x.uri==="string"&&!x.uri.startsWith("data:"))) return "model/gltf+json";
    } catch { return null; }
  }
  return null;
}

export function inspectConstructionMedia(input: {
  bytes: Uint8Array;
  mediaType: ConstructionMediaType;
  declaredMimeType: string;
}): ConstructionMediaInspection {
  if (!Buffer.isBuffer(input.bytes) && !(input.bytes instanceof Uint8Array)) throw new Error("BTP_MEDIA_BYTES_REQUIRED");
  const bytes=Buffer.from(input.bytes);
  if(bytes.length===0) throw new Error("BTP_MEDIA_EMPTY");
  const detected=detectedMime(bytes);
  if(!detected) throw new Error("BTP_MEDIA_SIGNATURE_UNRECOGNIZED");
  if(!(ALLOWED[input.mediaType]??[]).includes(detected)) throw new Error("BTP_MEDIA_TYPE_MISMATCH");
  if(input.declaredMimeType!==detected) throw new Error("BTP_MEDIA_DECLARED_MIME_MISMATCH");
  if(bytes.length>MAX_BYTES[detected]) throw new Error("BTP_MEDIA_SIZE_LIMIT_EXCEEDED");
  if(detected==="model/gltf-binary"){
    const version=bytes.readUInt32LE(4);
    const declaredLength=bytes.readUInt32LE(8);
    if(version!==2 || declaredLength!==bytes.length) throw new Error("BTP_GLTF_BINARY_HEADER_INVALID");
  }
  return {
    mediaType:input.mediaType,
    detectedMimeType:detected,
    byteSize:bytes.length,
    sha256:createHash("sha256").update(bytes).digest("hex")
  };
}

export type ConstructionUploadState = "created" | "uploaded" | "verified" | "rejected" | "expired";
const TRANSITIONS: Record<ConstructionUploadState, readonly ConstructionUploadState[]> = {
  created:["uploaded","rejected","expired"],
  uploaded:["verified","rejected","expired"],
  verified:[],
  rejected:[],
  expired:[]
};

export function assertConstructionUploadTransition(from: ConstructionUploadState, to: ConstructionUploadState): void {
  if(!TRANSITIONS[from].includes(to)) throw new Error("BTP_MEDIA_UPLOAD_TRANSITION_INVALID");
}
