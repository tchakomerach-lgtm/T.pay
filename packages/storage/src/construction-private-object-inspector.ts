import {
  inspectConstructionMediaStream,
  type ConstructionMediaInspection,
  type ConstructionMediaMime,
  type ConstructionMediaType
} from "./construction-media-validation.js";
import {
  createS3CompatiblePresigner,
  type S3CompatibleStorageConfig
} from "./s3-compatible-presigner.js";

export interface ConstructionMalwareScanner {
  scan(input: {
    objectKey: string;
    sha256: string;
    byteSize: number;
    detectedMimeType: ConstructionMediaMime;
  }): Promise<{ verdict: "clean" | "infected"; engine: string; signature?: string }>;
}

export interface PrivateConstructionObjectInspection {
  inspection: ConstructionMediaInspection;
  malware: { verdict: "clean"; engine: string };
}

export async function inspectPrivateConstructionObject(input: {
  storage: S3CompatibleStorageConfig;
  objectKey: string;
  mediaType: ConstructionMediaType;
  declaredMimeType: string;
  declaredByteSize: number;
  scanner?: ConstructionMalwareScanner;
  fetcher?: typeof fetch;
}): Promise<PrivateConstructionObjectInspection> {
  if (!input.scanner) throw new Error("BTP_MEDIA_SCANNER_NOT_CONFIGURED");
  const presigner = createS3CompatiblePresigner(input.storage);
  const signed = presigner.presignDownload({ objectKey: input.objectKey, expiresInSeconds: 60 });
  const fetcher = input.fetcher ?? fetch;
  let response: Response;
  try {
    response = await fetcher(signed.url, {
      method: "GET",
      redirect: "error",
      cache: "no-store",
      headers: { "accept-encoding": "identity" }
    });
  } catch {
    throw new Error("BTP_MEDIA_OBJECT_READ_FAILED");
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error("BTP_MEDIA_OBJECT_NOT_READABLE");
  }
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null) {
    if (!/^\d+$/.test(contentLength) || !Number.isSafeInteger(Number(contentLength))) {
      await response.body.cancel().catch(() => undefined);
      throw new Error("BTP_MEDIA_OBJECT_LENGTH_INVALID");
    }
    if (Number(contentLength) !== input.declaredByteSize) {
      await response.body.cancel().catch(() => undefined);
      throw new Error("BTP_MEDIA_SIZE_MISMATCH");
    }
  }
  const body = response.body;
  async function* chunks(): AsyncGenerator<Uint8Array> {
    const reader = body.getReader();
    try {
      while (true) {
        const next = await reader.read();
        if (next.done) return;
        if (next.value) yield next.value;
      }
    } finally {
      reader.releaseLock();
    }
  }
  const inspection = await inspectConstructionMediaStream({
    chunks: chunks(),
    mediaType: input.mediaType,
    declaredMimeType: input.declaredMimeType,
    declaredByteSize: input.declaredByteSize
  });
  let verdict: Awaited<ReturnType<ConstructionMalwareScanner["scan"]>>;
  try {
    verdict = await input.scanner.scan({
      objectKey: input.objectKey,
      sha256: inspection.sha256,
      byteSize: inspection.byteSize,
      detectedMimeType: inspection.detectedMimeType
    });
  } catch {
    throw new Error("BTP_MEDIA_SCANNER_UNAVAILABLE");
  }
  if (verdict.verdict !== "clean" || !verdict.engine.trim()) {
    throw new Error("BTP_MEDIA_MALWARE_REJECTED");
  }
  return { inspection, malware: { verdict: "clean", engine: verdict.engine } };
}
