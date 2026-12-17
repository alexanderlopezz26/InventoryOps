import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const executable = process.argv[2];
if (!executable) throw new Error('Indica la ruta al ejecutable de un navegador Chromium existente.');
const evidence = process.argv[3];
if (evidence) await mkdir(evidence,{recursive:true});
const work = await mkdtemp(join(tmpdir(),'inventoryops-browser-'));
const children = [];
let socket;

async function until(check) {
  for (let i = 0; i < 75; i++) {
    try {
      const result = await check();
      if (result) return result;
    } catch {}
    await delay(100);
  }
  throw new Error('No apareció el estado esperado en el navegador.');
}

function launch(command,args,options = {}) {
  const child = spawn(command,args,{ stdio:'ignore',windowsHide:true,...options });
  child.on('error',()=>{});
  children.push(child);
  return child;
}

try {
  const probe = createServer().listen(0,'127.0.0.1');
  await once(probe,'listening');
  const port = probe.address().port;
  await new Promise(resolve=>probe.close(resolve));
  const origin = 'http://127.0.0.1:'+port;
  launch(process.execPath,['--disable-warning=ExperimentalWarning','app.mjs'],{
    env:{...process.env,INVENTORY_DB:join(work,'browser.sqlite'),INVENTORY_PORT:String(port)}
  });
  await until(async()=>(await fetch(origin)).ok);
  launch(executable,[
    '--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-extensions',
    '--disable-background-networking','--disable-sync','--disable-component-update',
    '--proxy-server=http://127.0.0.1:1','--proxy-bypass-list=127.0.0.1',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--remote-debugging-port=0','--remote-debugging-address=127.0.0.1','--user-data-dir='+work,'about:blank'
  ]);
  const debugPort = await until(async()=>(await readFile(join(work,'DevToolsActivePort'),'utf8')).split('\n')[0].trim());
  const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
  socket = new WebSocket(targets.find(target=>target.type==='page').webSocketDebuggerUrl);
  await once(socket,'open');
  let id = 0;
  const replies = new Map();
  socket.addEventListener('message',({data})=>{
    const message = JSON.parse(data);
    const reply = replies.get(message.id);
    if (reply) {
      replies.delete(message.id);
      if (message.error) reply.reject(new Error(message.error.message));
      else reply.resolve(message.result);
    }
  });
  const command = (method,params={})=>new Promise((resolve,reject)=>{
    const request = ++id;
    replies.set(request,{resolve,reject});
    socket.send(JSON.stringify({id:request,method,params}));
  });
  const value = async expression => {
    const reply = await command('Runtime.evaluate',{expression,returnByValue:true});
    if (reply.exceptionDetails) throw new Error('La expresión de prueba falló.');
    return reply.result.value;
  };
  const viewport = (width,height) => command('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
  const navigate = path => command('Page.navigate',{url:origin+path});
  const waitFor = expression => until(()=>value(expression));
  async function fitViewport() {
    const dimensions = await value('({ width: document.documentElement.clientWidth, content: document.documentElement.scrollWidth })');
    assert(dimensions.content <= dimensions.width,`Desbordamiento horizontal: ${dimensions.content} > ${dimensions.width}`);
  }
  const heading = async text => {
    try { return await waitFor(`document.body?.innerText.includes(${JSON.stringify(text)})`); }
    catch {
      const state = await value('document.querySelector("[role=alert]")?.textContent ?? document.body?.innerText.slice(0,220)');
      throw new Error('El navegador no mostró el estado esperado: '+text+'. Estado visible: '+state);
    }
  };
  const keys = async (key, code, keyCode) => {
    const params = {key,code,windowsVirtualKeyCode:keyCode,nativeVirtualKeyCode:keyCode};
    await command('Input.dispatchKeyEvent',{...params,type:'keyDown',...(key === 'Enter' ? { text:'\r',unmodifiedText:'\r' } : {})});
    await command('Input.dispatchKeyEvent',{...params,type:'keyUp'});
  };
  const capture = async name => {
    if (!evidence) return;
    await value('document.activeElement?.blur(); window.scrollTo(0,0); true');
    const { data } = await command('Page.captureScreenshot',{format:'png'});
    await writeFile(join(evidence,name),Buffer.from(data,'base64'));
  };
  await viewport(1280,850);
  await navigate('/');
  await heading('Configura tu espacio');
  await value(`document.forms[0].elements.name.value='Operador sintético';
    document.forms[0].elements.password.value='Frase sintética de prueba';
    document.forms[0].elements.demo.checked=true; document.forms[0].elements.demo.focus(); true`);
  await keys('Tab','Tab',9);
  assert.equal(await value('document.activeElement.textContent'),'Crear espacio');
  await keys('Enter','Enter',13);
  await heading('Alertas de inventario');
  await fitViewport();
  await capture('01-resumen.png');

  await navigate('/movimientos');
  await heading('Registrar movimiento');
  await waitFor('document.querySelector("form[data-movement] select[name=destination]").disabled');
  // Test keyboard-wedge barcode/SKU quick-scan bar
  await value(`var scan = document.querySelector('[data-scan-input]'); scan.value='EMP-001'; scan.focus(); true`);
  await keys('Enter','Enter',13);
  await waitFor('document.querySelector("[data-scan-status]")?.textContent.includes("EMP-001")');
  await value(`var form = document.querySelector('form[data-movement]');
    form.elements.location.value='1'; form.elements.quantity.value='1.25';
    form.elements.note.value='Entrada desde navegador'; form.elements.note.focus(); true`);
  await keys('Tab','Tab',9);
  assert.equal(await value('document.activeElement.textContent'),'Registrar movimiento');
  await keys('Enter','Enter',13);
  await heading('Operación guardada.');
  await heading('Entrada desde navegador');
  await navigate('/movimientos');
  await heading('Entrada desde navegador');

  // Test location batch cycle count workflow
  await navigate('/conteos?modo=lote&location=1&hideZero=1');
  await heading('Conteo cíclico por ubicación');
  await value(`var qtyInput = document.querySelector('input[name="count_qty"]'); qtyInput.value='10';
    var noteInput = document.querySelector('form[action="/batch-count"] input[name="note"]'); noteInput.value='Conteo cíclico navegador';
    document.querySelector('form[action="/batch-count"] button[type="submit"], form[action="/batch-count"] button').focus(); true`);
  await keys('Enter','Enter',13);
  await heading('Operación guardada.');
  await heading('Conteo cíclico navegador');

  await navigate('/existencias');
  await heading('Saldo por ubicación');
  assert.equal(await value(`document.querySelector('a[href="/movimientos?product=1&location=1#historial"]').focus();
    document.activeElement.textContent.includes('EMP-001')`),true);
  await keys('Enter','Enter',13);
  await waitFor('location.hash === "#historial" && document.querySelector("#historial select[name=location]")?.value === "1"');
  assert.equal(await value('document.querySelector("#historial select[name=product]").value'),'1');
  assert.equal(await value('document.querySelector("#historial").innerText.includes("Entrada desde navegador")'),true);

  await navigate('/datos');
  await heading('Importar productos');
  await value(`document.querySelector('textarea[name=csv]').value =
    'sku,name,category,unit,supplier,barcode,cost,minimum\\nSMOKE-CSV,Caja sintética,Empaque,pieza,,,4,1';
    document.querySelector('button:not(.logout)[type=submit], form[action="/import"] button').focus(); true`);
  await keys('Enter','Enter',13);
  await heading('Resultado de la validación');
  await value(`[...document.querySelectorAll('button')].find(button=>button.textContent==='Confirmar importación').focus(); true`);
  await keys('Enter','Enter',13);
  await heading('Operación guardada.');

  await viewport(1280,1050);
  await navigate('/planificacion?product=3&location=1');
  await heading('Comparación histórica');
  await value(`document.querySelector('input[name=lead]').value='14';
    document.querySelector('input[name=demand]').value='250';
    document.querySelector('input[name=delay]').value='7';
    document.querySelector('input[name=capacity]').focus(); true`);
  await keys('Tab','Tab',9);
  assert.equal(await value('document.activeElement.textContent'),'Simular escenario');
  await keys('Enter','Enter',13);
  await waitFor('new URLSearchParams(location.search).get("demand") === "250" && document.body?.innerText.includes("Comparación histórica")');
  await heading('Revisar propuesta de compra');
  await heading('Sensibilidad a una demora');
  await capture('02-escenario.png');
  if (evidence) {
    await value('document.querySelector(".projection-chart").closest("section").scrollIntoView(); true');
    const { data } = await command('Page.captureScreenshot',{format:'png'});
    await writeFile(join(evidence,'03-proyeccion.png'),Buffer.from(data,'base64'));
  }
  const calculation = `[...document.querySelectorAll('summary')].find(summary=>summary.textContent==='Cómo se calcula la compra')`;
  await value(`${calculation}.focus(); true`);
  await keys('Enter','Enter',13);
  assert(await value(`${calculation}.parentElement.open`));
  await value(`document.querySelector('a[href*="entrega="]').focus(); true`);
  await keys('Enter','Enter',13);
  await heading('Nueva orden de compra');
  assert(await value('document.querySelector("input[name=due]").value.length === 10'));
  await capture('04-propuesta.png');
  await navigate('/planificacion?product=3&location=1&capacity=-2');
  await heading('Capacidad de este producto requiere');
  await capture('05-validacion.png');

  await viewport(390,844);
  await navigate('/analisis');
  await heading('Reabastecimiento y rotación');
  await fitViewport();
  assert.equal(await value('document.querySelector(".table-wrap").tabIndex'),0);
  await navigate('/planificacion?product=3&location=1&lead=14&demand=250');
  await heading('Saldo proyectado sin compra nueva');
  await fitViewport();
  await value(`document.querySelector('a[href*="modo=conjunta"]').focus(); true`);
  await keys('Enter','Enter',13);
  await heading('Comparar presupuestos');
  await value(`document.querySelector('select[name=location]').value='2';
    for (const option of document.querySelectorAll('select[name=sku] option')) {
      option.selected=['1','3','4'].includes(option.value);
    }
    document.querySelector('[name=budgetA]').value='0';
    document.querySelector('[name=budgetB]').value='2000';
    document.querySelector('[name=demand]').value='250';
    document.querySelector('form[action="/planificacion"] button').focus(); true`);
  await keys('Enter','Enter',13);
  await heading('Comparación de presupuestos');
  await fitViewport();
  assert(await value(`document.body.innerText.includes('Selección exacta') && document.body.innerText.includes('Incluido')`));
  if (evidence) {
    await viewport(1280,850);
    await command('Page.navigate',{url:pathToFileURL(resolve('docs/arquitectura.html')).href});
    await heading('Arquitectura de InventoryOps');
    assert.equal(await value('location.protocol'),'file:');
    await value(`document.querySelector('a[href="#mapa"].primary').focus(); true`);
    await keys('Enter','Enter',13);
    await waitFor('location.hash === "#mapa"');
    await capture('06-arquitectura.png');
  }
  console.log('Chromium: alta, movimientos, CSV, planificación por teclado, propuesta revisable, error de capacidad, compra conjunta y diseño a 1280/390 px.');
} finally {
  socket?.close();
  await Promise.all(children.map(async child=>{
    if (child.exitCode === null && child.pid) {
      const stopped = once(child,'exit');
      child.kill();
      await Promise.race([stopped,delay(2000)]);
    }
  }));
  await rm(work,{recursive:true,force:true,maxRetries:8,retryDelay:200});
}
