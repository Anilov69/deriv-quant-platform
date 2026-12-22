import { describe, expect, it } from "vitest";
import { analyze, catalog, checkRefresh, finalProfit, requests, validateOrder } from "@/utils/certificate";

function book(codes: string, payouts: number[], ask=0.35) {
  return analyze(requests(codes,"R_100",String(ask)),payouts.map((payout,i)=>({ask,payout,id:String(i)})));
}
describe("Certificate",()=>{
  it("reconstructs the historical mesh without claiming a guaranteed profit",()=>{
    const b=book("M0 M1 M3 U7",[3.13,3.13,3.13,0.47]);
    expect(b.net).toEqual([220,220,-93,220,-93,-93,-93,-140,-140,-140]);
    expect(b.mean).toBeCloseTo(-13.2);
    expect(b.witness).not.toBeNull();
    expect(()=>validateOrder(b,1.39)).toThrow();
    expect(()=>validateOrder(b,null)).toThrow();
    expect(()=>validateOrder(b,1.4)).not.toThrow();
  });
  it("keeps inconsistent quotes out of execution",()=>{
    const b=book("U5 O4",[2.1,2.1],1);
    expect(b.witness).toBeNull();
    expect(()=>validateOrder(b,50)).toThrow();
    expect(book("U5 O4",[2,2],1).witness).not.toBeNull();
    expect(book("D3 M3",[1.2,10],1).witness).toBeNull();
  });
  it("rejects stale prices, invalid codes, duplicate legs and oversized rounds",()=>{
    expect(()=>checkRefresh(book("M0",[3.13]),book("M0",[3.12]))).toThrow();
    for (const s of ["M0 M0","O9","U0","M10"]) expect(()=>requests(s,"R_10","1")).toThrow();
    expect(catalog).toHaveLength(38);
    expect(()=>validateOrder(book(catalog.join(" "),catalog.map(()=>0.36)),100)).toThrow();
  });
  it("only credits final broker reports for the correct ID",()=>{
    const p={contract_id:42,is_sold:1,profit:"-0.35"};
    expect(finalProfit(p,42)).toBe(-0.35);
    expect(finalProfit(p,43)).toBeNull();
    expect(finalProfit({...p,is_sold:0},42)).toBeNull();
    expect(finalProfit({...p,profit:null},42)).toBeNull();
  });
});
