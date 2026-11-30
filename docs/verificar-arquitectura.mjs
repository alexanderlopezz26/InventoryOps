import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const version = '1.4.0';
const root = new URL('../',import.meta.url);
const document = new URL('./arquitectura.html',import.meta.url);
const manifest = new URL('./fuentes.sha256.json',import.meta.url);
const references = [
  ['manifest','Manifiesto y runtime','package.json',1,11,'{'],
  ['imports','Dependencias del servidor','app.mjs',1,10,'import { createServer }'],
  ['main','Punto de entrada de la CLI','app.mjs',264,13,'async function main('],
  ['start','Arranque en loopback','app.mjs',277,11,'else if (command === undefined)'],
  ['fields','Campos admitidos por operación','app.mjs',17,6,'const formFields'],
  ['headers','Cabeceras y límites generales','app.mjs',27,7,'const sessionTime'],
  ['http-guards','Host, origen y método HTTP','app.mjs',137,11,'const authority'],
  ['session','Cuenta activa y huella de sesión','app.mjs',148,6,'const token'],
  ['post-route','Validación CSRF y despacho de formularios','app.mjs',196,10,'!safeEqual(input.csrf,csrf)'],
  ['get','Despacho de lecturas','app.mjs',154,15,"request.method === 'GET'"],
  ['api','API de lectura y paginación','app.mjs',106,14,'function api('],
  ['seed','Configuración inicial y demo','app.mjs',174,9,"path === '/setup'"],
  ['form','Formulario y campos de control','views.mjs',118,4,'const form ='],
  ['client','Comportamiento del formulario en el navegador','client.js',3,12,'data-movement'],
  ['move-ui','Interfaz de movimientos','views.mjs',169,9,"path === '/movimientos'"],
  ['count-ui','Interfaz de conciliación','views.mjs',195,12,"path === '/conteos'"],
  ['purchase-ui','Interfaz de compras y estado','views.mjs',211,11,"path === '/compras'"],
  ['requisition','Enlace para preparar una orden','views.mjs',258,3,'const requisition'],
  ['escape','Escape HTML de valores','views.mjs',4,2,'const escapeMap'],
  ['db','Esquema, WAL y claves foráneas','inventory.mjs',63,15,'export function open('],
  ['credentials','Derivación y comparación con scrypt','inventory.mjs',48,14,'export function credentials('],
  ['tx','Transacción y reversión','inventory.mjs',83,12,'export function transaction('],
  ['balance','Último saldo e identificador de versión','inventory.mjs',107,4,'export function balance('],
  ['post','Aplicar un delta y anexar al libro','inventory.mjs',112,8,'function post('],
  ['move','Movimiento y transferencia','inventory.mjs',170,23,'function move('],
  ['count','Control de versión del conteo','inventory.mjs',174,8,"kind === 'count'"],
  ['purchase','Validar y crear una orden','inventory.mjs',194,17,'function purchase('],
  ['close','Cierre de una orden','inventory.mjs',267,5,"case 'close'"],
  ['receive','Validar y aplicar una recepción','inventory.mjs',212,10,'function receipt('],
  ['mutate','Roles y repetición de una operación','inventory.mjs',223,21,'export function mutate('],
  ['delivery-ref','Referencia de remisión por renglón','inventory.mjs',289,6,"case 'receive'"],
  ['write','Inserción de auditoría y despacho de escritura','inventory.mjs',296,7,'INSERT INTO operations'],
  ['analyze','Demanda, existencias y pedidos pendientes','reports.mjs',38,19,'export function analyze('],
  ['formula','Ventana de 28 días, umbrales y sugerencia','reports.mjs',76,17,'const recent'],
  ['plan-ui','Pantalla de planificación','views.mjs',105,14,'function planningPage('],
  ['plan-load','Lectura del ámbito y recepciones','planning.mjs',99,13,'export function loadPlan('],
  ['plan-forecast','Cortes temporales y error de ambos métodos','planning.mjs',27,31,'export function forecast('],
  ['plan-sba','Demanda intermitente con Croston-SBA','planning.mjs',13,17,'export function intermittentRate('],
  ['plan-project','Proyección por día y límite de capacidad','planning.mjs',89,25,'const timeline ='],
  ['plan-delay','Exposición antes de cada llegada','planning.mjs',73,9,'function arrivalExposure('],
  ['plan-test','Prueba de aislamiento temporal','test/planning.test.mjs',6,10,"test('rolling forecasts"],
  ['portfolio-ui','Formulario y comparación de presupuestos','views.mjs',108,19,'function portfolioPage('],
  ['portfolio-load','Instantánea de propuestas por ubicación','portfolio.mjs',41,32,'export function loadPortfolio('],
  ['portfolio-select','Heurística por fecha y selección exacta','portfolio.mjs',10,30,'export function compareBudget('],
  ['portfolio-test','Contraejemplo de la heurística por fecha','test/portfolio.test.mjs',7,8,"test('exact selection"],
  ['history','Alcance y paginación del historial','reports.mjs',11,26,'export function historyScope('],
  ['csv','Representación segura en exportación CSV','reports.mjs',184,7,'export function csv('],
  ['import-confirm','Vista previa y confirmación de un CSV','app.mjs',207,21,"action === 'import'"],
  ['users','Usuarios y sesiones','schema.sql',1,8,'CREATE TABLE users'],
  ['locations','Almacenes y ubicaciones','schema.sql',15,5,'CREATE TABLE warehouses'],
  ['products','Catálogos y productos','schema.sql',20,7,'CREATE TABLE products'],
  ['orders','Cabecera de compras','schema.sql',27,5,'CREATE TABLE orders'],
  ['order-lines','Renglones y sus restricciones','schema.sql',32,6,'CREATE TABLE order_lines'],
  ['operations','Auditoría de operaciones','schema.sql',38,4,'CREATE TABLE operations'],
  ['ledger','Libro de movimientos','schema.sql',42,8,'CREATE TABLE ledger'],
  ['immutable','Índice de remisiones y disparadores','schema.sql',51,6,'CREATE UNIQUE INDEX unique_receipt_reference'],
  ['derived','Vistas derivadas del libro','schema.sql',57,9,'CREATE VIEW stock'],
  ['backup','Creación de un respaldo','backup.mjs',38,20,'export async function makeBackup('],
  ['validation','Integridad, conciliación y transferencias','backup.mjs',21,16,'export function validate('],
  ['verify','Verificación de huella sobre copia temporal','backup.mjs',59,18,'async function withVerifiedBackup('],
  ['restore','Restauración y revocación de sesiones','backup.mjs',78,17,'export async function restore('],
  ['test-transfer','Prueba de transferencia y saldo negativo','test/inventory.test.mjs',32,5,"test('transfers are atomic"],
  ['test-count','Prueba de conciliación y versión','test/inventory.test.mjs',52,8,"test('counts compare version"],
  ['test-receive','Prueba de compra, recepción y repetición','test/inventory.test.mjs',65,17,"test('a purchase affects stock"],
  ['test-plan','Prueba numérica de compra sugerida','test/inventory.test.mjs',83,16,"test('replenishment separates"],
  ['test-http','Integración HTTP del producto','test/http.test.mjs',14,3,"test('HTTP journey"],
  ['test-backup','Prueba de la CLI de verificación','test/backup.test.mjs',12,3,"test('backup CLI checks"]
];

