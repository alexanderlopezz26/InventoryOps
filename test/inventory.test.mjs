import test from 'node:test';
import assert from 'node:assert/strict';
import { open, all, one, run, mutate, balance, decimal, day, key, offset, transaction } from '../inventory.mjs';
import { analyze, csv, importProducts, parseCSV } from '../reports.mjs';

function fixture(t) {
  const db = open(':memory:');
  t.after(()=>db.close());
  run(db,"INSERT INTO users(name,password,role) VALUES('Test','unused','admin')");
  const actor = { id:1,role:'admin' };
  const apply = (action, input, at) => mutate(db,actor,action,{ request:key(),...input },at).id;
  const master = (kind,name,fields = {}) => apply('master',{kind,name,...fields});
  const category = master('categories','Protección');
  const unit = master('units','Pieza');
  const supplier = master('suppliers','Proveedor sintético',{lead:'7'});
  const warehouse = master('warehouses','Central');
  const source = master('locations','A',{warehouse});
  const target = master('locations','B',{warehouse});
  const product = apply('product',{sku:'CA-1',name:'Caja',unit,category,supplier,cost:'25',minimum:'6'},offset(new Date(),-100).toISOString());
  const move = (kind,quantity,more = {},at) => apply('move',{kind,quantity,product,location:source,note:'Fixture',...more},at);
  return { db,actor,apply,move,product,source,target,supplier };
}

test('quantities use exact thousandths and reject malformed decimals',()=>{
  assert.equal(decimal('12,035','Cantidad'),12035);
  assert.equal(decimal('0.001','Cantidad'),1);
  for (const value of ['1.0001','-3','0','1e1','0000000000','1,234.56']) {
    assert.throws(()=>decimal(value,'Cantidad'));
  }
});

test('transfers are atomic, balances never go negative, and ledger rows stay immutable',t=>{
  const { db, product, source, target, move } = fixture(t);
  move('in','15.125');
  move('transfer','3.125',{ destination:target });
  assert.equal(balance(db,product,source).balance,12000);
  assert.equal(balance(db,product,target).balance,3125);
  const size = one(db,'SELECT COUNT(*) AS size FROM operations').size;
  assert.throws(()=>move('transfer','14',{destination:target}),/insuficientes/);
  move('in','999999996.5',{location:target});
  assert.throws(()=>move('transfer','1',{destination:target}),/máximo/);
  assert.equal(balance(db,product,source).balance,12000);
  assert.equal(one(db,'SELECT COUNT(*) AS size FROM operations').size,size+1);
  assert.throws(()=>run(db,'UPDATE ledger SET delta=0'),/immutable ledger/);
  move('return_in','1');
  move('return_out','2');
  move('adjust_in','3');
  move('adjust_out','0.5');
  assert.equal(balance(db,product,source).balance,13500);
});

test('counts compare version including zero deltas and retain registered and counted quantities',t=>{
  const { db, product, source, move } = fixture(t);
  const open = balance(db,product,source);
  move('in','9');
  assert.throws(()=>move('count','7',{version:open.version}),/saldo cambió/);
  move('count','7',{version:balance(db,product,source).version});
  const row = one(db,'SELECT * FROM history WHERE action=?','count');
  assert.deepEqual([row.prior,row.counted,row.delta,row.balance],[9000,7000,-2000,7000]);
  const { version } = balance(db,product,source);
  move('count','7',{version});
  assert.throws(()=>move('count','7',{version}),/saldo cambió/);
});

test('a purchase affects stock only on receipt and a duplicate delivery cannot post again',t=>{
  const { db, actor, product, supplier, source, apply } = fixture(t);
  const id = apply('order',{supplier,location:source,lines:[{product,quantity:'30'}]});
  const line = one(db,'SELECT id FROM order_lines WHERE order_id=?',id).id;
  assert.equal(balance(db,product,source).balance,0);
  const input = { request:key(),line,quantity:'12.345',note:'Remisión sintética' };
  assert.equal(mutate(db,actor,'receive',input).repeated,false);
  assert.equal(mutate(db,actor,'receive',input).repeated,true);
  assert.throws(()=>mutate(db,actor,'receive',{...input,quantity:'15'}),/identificador/);
  assert.throws(()=>mutate(db,actor,'receive',{...input,request:key()}),/referencia de entrega/);
  assert.equal(balance(db,product,source).balance,12345);
  assert.throws(()=>apply('receive',{line,quantity:'18',note:'segunda'}),/supera/);
  assert.equal(one(db,'SELECT received FROM order_lines WHERE id=?',line).received,12345);
  apply('close',{ id,note:'Proveedor canceló saldo' });
  assert.throws(()=>apply('receive',{line,quantity:'1',note:'posterior'}),/orden abierta/);
  assert.equal(analyze(db)[0].pending,0);
});

test('replenishment separates timely and overdue orders and excludes transfers from demand',t=>{
  const { db, product, supplier, source, target, move, apply } = fixture(t);
  const current = new Date();
  move('in','82',{},offset(current,-95).toISOString());
  for (let i=28;i>0;i--) move('out','2',{},offset(current,-i).toISOString());
  move('transfer','21',{destination:target},offset(current,-1).toISOString());
  apply('order',{supplier,location:source,due:day(offset(current,2)),lines:[{product,quantity:'2'}]});
  const late = apply('order',{supplier,location:source,lines:[{product,quantity:'18'}]});
  run(db,'UPDATE orders SET due=? WHERE id=?',day(offset(current,-2)),late);
  const row = analyze(db,source,current)[0];
  assert.deepEqual([row.days,row.demand,row.stock,row.safety,row.reorder,row.pending,row.timely,row.overdue,row.target,row.suggestion],
    [90,56000,5000,0,14000,20000,2000,18000,42000,35000]);
  assert.equal(row.abc,'A');
  assert(row.risk);
  assert(row.turnover > 0);
});

test('CSV validates catalogs and duplicate rows, rolls back invalid batches and quotes exported formulas',t=>{
  const { db, apply } = fixture(t);
  const base = 'sku,name,category,unit,supplier,barcode,cost,minimum\r\n';
  const good = 'NEW-1,"Caja, chica",Protección,Pieza,,000019,1.45,0';
  const preview = importProducts(db,base+good+'\r\n'+good);
  assert.equal(preview.rows.length,1);
  assert.match(preview.errors[0],/Registro 2.*SKU duplicado/);
  assert.throws(()=>apply('import',{csv:base+good,rows:[preview.rows[0],preview.rows[0]]}),/Registro 2/);
  assert.equal(all(db,'SELECT id FROM products').length,1);
  apply('import',{csv:base+good,rows:preview.rows});
  assert.equal(one(db,"SELECT barcode FROM products WHERE sku='NEW-1'").barcode,'000019');
  assert.throws(()=>parseCSV('a,"b'),/comilla/);
  assert.deepEqual(parseCSV('\uFEFF"a","b""c"\r\n'),[['a','b"c']]);
  assert.deepEqual(parseCSV(csv([['=1+1',-2]])),[["'=1+1",'-2']]);
});

test('a failed enclosing write reverts successful inner operations',t=>{
  const { db, move, product, source } = fixture(t);
  assert.throws(()=>transaction(db,()=>{
    move('in','5');
    throw new Error('Interrupción de prueba');
  }),/Interrupción/);
  assert.equal(balance(db,product,source).balance,0);
});
