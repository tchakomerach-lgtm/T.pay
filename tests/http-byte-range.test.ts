import assert from "node:assert/strict";
import test from "node:test";
import { parseSingleByteRange } from "../packages/storage/src/http-byte-range.js";
test("normalizes and caps open-ended and explicit ranges",()=>{
 assert.deepEqual(parseSingleByteRange("bytes=10-",20,5),{start:10,end:14,header:"bytes=10-14"});
 assert.deepEqual(parseSingleByteRange("bytes=2-19",20,4),{start:2,end:5,header:"bytes=2-5"});
});
test("caps suffix ranges and clamps object boundary",()=>{
 assert.deepEqual(parseSingleByteRange("bytes=-18",20,6),{start:14,end:19,header:"bytes=14-19"});
 assert.deepEqual(parseSingleByteRange("bytes=17-99",20,8),{start:17,end:19,header:"bytes=17-19"});
});
test("rejects malformed, multiple, unsafe and unsatisfiable ranges",()=>{
 for(const value of ["bytes=-0","bytes=20-","bytes=8-2","bytes=1-2,4-5","items=1-2","bytes=1-9007199254740992"])assert.equal(parseSingleByteRange(value,20),null,value);
 assert.equal(parseSingleByteRange("bytes=0-1",Number.MAX_SAFE_INTEGER+1),null);
});
