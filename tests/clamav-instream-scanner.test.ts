import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:net";
import { once } from "node:events";
import { createClamAvInstreamScanner } from "../packages/storage/src/clamav-instream-scanner.js";

async function startFakeClamd(verdict: string, terminator: Buffer = Buffer.from([0]), suffix = Buffer.alloc(0)): Promise<{server:Server;port:number}> {
  const server=createServer(socket=>{
    let buffer=Buffer.alloc(0);
    socket.on("data",chunk=>{
      buffer=Buffer.concat([buffer,chunk]);
      const commandEnd=buffer.indexOf(0);
      if(commandEnd<0)return;
      let offset=commandEnd+1;
      while(buffer.length>=offset+4){
        const length=buffer.readUInt32BE(offset);
        offset+=4;
        if(length===0){socket.end(Buffer.concat([Buffer.from("stream: "+verdict),terminator,suffix]));return;}
        if(buffer.length<offset+length)return;
        offset+=length;
      }
    });
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const address=server.address();
  if(!address||typeof address==="string")throw new Error("TEST_CLAMD_ADDRESS_INVALID");
  return {server,port:address.port};
}

async function* chunks(bytes:Buffer):AsyncGenerator<Uint8Array>{
  yield bytes.subarray(0,3);
  yield bytes.subarray(3);
}

test("ClamAV INSTREAM accepts only a complete clean scan",async()=>{
  const fake=await startFakeClamd("OK");
  try{
    const scanner=createClamAvInstreamScanner({host:"127.0.0.1",port:fake.port});
    const result=await scanner.scan({objectKey:"private/a",chunks:chunks(Buffer.from("construction-media")),declaredMimeType:"image/jpeg",declaredByteSize:18});
    assert.deepEqual(result,{verdict:"clean",engine:"clamav-clamd-instream"});
  }finally{fake.server.close();}
});

test("ClamAV INSTREAM returns infected verdicts without treating them as clean",async()=>{
  const fake=await startFakeClamd("Eicar-Test-Signature FOUND");
  try{
    const scanner=createClamAvInstreamScanner({host:"127.0.0.1",port:fake.port});
    const result=await scanner.scan({objectKey:"private/a",chunks:chunks(Buffer.from("construction-media")),declaredMimeType:"image/jpeg",declaredByteSize:18});
    assert.equal(result.verdict,"infected");
    assert.equal(result.signature,"Eicar-Test-Signature");
  }finally{fake.server.close();}
});

test("ClamAV INSTREAM rejects incomplete byte streams",async()=>{
  const fake=await startFakeClamd("OK");
  try{
    const scanner=createClamAvInstreamScanner({host:"127.0.0.1",port:fake.port});
    await assert.rejects(scanner.scan({objectKey:"private/a",chunks:chunks(Buffer.from("short")),declaredMimeType:"image/jpeg",declaredByteSize:18}),/STREAM_SIZE_MISMATCH/);
  }finally{fake.server.close();}
});

test("ClamAV INSTREAM validates its runtime configuration",()=>{
  assert.throws(()=>createClamAvInstreamScanner({host:"",port:3310}),/CONFIGURATION_INVALID/);
  assert.throws(()=>createClamAvInstreamScanner({host:"127.0.0.1",port:70000}),/CONFIGURATION_INVALID/);
});


test("ClamAV INSTREAM accepts a single CRLF-terminated compatible response",async()=>{
  const fake=await startFakeClamd("OK",Buffer.from("\\r\\n"));
  try{
    const scanner=createClamAvInstreamScanner({host:"127.0.0.1",port:fake.port});
    const result=await scanner.scan({objectKey:"private/a",chunks:chunks(Buffer.from("construction-media")),declaredMimeType:"image/jpeg",declaredByteSize:18});
    assert.equal(result.verdict,"clean");
  }finally{fake.server.close();}
});

test("ClamAV INSTREAM rejects response bytes after its terminator",async()=>{
  const fake=await startFakeClamd("OK",Buffer.from([0]),Buffer.from(" FOUND"));
  try{
    const scanner=createClamAvInstreamScanner({host:"127.0.0.1",port:fake.port});
    await assert.rejects(scanner.scan({objectKey:"private/a",chunks:chunks(Buffer.from("construction-media")),declaredMimeType:"image/jpeg",declaredByteSize:18}),/INVALID_VERDICT/);
  }finally{fake.server.close();}
});
