import { createServer } from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { all, one, run, open, transaction, mutate, credentials, checkPassword, key, digest, now, str, integer, InputError } from './inventory.mjs';
import { analyze, csv, historyRows, historyScope, importHeader, importProducts, stockCSV } from './reports.mjs';
import { seedDemo } from './demo.mjs';
import { login, page } from './views.mjs';
import { makeBackup, restore, verifyBackup } from './backup.mjs';

const pages = new Set(['/','/catalogo','/existencias','/movimientos','/compras','/conteos','/analisis','/planificacion','/datos','/admin']);
const destination = {
  master:'/catalogo', product:'/catalogo', move:'/movimientos', order:'/compras', receive:'/compras',
  close:'/compras', import:'/datos', user:'/admin', 'user-status':'/admin', 'user-password':'/admin'
};
const formFields = {
  master:'kind id name warehouse lead', product:'id sku name category unit supplier barcode cost minimum',
  move:'kind product location destination quantity note version', order:'supplier location due note lines',
  receive:'line quantity note order', close:'id note', import:'csv confirm',
  user:'name role password', 'user-status':'id active', 'user-password':'id password'
};
const resources = {
  '/style.css': ['text/css; charset=utf-8',readFileSync(new URL('./style.css',import.meta.url))],
  '/client.js': ['text/javascript; charset=utf-8',readFileSync(new URL('./client.js',import.meta.url))]
};
const sessionTime = 12 * 60 * 60 * 1000;
const bodyLimit = 600 * 1024;
const browserHeaders = {
  'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff', 'Referrer-Policy':'same-origin',
  'Content-Security-Policy':"default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'Cross-Origin-Resource-Policy':'same-origin', 'X-Frame-Options':'DENY'
};

function send(response, status, value, type = 'text/html; charset=utf-8', headers = {}) {
  response.writeHead(status, { ...browserHeaders, 'Content-Type':type, ...headers });
  response.end(value);
}

function redirect(response, url, cookie) {
  send(response,303,'','text/plain; charset=utf-8',{ Location:url,...(cookie ? {'Set-Cookie':cookie} : {}) });
}

function cookie(token, age) {
  return `inventory_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}`;
}

function safeEqual(left, right) {
  return typeof left === 'string' && left.length === right.length && /^[a-f0-9]+$/.test(left)
    && timingSafeEqual(Buffer.from(left),Buffer.from(right));
}

function importSignature(token, source, binding) {
  return createHmac('sha256',token).update('inventory-import-v2\n'+binding+'\n'+source).digest('hex');
}

async function payload(request) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') {
    throw new InputError('El formulario no usa un formato compatible.',415);
  }
  if (Number(request.headers['content-length']) > bodyLimit) throw new InputError('El formulario supera 600 KiB.',413);
  const chunks = [];
  let size = 0;
  // Keep the socket available for an HTTP error when the bound is reached.
  for await (const chunk of request.iterator({ destroyOnReturn:false })) {
    size += chunk.length;
    if (size > bodyLimit) {
      request.resume();
      throw new InputError('El formulario supera 600 KiB.',413);
    }
    chunks.push(chunk);
  }
  const fields = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
  const result = Object.create(null);
  for (const [name,value] of fields) {
    if (name === 'item' || name === 'qty') continue;
    if (name === 'lines') throw new InputError('Renglones incorrectos.',400);
    if (Object.hasOwn(result,name)) throw new InputError('El formulario contiene campos repetidos.',400);
    result[name] = value;
  }
  if (fields.has('item') || fields.has('qty')) {
    const items = fields.getAll('item');
    const quantities = fields.getAll('qty');
    if (items.length !== quantities.length || items.length > 100) throw new InputError('Renglones incorrectos.');
    result.lines = items.map((product,index)=>({ product,quantity:quantities[index] }));
  }
  return result;
}

