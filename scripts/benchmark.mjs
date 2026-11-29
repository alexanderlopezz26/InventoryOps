import assert from 'node:assert/strict';
import { open, run, mutate, offset, transaction } from '../inventory.mjs';
import { analyze } from '../reports.mjs';

const db = open(':memory:');
try {
  run(db,"INSERT INTO users(name,password,role) VALUES('Fixture','unused','admin')");
  const actor = { id:1,role:'admin' };
  const date = new Date();
  const old = offset(date,-95).toISOString();
  let index = 0;
  const apply = (action,input,at=old) => mutate(db,actor,action,{request:'bench-'+(++index),...input},at).id;
  const category = apply('master',{kind:'categories',name:'Genérica'});
  const unit = apply('master',{kind:'units',name:'Pieza'});
  const warehouse = apply('master',{kind:'warehouses',name:'Principal'});
  const location = apply('master',{kind:'locations',name:'A',warehouse});
  const start = performance.now();
  transaction(db,()=>{
    for (let i=1;i<=200;i++) {
      const product = apply('product',{sku:'SKU-'+i,name:'Fixture '+i,category,unit,cost:1,minimum:1});
      apply('move',{kind:'in',product,location,quantity:85,note:'Apertura'});
      for (let n=19;n>=1;n--) {
        apply('move',{kind:'out',product,location,quantity:1,note:'Salida'},offset(date,-n).toISOString());
      }
    }
  });
  const writes = performance.now()-start;
  const before = performance.now();
  const rows = analyze(db,0,date);
  const analysis = performance.now()-before;
  assert.equal(rows.length,200);
  assert(rows.every(row=>row.stock===66000 && row.demand===19000));
  console.log(JSON.stringify({skus:rows.length,ledgerRows:4000,writesMs:Math.round(writes),analysisMs:Math.round(analysis)}));
} finally { db.close(); }
