import pg from "pg";
import { PostgresNotificationOutboxProjector } from "../packages/notifications/src/postgres-notification-outbox-projector.js";

const databaseUrl=process.env.TPAY_DATABASE_URL;
if(!databaseUrl)throw new Error("TPAY_ENV_REQUIRED:TPAY_DATABASE_URL");
if(process.env.TPAY_DATABASE_SSL!=="require"&&process.env.TPAY_ALLOW_INSECURE_LOCAL_DB!=="true")throw new Error("TPAY_DATABASE_TLS_REQUIRED");
const pool=new pg.Pool({connectionString:databaseUrl,max:5,ssl:process.env.TPAY_DATABASE_SSL==="require"?{rejectUnauthorized:true}:undefined});
const worker=new PostgresNotificationOutboxProjector(pool,{
 workerId:process.env.TPAY_NOTIFICATION_WORKER_ID??"notification-projector-"+process.pid,
 batchSize:Number(process.env.TPAY_NOTIFICATION_BATCH_SIZE??"50"),
 leaseMs:Number(process.env.TPAY_NOTIFICATION_LEASE_MS??"120000")
});
let stopping=false;
const stop=()=>{stopping=true;};
process.on("SIGTERM",stop);process.on("SIGINT",stop);
const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
try{
 while(!stopping){
  const result=await worker.processBatch();
  if(result.claimed===0)await sleep(1000);
 }
}finally{
 await pool.end();
}