const normalize = text => text.replace(/\r\n/g,'\n');
const escape = text => text.replace(/[&<>"']/g,char=>({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
}[char]));
const paths = new Set(references.map(([, ,file])=>file));
const source = new Map();
const hashes = {};
for (const file of paths) {
  assert.match(file,/^(?:test\/)?[a-z][a-z.\-]*\.(?:mjs|js|sql|json)$/);
  const current = normalize(readFileSync(new URL(file,root),'utf8'));
  hashes[file] = createHash('sha256').update(current).digest('hex');
  source.set(file,current.split('\n'));
}
assert.equal(JSON.parse(readFileSync(new URL('package.json',root),'utf8')).version,version);
const pin = JSON.stringify({version,lineEndings:'LF',files:hashes},null,2)+'\n';

const indent = '        ';
const generated = references.map(([id,title,file,expectedStart,size,marker])=>{
  const fileLines = source.get(file);
  const candidates = fileLines.flatMap((line,index)=>line.includes(marker) ? [index+1] : []);
  const start = candidates.sort((a,b)=>Math.abs(a-expectedStart)-Math.abs(b-expectedStart))[0];
  assert(start,'Referencia de código ausente: '+id);
  const lines = fileLines.slice(start-1,start-1+size);
  assert.equal(lines.length,size,'Fragmento incompleto: '+id);
  assert(lines[0].includes(marker),'La línea esperada cambió: '+file+':'+start);
  const excerpt = lines.map((line,index)=>
    '<span class="line-no" aria-hidden="true">'+String(start+index).padStart(3,' ')+'</span>'+(line ? '  '+escape(line) : '')
  ).join('\n');
  return indent+'  <article class="source" id="src-'+id+'" tabindex="-1">\n'
    + indent+'    <h3>'+escape(title)+'</h3>\n'
    + indent+'    <p><code>'+file+':'+start+'</code> · <a href="../'+file+'">Abrir archivo original</a></p>\n'
    + indent+'    <details><summary>Ver código</summary><pre tabindex="0"><code>'+excerpt+'</code></pre></details>\n'
    + indent+'  </article>';
}).join('\n');
const html = normalize(readFileSync(document,'utf8'));
const block = /        <!-- fuentes:inicio -->[\s\S]*?        <!-- fuentes:fin -->/;
assert.match(html,block);
const expected = html.replace(block,()=>indent+'<!-- fuentes:inicio -->\n'
  + indent+'<div class="sources">\n'+generated+'\n'+indent+'</div>\n'+indent+'<!-- fuentes:fin -->');

const ids = [...expected.matchAll(/\bid="([^"]+)"/g)].map(match=>match[1]);
assert.equal(new Set(ids).size,ids.length,'Identificadores duplicados.');
const links = [...expected.matchAll(/\bhref="([^"]+)"/g)].map(match=>match[1]);
for (const link of links) {
  if (link.startsWith('#')) assert(ids.includes(link.slice(1)),'Destino inexistente: '+link);
  else assert(link.startsWith('../') && paths.has(link.slice(3)),'Destino fuera de las fuentes revisadas: '+link);
}
assert.doesNotMatch(expected,/<(?:script|iframe|link|object|embed|form)\b|\bsrc="|\son[a-z]+="/i);
assert.doesNotMatch(expected.match(/<style>([\s\S]+?)<\/style>/)[1],/url\s*\(|@import/i);
assert(expected.includes('v'+version));
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--write') {
  writeFileSync(document,expected,'utf8');
  writeFileSync(manifest,pin,'utf8');
}
else {
  assert.equal(args.length,0,'Uso: node docs/verificar-arquitectura.mjs [--write]');
  assert(normalize(readFileSync(manifest,'utf8')) === pin,'Las huellas difieren. Revisa primero la versión objetivo.');
  assert(html === expected,'El apéndice difiere. Regenera con --write después de revisar las rutas.');
}
console.log('v'+version+': '+paths.size+' archivos, '+references.length+' fragmentos y '+links.length+' enlaces comprobados.');
