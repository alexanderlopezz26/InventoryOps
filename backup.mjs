import { backup, DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { constants, copyFile, lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { all, one } from './inventory.mjs';

async function sha256(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

function readOnly(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA busy_timeout=5000');
  return db;
}

export function validate(db) {
  const version = one(db,'PRAGMA user_version').user_version;
  if ((version !== 1 && version !== 2) ||
      one(db,'PRAGMA integrity_check').integrity_check !== 'ok' ||
      all(db,'PRAGMA foreign_key_check').length ||
      one(db,`SELECT 1 FROM (
        SELECT balance, SUM(delta) OVER (PARTITION BY product,location ORDER BY id) AS calculated FROM ledger
      ) WHERE balance<>calculated LIMIT 1`) ||
      one(db,`SELECT 1 FROM order_lines ol LEFT JOIN ledger l ON l.order_line=ol.id
        GROUP BY ol.id HAVING ol.received<>COALESCE(SUM(l.delta),0) LIMIT 1`) ||
      one(db,`SELECT 1 FROM operations o LEFT JOIN ledger l ON l.operation=o.id
        WHERE o.action='transfer' GROUP BY o.id
        HAVING COUNT(l.id)<>2 OR SUM(l.delta)<>0 OR MIN(l.delta)>=0 OR COUNT(DISTINCT l.product)<>1
          OR COUNT(DISTINCT l.location)<>2 LIMIT 1`)) {
    throw new Error('La base no pasó las verificaciones de esquema, integridad o conciliación.');
  }
  if (version === 2) {
    if (one(db,`SELECT 1 FROM (
          SELECT balance, SUM(delta) OVER (PARTITION BY product,location,lot_id ORDER BY id) AS calculated FROM lot_ledger
        ) WHERE balance<>calculated LIMIT 1`) ||
        one(db,`SELECT 1 FROM lot_stock_current lsc
          LEFT JOIN (
            SELECT ll.product, ll.location, ll.lot_id, ll.balance, ll.id
            FROM lot_ledger ll
            JOIN (SELECT MAX(id) AS id FROM lot_ledger GROUP BY product,location,lot_id) latest ON latest.id=ll.id
          ) ref ON ref.product=lsc.product AND ref.location=lsc.location AND ref.lot_id=lsc.lot_id
          WHERE ref.id IS NULL OR lsc.balance<>ref.balance OR lsc.version<>ref.id LIMIT 1`) ||
        one(db,`SELECT 1 FROM (
          SELECT product, location, SUM(balance) AS lot_total FROM lot_stock_current GROUP BY product,location
        ) lt LEFT JOIN stock_current sc ON sc.product=lt.product AND sc.location=lt.location
        WHERE lt.lot_total > COALESCE(sc.balance, 0) LIMIT 1`)) {
      throw new Error('La base no pasó las verificaciones de esquema, integridad o conciliación de lotes.');
    }
  }
}

export async function makeBackup(source, destination) {
  const temp = await mkdtemp(join(tmpdir(),'inventoryops-backup-'));
  const snapshot = join(temp,'snapshot.sqlite');
  const target = resolve(destination);
  let copied = false;
  try {
    const db = readOnly(source);
    try { await backup(db,snapshot); } finally { db.close(); }
    const check = readOnly(snapshot);
    try { validate(check); } finally { check.close(); }
    await copyFile(snapshot,target,constants.COPYFILE_EXCL);
    copied = true;
    await writeFile(target+'.sha256', await sha256(snapshot) + '\n', { flag:'wx', mode:0o600 });
  } catch (error) {
    if (copied) await rm(target,{force:true});
    throw error;
  } finally {
    await rm(temp,{recursive:true,force:true});
  }
}

async function withVerifiedBackup(source, work) {
  const temp = await mkdtemp(join(tmpdir(),'inventoryops-verify-'));
  try {
    const expected = (await readFile(source+'.sha256','utf8')).trim();
    const snapshot = join(temp,'snapshot.sqlite');
    await copyFile(source,snapshot,constants.COPYFILE_EXCL);
    if (!/^[a-f0-9]{64}$/.test(expected) || await sha256(snapshot) !== expected) throw new Error('La huella del respaldo no coincide.');
    const check = readOnly(snapshot);
    try { validate(check); } finally { check.close(); }
    if (work) await work(snapshot);
  } finally {
    await rm(temp,{recursive:true,force:true});
  }
}

export async function verifyBackup(source) {
  await withVerifiedBackup(source);
}

export async function restore(source, destination) {
  const target = resolve(destination);
  await withVerifiedBackup(source, async snapshot=>{
    for (const suffix of ['-wal','-shm','-journal']) {
      try {
        await lstat(target+suffix);
        throw new Error('Ya existen archivos auxiliares para el destino.');
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    // Publish a closed, self-contained snapshot with sessions revoked.
    const reopened = new DatabaseSync(snapshot);
    try {
      reopened.exec('PRAGMA trusted_schema=OFF; PRAGMA journal_mode=DELETE; DELETE FROM sessions');
    } finally { reopened.close(); }
    await copyFile(snapshot,target,constants.COPYFILE_EXCL);
  });
}
