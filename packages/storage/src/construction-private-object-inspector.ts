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

type MediaQueueResult = IteratorResult<Uint8Array>;

class BoundedMediaQueue implements AsyncIterable<Uint8Array> {
  private values: Uint8Array[] = [];
  private readers: Array<(result: MediaQueueResult) => void> = [];
  private spaceWaiters: Array<() => void> = [];
  private ended = false;
  private failure: unknown;
  constructor(private readonly capacity: number, private readonly onCancel: () => void) {}
  async push(value: Uint8Array): Promise<void> {
    while (!this.ended && this.values.length >= this.capacity) {
      await new Promise<void>(resolve => this.spaceWaiters.push(resolve));
    }
    if (this.ended) return;
    const reader = this.readers.shift();
    if (reader) reader({ done: false, value });
    else this.values.push(value);
  }
  close(error?: unknown): void {
    if (this.ended) return;
    this.ended = true;
    this.failure = error;
    for (const wake of this.spaceWaiters.splice(0)) wake();
    for (const reader of this.readers.splice(0)) {
      if (error !== undefined) {
        // Promise callbacks cannot reject directly; the iterator checks the stored error.
        reader({ done: true, value: undefined });
      } else reader({ done: true, value: undefined });
    }
  }
  [Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
    return {
      next: async () => {
        if (this.values.length) {
          const value = this.values.shift()!;
          this.spaceWaiters.shift()?.();
          return { done: false, value };
        }
        if (this.ended) {
          if (this.failure !== undefined) throw this.failure;
          return { done: true, value: undefined };
        }
        return new Promise<MediaQueueResult>((resolve, reject) => {
          this.readers.push(result => {
            if (this.failure !== undefined) reject(this.failure);
            else resolve(result);
          });
        });
      },
      return: async () => {
        this.cancel();
        return { done: true, value: undefined };
      }
    };
  }
  cancel(): void {
    if (this.ended) return;
    this.close();
    this.values = [];
    this.onCancel();
  }
}

function createBoundedMediaFanout(source: ReadableStream<Uint8Array>, capacity: number): {
  inspection: AsyncIterable<Uint8Array>;
  scanner: AsyncIterable<Uint8Array>;
  done: Promise<void>;
  cancel: () => Promise<void>;
} {
  const reader = source.getReader();
  let cancelled = false;
  let activeBranches = 2;
  const onCancel = () => {
    activeBranches -= 1;
    if (activeBranches === 0) {
      cancelled = true;
      void reader.cancel().catch(() => undefined);
    }
  };
  const inspection = new BoundedMediaQueue(capacity, onCancel);
  const scanner = new BoundedMediaQueue(capacity, onCancel);
  const done = (async () => {
    try {
      while (!cancelled) {
        const next = await reader.read();
        if (next.done) break;
        if (next.value) await Promise.all([inspection.push(next.value), scanner.push(next.value)]);
      }
      inspection.close();
      scanner.close();
    } catch (error) {
      inspection.close(error);
      scanner.close(error);
      throw error;
    } finally {
      reader.releaseLock();
    }
  })();
  return {
    inspection,
    scanner,
    done,
    async cancel() {
      cancelled = true;
      inspection.cancel();
      scanner.cancel();
      await reader.cancel().catch(() => undefined);
    }
  };
}

async function* countChunks(
  chunks: AsyncIterable<Uint8Array>,
  onChunk: (chunk: Uint8Array) => void
): AsyncGenerator<Uint8Array> {
  for await (const chunk of chunks) {
    onChunk(chunk);
    yield chunk;
  }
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

  // A native ReadableStream.tee() may buffer without bound when one consumer
  // is slower. This fan-out applies backpressure to the source whenever either
  // consumer reaches its four-chunk queue limit.
  const fanout = createBoundedMediaFanout(response.body, 4);
  let scannerByteCount = 0;
  const scannerChunks = countChunks(fanout.scanner, chunk => { scannerByteCount += chunk.byteLength; });
  const inspectionPromise = inspectConstructionMediaStream({
    chunks: fanout.inspection,
    mediaType: input.mediaType,
    declaredMimeType: input.declaredMimeType,
    declaredByteSize: input.declaredByteSize
  });
  const scannerPromise = (async () => {
    try {
      const verdict = await input.scanner!.scan({
        objectKey: input.objectKey,
        chunks: scannerChunks,
        declaredMimeType: input.declaredMimeType,
        declaredByteSize: input.declaredByteSize
      });
      // A scanner that returns before consuming EOF cannot provide a clean verdict.
      await scannerChunks.return(undefined);
      return verdict;
    } catch {
      await scannerChunks.return(undefined);
      throw new Error("BTP_MEDIA_SCANNER_UNAVAILABLE");
    }
  })();
  let inspection: ConstructionMediaInspection;
  let malware: { verdict: "clean" | "infected"; engine: string; signature?: string };
  try {
    [inspection, malware] = await Promise.all([inspectionPromise, scannerPromise]);
    await fanout.done;
  } catch (error) {
    await fanout.cancel();
    await fanout.done.catch(() => undefined);
    throw error;
  }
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
