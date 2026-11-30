import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { all, open, one } from '../inventory.mjs';
import { restore, verifyBackup } from '../backup.mjs';

const baseline = process.argv[2];
if (!baseline) throw new Error('Indica una copia confiable de InventoryOps v1.0.0 o v1.1.0.');
const baselineFile = name => resolve(baseline,name);
const baselineImport = name => import(pathToFileURL(baselineFile(name)).href);
const manifest = JSON.parse(await readFile(baselineFile('package.json'),'utf8'));
const target = JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8')).version;
assert(['1.0.0','1.1.0'].includes(manifest.version));
const original = await baselineImport('inventory.mjs');
const { seedDemo } = await baselineImport('demo.mjs');
const { makeBackup } = await baselineImport('backup.mjs');
const directory = await mkdtemp(join(tmpdir(),'inventoryops-compat-'));
const source = join(directory,'version-1.0.sqlite');
const snapshot = join(directory,'backup-1.0.sqlite');
const recovered = join(directory,'recovered.sqlite');
const tables = ['users','products','categories','units','suppliers','warehouses','locations','orders','order_lines','operations','ledger'];
const records = db => Object.fromEntries(tables.map(table=>[table,all(db,`SELECT * FROM ${table} ORDER BY id`)]));
try {
  const old = original.open(source);
  let expected;
  try {
    const id = original.run(old,'INSERT INTO users(name,password,role) VALUES(?,?,?)','Fixture',original.credentials('Frase sintética de compatibilidad'),'admin').lastInsertRowid;
    seedDemo(old,{ id,role:'admin' });
    original.run(old,'INSERT INTO sessions(token,user,expires) VALUES(?,?,?)','sesion-sintetica',id,Date.now()+60000);
    expected = records(old);
    await makeBackup(source,snapshot);
  } finally { old.close(); }

  const live = open(source);
  try {
    assert.equal(one(live,'PRAGMA user_version').user_version,1);
    assert.equal(one(live,'SELECT COUNT(*) AS size FROM sessions').size,1);
    assert.deepEqual(records(live),expected);
  } finally { live.close(); }

  await verifyBackup(snapshot);
  await restore(snapshot,recovered);
  const copy = open(recovered);
  try {
    assert.deepEqual(records(copy),expected);
    assert.equal(one(copy,'SELECT COUNT(*) AS size FROM sessions').size,0);
  } finally { copy.close(); }
  console.log(`Compatibilidad ${manifest.version} → ${target}: ${tables.length} tablas idénticas al abrir y recuperar, esquema 1 y sesiones revocadas solo en la copia.`);
} finally {
  await rm(directory,{recursive:true,force:true});
}
