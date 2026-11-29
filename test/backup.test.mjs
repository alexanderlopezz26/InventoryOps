import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { backup } from 'node:sqlite';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, run, now, digest, balance } from '../inventory.mjs';
import { seedDemo } from '../demo.mjs';
import { makeBackup, restore } from '../backup.mjs';

test('backup CLI checks a snapshot without changing it and catches an incomplete transfer',async t=>{
  const directory = await mkdtemp(join(tmpdir(),'inventoryops-backup-test-'));
  const source = join(directory,'source.sqlite');
  const valid = join(directory,'valid.sqlite');
  const inconsistent = join(directory,'inconsistent.sqlite');
  const db = open(source);
  t.after(async()=>{
    db.close();
    await rm(directory,{recursive:true,force:true});
  });
  run(db,"INSERT INTO users(name,password,role) VALUES('Fixture','unused','admin')");
  seedDemo(db,{ id:1,role:'admin' });
  await makeBackup(source,valid);
  const bytes = await readFile(valid);
  const before = await readdir(directory);
  const cli = file => spawnSync(process.execPath,['--disable-warning=ExperimentalWarning','app.mjs','verify-backup',file],{encoding:'utf8'});
  const success = cli(valid);
  assert.equal(success.status,0,success.stderr);
  assert.match(success.stdout,/Respaldo verificado/);
  assert.deepEqual(await readdir(directory),before);
  assert.deepEqual(await readFile(valid),bytes);

  // Simulate a damaged historical entry whose individual balance still adds up.
  const op = run(db,"INSERT INTO operations(request,actor,action,at,note,entity,fingerprint) VALUES('fixture-incomplete',1,'transfer',?,'fixture',1,'')",now()).lastInsertRowid;
  run(db,'INSERT INTO ledger(operation,product,location,delta,balance) VALUES(?,1,1,-1000,?)',
    op,balance(db,1,1).balance-1000);
  await backup(db,inconsistent);
  await writeFile(inconsistent+'.sha256',digest(await readFile(inconsistent))+'\n');
  const failure = cli(inconsistent);
  assert.equal(failure.status,1);
  assert.match(failure.stderr,/integridad o conciliación/);
  const target = join(directory,'rejected.sqlite');
  await assert.rejects(restore(inconsistent,target),/integridad o conciliación/);
  assert(!(await readdir(directory)).includes('rejected.sqlite'));
});
