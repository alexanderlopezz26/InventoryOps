import test from 'node:test';
import assert from 'node:assert/strict';
import { compareBudget, lineCost, portfolioLimit } from '../portfolio.mjs';

const proposal = (id,cost,shortage = null)=>({ id,cost:BigInt(cost),shortage,atRisk:shortage !== null });

test('exact selection includes two at-risk proposals where the date heuristic buys one',()=>{
  const rows = [proposal(1,800,'2026-01-01'),proposal(2,500,'2026-01-02'),proposal(3,500,'2026-01-03')];
  const { simple,exact } = compareBudget(rows,1000n);
  assert.deepEqual(simple,{ ids:[1],cost:800n,risks:1 });
  assert.deepEqual(exact,{ ids:[2,3],cost:1000n,risks:2 });
  assert.deepEqual(compareBudget(rows,0n).exact,{ ids:[],cost:0n,risks:0 });
});

test('risk takes precedence over count, then equal coverage prefers lower cost',()=>{
  const risk = proposal(1,800,'2026-01-01');
  assert.deepEqual(compareBudget([risk,proposal(2,400),proposal(3,400)],800n).exact.ids,[1]);
  assert.deepEqual(compareBudget([proposal(4,400),proposal(5,300)],400n).exact.ids,[5]);
  assert.deepEqual(compareBudget([proposal(7,400),proposal(6,400)],400n).exact.ids,[6]);
  const capacity = Array.from({length:portfolioLimit},(_,index)=>proposal(index+1,1));
  assert.equal(compareBudget(capacity,12n).exact.ids.length,portfolioLimit);
  assert.throws(()=>compareBudget([...capacity,proposal(13,1)],13n),RangeError);
});

test('line cost rounds up fractional cents and preserves large integer products',()=>{
  assert.equal(lineCost(1001,199),200n);
  assert.equal(lineCost(500,200),100n);
  assert.equal(lineCost(999999999999,99999999999),99999999998900000001n);
});
