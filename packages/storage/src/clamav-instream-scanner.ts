import { createConnection, type Socket } from "node:net";
import { once } from "node:events";

export interface ClamAvInstreamConfig {
  host: string;
  port: number;
  timeoutMs?: number;
  maxResponseBytes?: number;
}

export interface MalwareScanInput {
  objectKey: string;
  chunks: AsyncIterable<Uint8Array>;
  declaredMimeType: string;
  declaredByteSize: number;
}

export interface MalwareScanResult {
  verdict: "clean" | "infected";
  engine: string;
  signature?: string;
}

function writeSocket(socket: Socket, bytes: Uint8Array): Promise<void> {
  if (socket.destroyed) return Promise.reject(new Error("BTP_CLAMAV_CONNECTION_CLOSED"));
  if (socket.write(bytes)) return Promise.resolve();
  return once(socket, "drain").then(() => undefined);
}

export function createClamAvInstreamScanner(config: ClamAvInstreamConfig) {
  const host = config.host.trim();
  const port = config.port;
  const timeoutMs = config.timeoutMs ?? 30_000;
  const maxResponseBytes = config.maxResponseBytes ?? 4096;
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535 ||
      !Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 120_000 ||
      !Number.isInteger(maxResponseBytes) || maxResponseBytes < 64 || maxResponseBytes > 16_384) {
    throw new Error("BTP_CLAMAV_CONFIGURATION_INVALID");
  }

  return {
    async scan(input: MalwareScanInput): Promise<MalwareScanResult> {
      if (!Number.isSafeInteger(input.declaredByteSize) || input.declaredByteSize < 1) {
        throw new Error("BTP_CLAMAV_DECLARED_SIZE_INVALID");
      }
      const socket = createConnection({ host, port });
      socket.setTimeout(timeoutMs);
      let response = Buffer.alloc(0);
      let responseSettled = false;
      let resolveResponse!: (value: Buffer) => void;
      let rejectResponse!: (error: Error) => void;
      const responsePromise = new Promise<Buffer>((resolve, reject) => {
        resolveResponse = resolve;
        rejectResponse = reject;
      });
      // A byte-stream validation error can occur before the verdict is awaited.
      // Attach a rejection observer immediately; awaiting the original promise
      // later still propagates the same error on the normal response path.
      void responsePromise.catch(() => undefined);
      const finish = (error?: Error) => {
        if (responseSettled) return;
        responseSettled = true;
        if (error) rejectResponse(error);
        else resolveResponse(response);
      };
      socket.on("data", (chunk: Buffer) => {
        if (responseSettled) {
          socket.destroy();
          return;
        }
        response = Buffer.concat([response, chunk]);
        if (response.length > maxResponseBytes) {
          finish(new Error("BTP_CLAMAV_RESPONSE_TOO_LARGE"));
          socket.destroy();
          return;
        }
        // One connection carries one INSTREAM command. Stop reading as soon
        // as its first protocol delimiter arrives; same-packet suffix bytes
        // remain in the captured buffer and are rejected by the strict parser.
        if (response.includes(0x00) || response.includes(0x0a)) {
          finish();
          socket.destroy();
        }
      });
      socket.once("error", () => finish(new Error("BTP_CLAMAV_UNAVAILABLE")));
      socket.once("timeout", () => {
        finish(new Error("BTP_CLAMAV_TIMEOUT"));
        socket.destroy();
      });
      socket.once("close", () => {
        if (!responseSettled) finish(new Error("BTP_CLAMAV_CONNECTION_CLOSED"));
      });

      try {
        await once(socket, "connect");
        await writeSocket(socket, Buffer.from("zINSTREAM\0", "ascii"));
        let total = 0;
        for await (const chunk of input.chunks) {
          if (!(chunk instanceof Uint8Array) || chunk.byteLength === 0) continue;
          total += chunk.byteLength;
          if (total > input.declaredByteSize) throw new Error("BTP_CLAMAV_STREAM_SIZE_EXCEEDED");
          const length = Buffer.allocUnsafe(4);
          length.writeUInt32BE(chunk.byteLength, 0);
          await writeSocket(socket, length);
          await writeSocket(socket, chunk);
        }
        if (total !== input.declaredByteSize) throw new Error("BTP_CLAMAV_STREAM_SIZE_MISMATCH");
        await writeSocket(socket, Buffer.alloc(4));
        const responseBytes = await responsePromise;

        // clamd terminates zINSTREAM responses with NUL. Compatible proxies may
        // use a line ending; accept one final delimiter and reject trailing bytes.
        let verdictBytes = responseBytes;
        const lastByte = verdictBytes[verdictBytes.length - 1];
        if (lastByte === 0x00) {
          verdictBytes = verdictBytes.subarray(0, -1);
        } else if (lastByte === 0x0a) {
          verdictBytes = verdictBytes.subarray(0, -1);
          if (verdictBytes[verdictBytes.length - 1] === 0x0d) {
            verdictBytes = verdictBytes.subarray(0, -1);
          }
        } else {
          throw new Error("BTP_CLAMAV_INVALID_VERDICT");
        }

        if (verdictBytes.length === 0 || verdictBytes.includes(0x00) ||
            verdictBytes.includes(0x0a) || verdictBytes.includes(0x0d)) {
          throw new Error("BTP_CLAMAV_INVALID_VERDICT");
        }
        const raw = verdictBytes.toString("utf8").trim();
        if (raw.endsWith(" OK")) return { verdict: "clean", engine: "clamav-clamd-instream" };
        const found = raw.match(/: (.+) FOUND$/);
        if (found?.[1]) return { verdict: "infected", engine: "clamav-clamd-instream", signature: found[1] };
        throw new Error("BTP_CLAMAV_INVALID_VERDICT");
      } catch (error) {
        socket.destroy();
        if (error instanceof Error && error.message.startsWith("BTP_CLAMAV_")) throw error;
        throw new Error("BTP_CLAMAV_UNAVAILABLE");
      }
    }
  };
}
