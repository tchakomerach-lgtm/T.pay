export type Runtime={apiBaseUrl:string;accessToken:string;expiresAt:string};declare global{interface Window{__TPAY_RUNTIME__?:Runtime}}
export class TPayApi{private base:URL;private pendingCommands=new Map<string,string>();constructor(private c:Runtime){this.base=new URL(c.apiBaseUrl);if(this.base.protocol!=="https:")throw new Error("TPAY_HTTPS_REQUIRED");if(!c.accessToken||Date.parse(c.expiresAt)<=Date.now())throw new Error("TPAY_SESSION_INVALID")}
async command(path:string,init:RequestInit={}){const method=(init.method??"GET").toUpperCase();if(!["POST","PUT","PATCH","DELETE"].includes(method))return this.request(path,init);const body=typeof init.body==="string"?init.body:"";const fingerprint=method+"\n"+path+"\n"+body;let key=this.pendingCommands.get(fingerprint);if(!key){key=crypto.randomUUID();this.pendingCommands.set(fingerprint,key)}const headers=new Headers(init.headers);headers.set("x-idempotency-key",key);const response=await this.request(path,{...init,method,headers});if(response.ok)this.pendingCommands.delete(fingerprint);return response}
async request(path:string,init:RequestInit={}){const url=new URL(path.replace(/^\//,""),this.base.toString().replace(/\/$/,"")+"/");if(url.protocol!=="https:"||url.origin!==this.base.origin)throw new Error("TPAY_ORIGIN_INVALID");const h=new Headers(init.headers);h.set("authorization",`Bearer ${this.c.accessToken}`);if(!h.has("accept"))h.set("accept","application/json");return fetch(url,{...init,headers:h,redirect:"error",credentials:"omit",referrerPolicy:"no-referrer"})}
async stream(path:string,onMessage:(message:any)=>void,signal:AbortSignal):Promise<void>{
 let lastEventId:string|undefined;
 let retryMs=1000;
 while(!signal.aborted){
  try{
   const headers=new Headers({accept:"text/event-stream"});
   if(lastEventId)headers.set("last-event-id",lastEventId);
   const response=await this.request(path,{headers,signal});
   if(!response.ok||!response.body){
    if(response.status>=400&&response.status<500)throw new Error("TPAY_STREAM_HTTP_"+response.status);
    throw new Error("TPAY_STREAM_TEMPORARY_UNAVAILABLE");
   }
   retryMs=1000;
   onMessage({kind:"connected"});
   const reader=response.body.getReader();
   const decoder=new TextDecoder();
   let buffer="";
   try{
    while(!signal.aborted){
     const chunk=await reader.read();
     if(chunk.done)break;
     buffer+=decoder.decode(chunk.value,{stream:true});
     let boundary=buffer.indexOf("\\n\\n");
     while(boundary>=0){
      const frame=buffer.slice(0,boundary);
      buffer=buffer.slice(boundary+2);
      let frameId="";
      const dataLines:string[]=[];
      for(const line of frame.split(/\\r?\\n/)){
       if(line.startsWith("id:"))frameId=line.slice(3).trim();
       else if(line.startsWith("data:"))dataLines.push(line.slice(5).trimStart());
      }
      if(frameId&&frameId!=="resync")lastEventId=frameId;
      if(dataLines.length){
       const message=JSON.parse(dataLines.join("\\n"));
       if(message?.kind==="resync_required")lastEventId=undefined;
       onMessage(message);
      }
      boundary=buffer.indexOf("\\n\\n");
     }
    }
   }finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
  }catch(error){
   if(signal.aborted)return;
   if(error instanceof Error&&/^TPAY_STREAM_HTTP_4(01|03|04)$/.test(error.message))throw error;
   onMessage({kind:"reconnecting"});
  }
  if(!signal.aborted)await new Promise(resolve=>setTimeout(resolve,retryMs));
  retryMs=Math.min(30_000,retryMs*2);
 }
}
}
export function hasRuntime(){const c=window.__TPAY_RUNTIME__;return !!c?.apiBaseUrl&&!!c.accessToken&&Date.parse(c.expiresAt)>Date.now()}