function report(db,path,url) {
  if (path === '/export/stock') return ['existencias.csv',stockCSV(db)];
  if (path === '/export/template') return ['productos.csv',csv([importHeader])];
  if (path === '/export/history') return ['movimientos.csv',csv([
    ['operación','fecha_utc','tipo','sku','ubicación','delta','saldo','conteo','usuario','referencia','orden'],
    ...historyRows(db,historyScope(url.searchParams)).map(row=>[row.operation,row.at,row.action,row.sku,row.place,
      row.delta/1000,row.balance/1000,row.counted == null ? '' : row.counted/1000,row.actor,row.note,row.order_id])
  ])];
  if (path === '/export/analysis') return ['analisis.csv',csv([
    ['sku','producto','unidad','abc','días','demanda','saldo','pendiente','vencido','a_tiempo','seguridad','reorden','rotación','sugerido','riesgo','bajo','exceso','rotación_baja','sin_rotación'],
    ...analyze(db,Number(url.searchParams.get('location')) || 0).map(row=>[row.sku,row.name,row.unit,row.abc,row.days,row.demand/1000,row.stock/1000,
      row.pending/1000,row.overdue/1000,row.timely/1000,row.safety == null ? '' : row.safety/1000,row.reorder/1000,row.turnover,row.suggestion/1000,
      row.risk,row.low,row.excess,row.slow,row.stagnant])
  ])];
}

function api(db,path,url) {
  const limit = url.searchParams.has('limit') ? integer(url.searchParams.get('limit'),'Límite',1,200) : 100;
  const after = url.searchParams.has('after') ? integer(url.searchParams.get('after'),'Cursor',0,Number.MAX_SAFE_INTEGER) : 0;
  const queries = {
    '/api/v1/products':'SELECT id,sku,name,category,unit,supplier,barcode,cost,minimum FROM products WHERE id>? ORDER BY id LIMIT ?',
    '/api/v1/stock':`SELECT s.version AS id,s.product,s.location,s.balance,p.sku,u.name AS unit,w.name AS warehouse,l.name AS location_name
      FROM stock s JOIN products p ON p.id=s.product JOIN units u ON u.id=p.unit JOIN locations l ON l.id=s.location
      JOIN warehouses w ON w.id=l.warehouse WHERE s.version>? ORDER BY s.version LIMIT ?`,
    '/api/v1/movements':'SELECT id,operation,at,action,sku,product,place,location,delta,balance,prior,counted,order_id FROM history WHERE id>? ORDER BY id LIMIT ?'
  };
  if (!Object.hasOwn(queries,path)) throw new InputError('Ruta no encontrada.',404);
  const results = all(db,queries[path],after,limit+1);
  const data = results.slice(0,limit);
  return JSON.stringify({ quantityScale:1000,costScale:100,next:results.length > limit ? data.at(-1).id : null,data });
}

