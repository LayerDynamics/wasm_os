import { describe,expect,it } from "vitest";
import { makeKernelImports } from "../src/worker/wasi-shim.js";
import type { RingClient } from "../src/ring/guest.js";
import { ERRNO } from "../src/ring/protocol.js";
describe("central render syscall boundary",()=>{
  it("copies bounded guest commands and real progress without entering the kernel ring",()=>{
    const memory=new WebAssembly.Memory({initial:1});const seen:Array<unknown>=[];
    const imports=makeKernelImports(()=>memory,{call:()=>{throw Error("render must not enter kernel ring");}} as unknown as RingClient,{onSurface(){},onPresent(){},onRender(id,commands,info){seen.push({id,commands:[...commands],info});return ERRNO.SUCCESS;}});
    const syscall=imports.syscall as (request:number,length:number,response:number,capacity:number)=>number;
    const bytes=new Uint8Array(memory.buffer);bytes.set([87,68,82,49,0,0,0,0,255],1024);
    const request=new DataView(memory.buffer,32,33);request.setUint8(0,0x2D);
    [3,1024,9,716,758,1,2,26].forEach((n,i)=>request.setUint32(1+i*4,n,true));
    expect(syscall(32,33,2048,2)).toBe(2);expect(new DataView(memory.buffer).getUint16(2048,true)).toBe(ERRNO.SUCCESS);
    expect(seen).toEqual([{id:3,commands:[87,68,82,49,0,0,0,0,255],info:{width:716,height:758,progress:{current:1,total:2},fontPx:26}}]);
    request.setUint32(5,65530,true);syscall(32,33,2048,2);expect(new DataView(memory.buffer).getUint16(2048,true)).toBe(ERRNO.INVAL);expect(seen).toHaveLength(1);
    syscall(32,21,2048,2);expect(new DataView(memory.buffer).getUint16(2048,true)).toBe(ERRNO.INVAL);
  });
});
