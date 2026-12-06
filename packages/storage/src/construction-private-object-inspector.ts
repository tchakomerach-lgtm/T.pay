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
    chunks: AsyncIterable<Uint8Array>;
    declaredMimeType: string;
    declaredByteSize: number;
  }): Promise<{ verdict: "clean" | "infected"; engine: string; signature?: string }>;
}

export interface PrivateConstructionObjectInspection {
  inspection: ConstructionMediaInspection;
  malware: { verdict: "clean" | "infected"; engine: string; signature?: string };
}

async function* streamChunks(stream: ReadableStream<Uint8Array>, onChunk?: (chunk: Uint8Array) => void): AsyncGenerator<Uint8Array> {
  const reader = stream.getReader();
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) return;
      if (next.value) { onChunk?.(next.value); yield next.value; }
    }
  } finally {
    reader.releaseLock();
  }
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
  if (response.status !== 200 || !response.body || response.headers.has("content-range")) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error("BTP_MEDIA_OBJECT_NOT_READABLE");
  }
  const contentEncoding=response.headers.get("content-encoding");
  if(contentEncoding && contentEncoding.toLowerCase()!=="identity"){
    await response.body.cancel().catch(()=>undefined);
    throw new Error("BTP_MEDIA_OBJECT_ENCODING_UNSUPPORTED");
  }
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null) {
    if(!/^[0-9]+$/.test(contentLength)||!Number.isSafeInteger(Number(contentLength))){
      await response.body.cancel().catch(() => undefined);
      throw new Error("BTP_MEDIA_OBJECT_LENGTH_INVALID");
    }
    if (Number(contentLength) !== input.declaredByteSize) {
      await response.body.cancel().catch(() => undefined);
      throw new Error("BTP_MEDIA_SIZE_MISMATCH");
    }
  }

  // tee() streams the same bytes to the bounded inspector and scanner; neither
  // branch needs to buffer a complete video in application memory.
  const [inspectionStream, scannerStream] = response.body.tee();
  let scannerByteCount = 0;
  const scannerChunks = streamChunks(scannerStream, chunk => { scannerByteCount += chunk.byteLength; });
  const inspectionPromise = inspectConstructionMediaStream({
    chunks: streamChunks(inspectionStream),
    mediaType: input.mediaType,
    declaredMimeType: input.declaredMimeType,
    declaredByteSize: input.declaredByteSize
  });
  const scannerPromise = (async () => {
    try {
      return await input.scanner!.scan({
        objectKey: input.objectKey,
        chunks: scannerChunks,
        declaredMimeType: input.declaredMimeType,
        declaredByteSize: input.declaredByteSize
      });
    } catch {
      throw new Error("BTP_MEDIA_SCANNER_UNAVAILABLE");
    } finally {
      await scannerChunks.return(undefined);
      if (scannerByteCount !== input.declaredByteSize) await scannerStream.cancel().catch(() => undefined);
    }
  })();
  const [inspection, malware] = await Promise.all([inspectionPromise, scannerPromise]);
  if (scannerByteCount !== input.declaredByteSize) throw new Error("BTP_MEDIA_SCANNER_INCOMPLETE");
  if ((malware.verdict !== "clean" && malware.verdict !== "infected") || !malware.engine.trim()) {
    throw new Error("BTP_MEDIA_SCANNER_VERDICT_INVALID");
  }
  return {
    inspection,
    malware: {
      verdict: malware.verdict,
      engine: malware.engine,
      ...(malware.signature ? { signature: malware.signature } : {})
    }
  };
}

/**
 * Reads the complete private object and validates its real bytes before the
 * upload intent can enter quarantine. This does not run antivirus and can
 * never promote an object to verified.
 */
export async function inspectPrivateConstructionObjectBytes(input: {
  storage: S3CompatibleStorageConfig;
  objectKey: string;
  mediaType: ConstructionMediaType;
  declaredMimeType: string;
  declaredByteSize: number;
  fetcher?: typeof fetch;
}): Promise<ConstructionMediaInspection> {
  const presigner=createS3CompatiblePresigner(input.storage);
  const signed=presigner.presignDownload({objectKey:input.objectKey,expiresInSeconds:60});
  let response:Response;
  try{
    response=await (input.fetcher??fetch)(signed.url,{
      method:"GET",
      redirect:"error",
      cache:"no-store",
      headers:{"accept-encoding":"identity"}
    });
  }catch{
    throw new Error("BTP_MEDIA_OBJECT_READ_FAILED");
  }
  if(response.status!==200||!response.body||response.headers.has("content-range")){
    await response.body?.cancel().catch(()=>undefined);
    throw new Error("BTP_MEDIA_OBJECT_NOT_READABLE");
  }
  const contentEncoding=response.headers.get("content-encoding");
  if(contentEncoding&&contentEncoding.toLowerCase()!=="identity"){
    await response.body.cancel().catch(()=>undefined);
    throw new Error("BTP_MEDIA_OBJECT_ENCODING_UNSUPPORTED");
  }
  const contentLength=response.headers.get("content-length");
  if(contentLength!==null){
    if(!/^[0-9]+$/.test(contentLength)||!Number.isSafeInteger(Number(contentLength))){
      await response.body.cancel().catch(()=>undefined);
      throw new Error("BTP_MEDIA_OBJECT_LENGTH_INVALID");
    }
    if(Number(contentLength)!==input.declaredByteSize){
      await response.body.cancel().catch(()=>undefined);
      throw new Error("BTP_MEDIA_SIZE_MISMATCH");
    }
  }
  try{
    return await inspectConstructionMediaStream({
      chunks:streamChunks(response.body),
      mediaType:input.mediaType,
      declaredMimeType:input.declaredMimeType,
      declaredByteSize:input.declaredByteSize
    });
  }catch(error){
    await response.body.cancel().catch(()=>undefined);
    throw error;
  }
}