export function server(db) {
  const attempts = new Map();
  const attempt = request => {
    const address = request.socket.remoteAddress;
    const time = Date.now();
    const last = attempts.get(address);
    const counter = !last || time > last.until ? { count:0,until:time+60000 } : last;
    counter.count++;
    attempts.set(address,counter);
    if (counter.count > 8) throw new InputError('Demasiados intentos. Espera un minuto.',429);
    return () => attempts.delete(address);
  };
  const service = createServer({ requestTimeout:15000,headersTimeout:10000,maxHeaderSize:8192 },async (request,response) => {
    let path, user, csrf, input, action;
    try {
      const authority = '127.0.0.1:' + service.address().port;
      if (request.headers.host !== authority || !request.url.startsWith('/') || request.url.startsWith('//')) {
        throw new InputError('Usa la dirección local indicada al iniciar la aplicación.',400);
      }
      const origin = 'http://' + authority;
      const url = new URL(request.url,origin);
      if (url.origin !== origin) throw new InputError('La dirección de la solicitud no es válida.',400);
      path = url.pathname;
      if (request.method !== 'GET' && request.method !== 'POST') throw new InputError('Método no permitido.',405);
      if (request.method === 'POST' && request.headers.origin !== origin) throw new InputError('Origen del formulario inválido.',403);
      if (request.method === 'POST') input = await payload(request);
      const token = request.headers.cookie?.match(/(?:^|;\s*)inventory_session=([a-f0-9]{48})(?:;|$)/)?.[1];
      if (token) {
        user = one(db,`SELECT u.id,u.name,u.role FROM sessions s JOIN users u ON u.id=s.user
          WHERE s.token=? AND s.expires>? AND u.active=1`,digest(token),Date.now());
        if (user) csrf = createHmac('sha256',token).update('inventory-forms').digest('hex');
      }
      if (request.method === 'GET') {
        if (Object.hasOwn(resources,path)) {
          const [type,asset] = resources[path];
          return send(response,200,asset,type);
        }
        if (!user) {
          if (path.startsWith('/api/')) throw new InputError('Se requiere una sesión.',401);
          return send(response,200,login(!one(db,'SELECT 1 FROM users LIMIT 1')));
        }
        if (path.startsWith('/api/')) return send(response,200,api(db,path,url),'application/json; charset=utf-8');
        if (path === '/admin' && user.role !== 'admin') throw new InputError('Solo un administrador puede abrir esta página.',403);
        const exported = report(db,path,url);
        if (exported) return send(response,200,exported[1],'text/csv; charset=utf-8',{'Content-Disposition':`attachment; filename="${exported[0]}"`});
        if (pages.has(path)) return send(response,200,page(db,user,url,csrf));
        throw new InputError('Página no encontrada.',404);
      }
      if (path === '/setup' || path === '/login') {
        const clearAttempts = attempt(request);
        const name = str(input.name,'Usuario',64);
        let id;
        if (path === '/setup') {
          const password = credentials(input.password);
          id = transaction(db,() => {
            if (one(db,'SELECT 1 FROM users LIMIT 1')) throw new InputError('El espacio ya fue configurado. Inicia sesión.',409);
            const id = run(db,"INSERT INTO users(name,password,role) VALUES(?,?,'admin')",name,password).lastInsertRowid;
            run(db,"INSERT INTO operations(request,actor,action,at,note,fingerprint) VALUES(?,?,'setup',?,'','')",key(),id,now());
            if (input.demo === '1') seedDemo(db,{ id,role:'admin' });
            return id;
          });
        } else {
          const account = one(db,'SELECT * FROM users WHERE name=?',name);
          if (!checkPassword(input.password,account?.password) || !account.active) throw new InputError('Usuario o contraseña incorrectos.',401);
          id = account.id;
        }
        clearAttempts();
        const newToken = key();
        transaction(db,() => {
          run(db,'DELETE FROM sessions WHERE expires<=? OR token=?',Date.now(),token ? digest(token) : '');
          run(db,'INSERT INTO sessions(token,user,expires) VALUES(?,?,?)',digest(newToken),id,Date.now()+sessionTime);
        });
        return redirect(response,'/',cookie(newToken,sessionTime/1000));
      }
      if (!user || !safeEqual(input.csrf,csrf)) throw new InputError('La sesión del formulario venció. Recarga la página e inicia sesión si es necesario.',403);
      delete input.csrf;
      if (path === '/logout') {
        run(db,'DELETE FROM sessions WHERE token=?',digest(token));
        return redirect(response,'/',cookie('',0));
      }
      action = path.slice(1);
      if (!Object.hasOwn(destination,action)) throw new InputError('Página no encontrada.',404);
      const permitted = new Set(['request',...formFields[action].split(' ')]);
      input = Object.fromEntries(Object.entries(input).filter(([field])=>permitted.has(field)));
      let result;
      if (action === 'import') {
        if (user.role !== 'admin') throw new InputError('Solo un administrador puede importar productos.',403);
        if (!input.csv || Buffer.byteLength(input.csv) > 175000) throw new InputError('Carga un CSV de hasta 175 KB.');
        if (!input.confirm) {
          const preview = importProducts(db,input.csv);
          const binding = digest(JSON.stringify(preview.rows));
          const confirm = binding+importSignature(token,input.csv,binding);
          return send(response,200,page(db,user,new URL('/datos',origin),csrf,{ preview,confirm,source:input.csv }));
        }
        const binding = input.confirm.slice(0,64);
        if (!safeEqual(input.confirm,binding+importSignature(token,input.csv,binding))) {
          throw new InputError('El archivo o su confirmación cambió. Vuelve a validarlo.',409);
        }
        result = transaction(db,()=>{
          const preview = importProducts(db,input.csv);
          const current = digest(JSON.stringify(preview.rows));
          return mutate(db,user,action,{
            ...input, rows:preview.rows, errors:binding === current ? preview.errors : ['El catálogo cambió.']
          });
        });
      } else result = mutate(db,user,action,input);
      if (['user-password','user-status'].includes(action) && user.id === result.id) return redirect(response,'/',cookie('',0));
      let target = action === 'move' && input.kind === 'count' ? '/conteos' : destination[action];
      const query = new URLSearchParams({ guardado:'1' });
      if (action === 'order') query.set('orden',result.id);
      if (action === 'close' || action === 'receive') {
        const order = action === 'close' ? result.id : one(db,'SELECT order_id FROM order_lines WHERE id=?',result.id).order_id;
        query.set('orden',order);
      }
      if (target === '/conteos') {
        query.set('product',input.product);
        query.set('location',input.location);
      }
      return redirect(response,target+'?'+query);
    } catch (error) {
      const constraint = (error.errcode & 255) === 19;
      const busy = (error.errcode & 255) === 5;
      const status = error instanceof InputError ? error.status : constraint ? 409 : busy ? 503 : 500;
      const message = error instanceof InputError ? error.message :
        constraint ? 'El registro coincide con uno existente o no cumple una regla de integridad.' :
        busy ? 'La base de datos está ocupada. Vuelve a intentar.' : 'Ocurrió un error interno. Vuelve a intentar.';
      if (status === 500) console.error('Error interno de aplicación.',error.code ?? error.name);
      if (path?.startsWith('/api/')) return send(response,status,JSON.stringify({ error:message }),'application/json; charset=utf-8');
      if (path === '/login' || path === '/setup') return send(response,status,login(!one(db,'SELECT 1 FROM users LIMIT 1'),message));
      if (user && action && Object.hasOwn(destination,action) && status !== 403 && status !== 500) {
        delete input.password;
        const back = action === 'move' && input.kind === 'count' ? '/conteos' : destination[action];
        return send(response,status,page(db,user,new URL(back,'http://127.0.0.1'),csrf,{
          error:message,status,action,values:input,order:input.order ?? input.id
        }));
      }
      return send(response,status,message,'text/plain; charset=utf-8');
    }
  });
  return service;
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const usage = 'Uso: node app.mjs [backup <archivo> | verify-backup <respaldo> | restore <respaldo> <archivo-nuevo>]';
  const dbFile = resolve(process.env.INVENTORY_DB || 'data/inventory.sqlite');
  if (command === 'backup' && args.length === 1) {
    await makeBackup(dbFile,args[0]);
    console.log('Respaldo y huella creados.');
  } else if (command === 'verify-backup' && args.length === 1) {
    await verifyBackup(args[0]);
    console.log('Respaldo verificado. La huella y las comprobaciones de inventario coinciden.');
  } else if (command === 'restore' && args.length === 2) {
    await restore(args[0],args[1]);
    console.log('Recuperación verificada en el nuevo archivo.');
  } else if (command === undefined) {
    const port = integer(process.env.INVENTORY_PORT || '4310','Puerto',1,65535);
    const db = open(dbFile);
    const service = server(db);
    service.on('error',error=> {
      console.error(error.code === 'EADDRINUSE' ? 'El puerto está ocupado. Configura INVENTORY_PORT.' : 'No se pudo iniciar el servidor local.');
      db.close();
      process.exitCode = 1;
    });
    service.listen(port,'127.0.0.1',()=>console.log(`InventoryOps → http://127.0.0.1:${port}`));
  } else if (command === '--help' && args.length === 0) console.log(usage);
  else throw new InputError(usage);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error=>{
    console.error(error instanceof InputError ? error.message : `La operación no pudo completarse (${error.code ?? error.message}).`);
    process.exitCode = 1;
  });
}
