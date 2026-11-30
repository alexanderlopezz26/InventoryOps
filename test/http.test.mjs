import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, all, one, run } from '../inventory.mjs';
import { loadPlan } from '../planning.mjs';
import { server } from '../app.mjs';
import { makeBackup, restore } from '../backup.mjs';

const testPassphrase = 'Synthetic fixture only';
const field = (html,name) => html.match(new RegExp(`name="${name}" value="([a-f0-9]+)"`))?.[1];

test('HTTP journey, roles, request validation, CSV and verified recovery',async t=>{
  const directory = await mkdtemp(join(tmpdir(),'inventoryops-test-'));
  const file = join(directory,'local.sqlite');
  const db = open(file);
  const service = server(db);
  service.listen(0,'127.0.0.1');
  await once(service,'listening');
  t.after(async()=>{
    await new Promise(resolve=>service.close(resolve));
    db.close();
    await rm(directory,{recursive:true,force:true});
  });
  const base = 'http://127.0.0.1:'+service.address().port;
  let session = '';
  const get = (path, cookie=session) => fetch(base+path,{headers:{Cookie:cookie}});
  const post = (path, fields, { cookie=session, origin=base }={})=>fetch(base+path,{
    method:'POST',redirect:'manual',headers:{Cookie:cookie,Origin:origin},body:new URLSearchParams(fields)
  });
  const cookieOf = response => response.headers.get('set-cookie').split(';')[0];
  const form = async (path,action) => {
    const html = await (await get(path)).text();
    const part = html.split(`action="/${action}"`)[1];
    assert(part, 'Expected form '+action);
    return { csrf:field(part,'csrf'),request:field(part,'request') };
  };
  assert.match(await (await get('/')).text(),/Configura tu espacio/);
  assert.equal((await get('/api/v1/products')).status,401);
  assert.equal((await post('/setup',{name:'Administrador',password:testPassphrase},{origin:'http://invalid.localhost'})).status,403);
  const setup = await post('/setup',{name:'Administrador',password:testPassphrase,demo:'1'});
  assert.equal(setup.status,303);
  assert.match(setup.headers.get('set-cookie'),/HttpOnly; SameSite=Strict/);
  session = cookieOf(setup);
  assert.match(await (await get('/')).text(),/Alertas de inventario/);
  assert.equal((await post('/setup',{name:'Otro',password:testPassphrase})).status,409);
  assert.equal((await post('/move',{csrf:'bad'})).status,403);
  const dashboardResponse = await get('/');
  assert.match(dashboardResponse.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  assert.equal(dashboardResponse.headers.get('referrer-policy'),'same-origin');
  assert.equal((await get('/schema.sql')).status,404);
  const products = await (await get('/api/v1/products?limit=2')).json();
  assert.equal(products.data.length,2);
  assert.equal(products.next,products.data[1].id);
  assert.equal((await get('/api/v1/products?limit=NaN')).status,422);
  const planPath = '/planificacion?product=3&location=1&lead=14&demand=250';
  const orderCount = ()=>one(db,'SELECT COUNT(*) AS size FROM orders').size;
  const openingOrders = orderCount();
  const jointPath = '/planificacion?modo=conjunta&location=2&sku=1&sku=3&sku=4&budgetA=0&budgetB=2000&demand=250';
  const joint = await (await get(jointPath)).text();
  assert.match(joint,/Comparación de presupuestos/);
  assert.match(joint,/PRO-001/);
  assert.match(joint,/Selección exacta/);
  assert.match(joint,/<th scope="row">A<\/th><td>0\.00<\/td><td>Selección exacta<\/td><td>0<\/td><td>0<\/td>/);
  assert.match(joint,/<th scope="row">B<\/th><td>2,000\.00<\/td><td>Selección exacta<\/td><td>0<\/td><td>2<\/td><td>1,680\.00<\/td><td>320\.00<\/td>/);
  assert.match(joint,/Historial insuficiente/);
  assert.doesNotMatch(joint,/Revisar propuesta de compra/);
  for (const invalid of ['&sku=3','&sku=99999']) {
    assert.match(await (await get(jointPath+invalid)).text(),/productos distintos del catálogo/);
  }
  assert.match(await (await get(jointPath.replace('budgetA=0','budgetA=-1'))).text(),/Presupuesto A requiere/);
  assert.match(await (await get(jointPath.replace('location=2','location=0'))).text(),/ubicación registrada/);
  assert.match(await (await get(jointPath.replace('demand=250','demand=301'))).text(),/Demanda relativa debe estar/);
  assert.equal(orderCount(),openingOrders);
  assert.match(await (await get('/planificacion')).text(),/Selecciona un producto/);
  assert.match(await (await get(planPath,'')).text(),/Inicia sesión/);
  const planHtml = await (await get(planPath)).text();
  assert.match(planHtml,/Comparación histórica/);
  assert.match(planHtml,/Saldo proyectado sin compra nueva/);
  assert.match(planHtml,/Cómo se calcula la compra/);
  assert.match(planHtml,/La posición en plazo suma el saldo actual y las recepciones en plazo/);
  const noCapacity = await (await get(planPath+'&capacity=0')).text();
  assert.match(noCapacity,/La capacidad reduce la propuesta/);
  assert.doesNotMatch(noCapacity,/Revisar propuesta de compra/);
  const proposed = planHtml.match(/href="([^"]+)">Revisar propuesta de compra/);
  assert(proposed,'El escenario de alta demanda debe ofrecer una propuesta.');
  const planningState = () => ['operations','ledger','orders','order_lines']
    .map(table=>all(db,`SELECT * FROM ${table} ORDER BY id`));
  const beforeDelay = planningState();
  for (const days of [1,7,30]) {
    const delayed = await (await get(planPath+'&delay='+days)).text();
    assert(delayed.includes('Sensibilidad a una demora'));
    assert(delayed.includes(proposed[0]));
  }
  for (const invalid of ['0','31','1.5']) {
    assert((await (await get(planPath+'&delay='+invalid)).text()).includes('Demora adicional debe estar entre 1 y 30'));
  }
  assert.deepEqual(planningState(),beforeDelay);
  const proposal = proposed[1].replaceAll('&amp;','&');
  const proposalPage = await (await get(proposal)).text();
  assert.match(proposalPage,/Nueva orden de compra/);
  assert.match(proposalPage,/name="due" value="\d{4}-\d{2}-\d{2}"/);
  assert.match(await (await get(planPath+'&capacity=-9')).text(),/role="alert"/);
  assert.equal(orderCount(),openingOrders);

  const { searchParams: proposedFields } = new URL(proposal,base);
  const stockBeforeProposal = one(db,'SELECT balance FROM stock WHERE product=3 AND location=1').balance;
  const confirmedPlan = await post('/order',[
    ...Object.entries(await form(proposal,'order')),
    ['supplier',proposedFields.get('proveedor')],['location',proposedFields.get('ubicacion')],
    ['item',proposedFields.get('producto')],['qty',proposedFields.get('cantidad')],['due',proposedFields.get('entrega')]
  ]);
  assert.equal(confirmedPlan.status,303);
  assert.equal(orderCount(),openingOrders+1);
  const confirmedPath = confirmedPlan.headers.get('location');
  const confirmedId = Number(new URL(confirmedPath,base).searchParams.get('orden'));
  const confirmedLine = one(db,'SELECT id,product,quantity,received FROM order_lines WHERE order_id=?',confirmedId);
  assert.equal(confirmedLine.product,3);
  assert.equal(confirmedLine.quantity,Math.round(Number(proposedFields.get('cantidad'))*1000));
  assert.equal(confirmedLine.received,0);
  assert.equal(one(db,'SELECT due FROM orders WHERE id=?',confirmedId).due,proposedFields.get('entrega'));
  assert.equal(one(db,'SELECT balance FROM stock WHERE product=3 AND location=1').balance,stockBeforeProposal);
  const planUrl = new URL(planPath,base);
  const planningDate = new Date();
  const purchaseDay = proposedFields.get('entrega');
  const beforePartial = loadPlan(db,3,1,planUrl.searchParams,planningDate);
  const partialPlan = await post('/receive',{
    ...await form(confirmedPath,'receive'),order:confirmedId,line:confirmedLine.id,quantity:'1',note:'Recepción sintética de la propuesta'
  });
  assert.equal(partialPlan.status,303);
  assert.equal(one(db,'SELECT received FROM order_lines WHERE id=?',confirmedLine.id).received,1000);
  assert.equal(one(db,'SELECT balance FROM stock WHERE product=3 AND location=1').balance,stockBeforeProposal+1000);
  const afterPartialState = planningState();
  const afterPartial = loadPlan(db,3,1,planUrl.searchParams,planningDate);
  const incomingOnPurchaseDay = plan=>plan.timeline.find(row=>row.date === purchaseDay).incoming;
  assert.equal(incomingOnPurchaseDay(afterPartial),incomingOnPurchaseDay(beforePartial)-1000);
  assert.equal(afterPartial.position,beforePartial.position);
  planUrl.searchParams.set('delay','30');
  const { sensitivity,...nominalAfterPartial } = loadPlan(db,3,1,planUrl.searchParams,planningDate);
  assert.equal(sensitivity.length,2);
  assert.deepEqual(nominalAfterPartial,afterPartial);
  assert.deepEqual(planningState(),afterPartialState);

  const order = await post('/order',[
    ...Object.entries(await form('/compras?nueva=1','order')),
    ['supplier','1'],['location','1'],['item','1'],['qty','5'],['item','2'],['qty','2']
  ]);
  assert.equal(order.status,303);
  const orderPath = order.headers.get('location');
  const orderId = Number(new URL(orderPath,base).searchParams.get('orden'));
  const line = one(db,'SELECT id FROM order_lines WHERE order_id=? AND product=1',orderId).id;
  const baseStock = one(db,'SELECT balance FROM stock WHERE product=1 AND location=1').balance;
  const receipt = { ...await form(orderPath,'receive'),order:orderId,line,quantity:'2.25',note:'Entrega sintética' };
  // Duplicate submissions arrive through two independent HTTP requests.
  const responses = await Promise.all([post('/receive',receipt),post('/receive',receipt)]);
  assert.deepEqual(responses.map(response=>response.status),[303,303]);
  assert.equal(one(db,'SELECT received FROM order_lines WHERE id=?',line).received,2250);
  assert.equal(one(db,'SELECT balance FROM stock WHERE product=1 AND location=1').balance,baseStock+2250);
  const excessive = await post('/receive',{...await form(orderPath,'receive'),order:orderId,line,quantity:'4',note:'Otra entrega sintética'});
  assert.equal(excessive.status,409);
  assert.match(await excessive.text(),/supera la cantidad pendiente/);

  const stock = one(db,'SELECT version FROM stock WHERE product=1 AND location=1');
  const count = await post('/move',{...await form('/conteos?product=1&location=1','move'),kind:'count',product:1,location:1,
    version:stock.version,quantity:'9',note:'Conteo <sintético>'});
  assert.equal(count.status,303);
  assert.match(await (await get(count.headers.get('location'))).text(),/Conteo &lt;sintético&gt;/);
  assert.equal(one(db,'SELECT balance FROM stock WHERE product=1 AND location=1').balance,9000);
  const insufficient = await post('/move',{ ...await form('/movimientos','move'),kind:'out',product:1,location:1,quantity:'99',note:'Prueba' });
  assert.equal(insufficient.status,409);
  assert.match(await insufficient.text(),/value="99"/);

  const csvText = 'sku,name,category,unit,supplier,barcode,cost,minimum\nIMPORT-1,Ejemplo,Empaque,pieza,,,3,2';
  const staged = await post('/import',{...await form('/datos','import'),csv:csvText});
  const preview = await staged.text();
  assert.match(preview,/1 válidos/);
  assert.equal(one(db,"SELECT 1 FROM products WHERE sku='IMPORT-1'"),undefined);
  const confirmPart = preview.split('action="/import"')[2];
  const confirmation = { csrf:field(confirmPart,'csrf'),request:field(confirmPart,'request'),confirm:field(confirmPart,'confirm') };
  assert.equal((await post('/import',{...confirmation,csv:csvText+'0'})).status,409);
  assert.equal((await post('/import',{...confirmation,csv:csvText})).status,303);
  assert.equal((await post('/import',{...confirmation,csv:csvText})).status,303);
  assert.equal((await get('/export/stock')).headers.get('content-disposition'),'attachment; filename="existencias.csv"');

  const addCategory = async (name,id='') => post('/master',{
    ...await form('/catalogo','master'),kind:'categories',name,id
  });
  assert.equal((await addCategory('Temporal')).status,303);
  const originalCategory = one(db,'SELECT id FROM categories WHERE name=?','Temporal').id;
  const anotherCSV = csvText.replace('IMPORT-1','IMPORT-2').replace('Empaque','Temporal');
  const anotherStage = await post('/import',{...await form('/datos','import'),csv:anotherCSV});
  const anotherConfirmation = (await anotherStage.text()).split('action="/import"')[2];
  assert.equal((await addCategory('Archivada',originalCategory)).status,303);
  assert.equal((await addCategory('Temporal')).status,303);
  const outdated = await post('/import',{
    csrf:field(anotherConfirmation,'csrf'),request:field(anotherConfirmation,'request'),
    confirm:field(anotherConfirmation,'confirm'),csv:anotherCSV
  });
  assert.equal(outdated.status,409);
  assert.match(await outdated.text(),/catálogo cambió/);
  assert.equal(one(db,'SELECT id FROM products WHERE sku=?','IMPORT-2'),undefined);
  const restaged = await post('/import',{...await form('/datos','import'),csv:anotherCSV});
  const fresh = (await restaged.text()).split('action="/import"')[2];
  assert.equal((await post('/import',{csrf:field(fresh,'csrf'),request:field(fresh,'request'),
    confirm:field(fresh,'confirm'),csv:anotherCSV})).status,303);
  assert.equal(one(db,'SELECT category FROM products WHERE sku=?','IMPORT-2').category,
    one(db,'SELECT id FROM categories WHERE name=?','Temporal').id);

  const stockPage = await (await get('/existencias')).text();
  assert.match(stockPage,/\/movimientos\?product=1&amp;location=1#historial/);
  const scoped = await (await get('/export/history?product=1&location=1&before=1')).text();
  assert.match(scoped,/Conteo <sintético>/);
  assert.doesNotMatch(scoped,/EMP-002|B-02/);
  const firstPage = await (await get('/movimientos?product=1&location=1')).text();
  assert.match(firstPage,/Descargar CSV filtrado/);
  const more = await (await get('/movimientos?location=1')).text();
  assert.match(more,/\?location=1&amp;before=\d+#historial/);
  const dateScoped = await (await get('/export/history?product=1&location=1&kind=count&from=2000-01-01&to=2000-01-01')).text();
  assert.doesNotMatch(dateScoped,/Conteo <sintético>/);

  const accountPage = await (await get('/admin')).text();
  const csrf = field(accountPage,'csrf');
  const created = await post('/user',{...await form('/admin','user'),name:'Consulta',role:'reader',password:testPassphrase});
  assert.equal(created.status,303);
  const reader = cookieOf(await post('/login',{name:'Consulta',password:testPassphrase},{cookie:''}));
  assert.equal((await get('/admin',reader)).status,403);
  assert.equal((await get('/api/v1/stock',reader)).status,200);
  const readerPlan = await (await get(planPath,reader)).text();
  assert.match(readerPlan,/Comparación histórica/);
  assert.doesNotMatch(readerPlan,/Revisar propuesta de compra/);
  const readerHtml = await (await get('/movimientos',reader)).text();
  assert(!readerHtml.includes('action="/move"'));
  assert.equal((await post('/move',{csrf:field(readerHtml,'csrf'),request:'test'},{cookie:reader})).status,403);
  const readerId = one(db,"SELECT id FROM users WHERE name='Consulta'").id;
  const disabled = await post('/user-status',{csrf,request:'disable-reader-test',id:readerId,active:0});
  assert.equal(disabled.status,303);
  assert.equal((await get('/api/v1/stock',reader)).status,401);
  assert.equal(one(db,"SELECT action FROM operations WHERE request='disable-reader-test'").action,'user-status');
  assert.equal((await post('/user',{...await form('/admin','user'),name:'Operaciones',role:'operator',password:testPassphrase})).status,303);
  const operator = cookieOf(await post('/login',{name:'Operaciones',password:testPassphrase},{cookie:''}));
  const operatorPage = await (await get('/movimientos',operator)).text();
  assert(operatorPage.includes('action="/move"'));
  const operatorCsrf = field(operatorPage,'csrf');
  assert.equal((await post('/product',{csrf:operatorCsrf,request:'forbidden-test'},{cookie:operator})).status,403);
  assert.equal((await post('/move',{csrf:operatorCsrf,request:'allowed-operator',kind:'out',product:1,location:1,quantity:1,note:'Salida de prueba'},{cookie:operator})).status,303);
  assert.equal(one(db,'SELECT balance FROM stock WHERE product=1 AND location=1').balance,8000);

  const snapshot = join(directory,'backup.sqlite');
  const recovered = join(directory,'recovered.sqlite');
  await makeBackup(file,snapshot);
  await restore(snapshot,recovered);
  const restored = open(recovered);
  try {
    assert.deepEqual(all(restored,'SELECT * FROM ledger ORDER BY id'),all(db,'SELECT * FROM ledger ORDER BY id'));
    assert.equal(one(restored,'SELECT COUNT(*) AS n FROM sessions').n,0);
  } finally { restored.close(); }
  await assert.rejects(restore(snapshot,recovered),/EEXIST/);
  const tampered = open(snapshot);
  try { run(tampered,"UPDATE products SET name='Modificación sin cambiar el número de filas' WHERE id=1"); }
  finally { tampered.close(); }
  await assert.rejects(restore(snapshot,join(directory,'tampered.sqlite')),/huella/);
});
