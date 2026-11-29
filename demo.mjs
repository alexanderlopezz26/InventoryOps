import { key, mutate, now, offset } from './inventory.mjs';

export function seedDemo(db, actor) {
  const start = offset(now(), -95).toISOString();
  const save = (action, input, at = start) => mutate(db, actor, action, { ...input, request: key() }, at).id;
  const master = (kind, name, inputs = {}) => save('master', { kind, name, ...inputs });
  const categories = ['Empaque','Protección','Mantenimiento'].map(name => master('categories',name));
  const units = ['pieza','rollo','kg'].map(name => master('units',name));
  const supplier = master('suppliers','Suministros Horizonte', { lead: 7 });
  const warehouse = master('warehouses','Almacén central');
  const location = master('locations','A-01', { warehouse });
  const overflow = master('locations','B-02', { warehouse });
  const examples = [
    ['EMP-001','Caja corrugada mediana',0,0,24,35,240,5],
    ['EMP-002','Cinta de embalaje transparente',0,1,38,15,230,3],
    ['PRO-001','Guantes de protección',1,0,75,24,76,4],
    ['PRO-002','Gafas de seguridad',1,0,105,8,64,1],
    ['MAN-001','Absorbente industrial',2,2,32,8,98,2],
    ['MAN-002','Kit de limpieza técnica',2,0,130,12,30,0]
  ];
  const products = [];
  for (const [index,[sku,name,cat,unit,cost,minimum,opening,frequency]] of examples.entries()) {
    const product = save('product',{ sku,name,category:categories[cat],unit:units[unit],supplier,cost,minimum,barcode:String(7500000001000 + index) });
    products.push(product);
    const move = (kind, quantity, date, note, destination) =>
      save('move',{ kind,product,location,quantity,note,destination }, date);
    move('in',opening,start,'Saldo inicial de demostración');
    for (let i=84;i>=1;i--) {
      if (frequency && i % 3 === 0) move('out',frequency * (1 + (i % 4 === 0 ? 1 : 0)),offset(now(),-i).toISOString(),'Salida sintética');
      if (index < 3 && i % 28 === 0) move('in',35,offset(now(),-i).toISOString(),'Recepción de demostración');
    }
    if (index === 1) move('transfer',20,now(),'Reubicación de demostración',overflow);
  }
  save('order',{ supplier,location,lines:[{product:products[2],quantity:'36'},{product:products[5],quantity:'12'}],
    note:'Pedido sintético' },now());
}
