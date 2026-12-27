import { day, key, mutate, now, offset } from './inventory.mjs';

export function seedDemo(db, actor) {
  const start = offset(now(), -95).toISOString();
  const save = (action, input, at = start) => mutate(db, actor, action, { ...input, request: key() }, at).id;
  const master = (kind, name, inputs = {}) => save('master', { kind, name, ...inputs });
  const categories = ['Empaque','Protección','Mantenimiento'].map(name => master('categories',name));
  const units = ['pieza','rollo','kg'].map(name => master('units',name));
  const supplier = master('suppliers','Suministros Horizonte', {
    lead: 7, lead_std_days: '1.2', currency: 'MXN', order_days: '1,2,3,4,5', delivery_days: '1,2,3,4,5', payment_terms: '30 días neto'
  });
  const warehouse = master('warehouses','Almacén central');
  const location = master('locations','A-01', { warehouse, zone: 'Z1', aisle: 'P1', rack: 'R1', position: 'N1', location_type: 'picking', capacity: '1500' });
  const overflow = master('locations','B-02', { warehouse, zone: 'Z2', aisle: 'P2', rack: 'R3', position: 'N2', location_type: 'storage', capacity: '3000' });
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

  // v2 Operational Demo Data: secondary supplier, multi-supplier pricing/MOQ, FEFO lot SKU, serial SKU, cycle policies & pick order.
  const supplierAlt = master('suppliers', 'Distribuidora Andina', {
    lead: 5, lead_std_days: '2.0', currency: 'USD', order_days: '1,3,5', delivery_days: '2,4', payment_terms: '15 días'
  });
  save('supplier-product', { supplier_id: supplier, product_id: products[0], supplier_sku: 'HOR-CAJ-M', unit_price: '24.00', currency: 'MXN', moq: '20', pack_multiple: '10', lead_days: '7', lead_std_days: '1.0', preferred: '1' });
  save('supplier-product', { supplier_id: supplierAlt, product_id: products[0], supplier_sku: 'AND-BOX-24', unit_price: '22.50', currency: 'MXN', moq: '50', pack_multiple: '25', lead_days: '5', lead_std_days: '2.0', preferred: '0' });
  save('supplier-product', { supplier_id: supplier, product_id: products[2], supplier_sku: 'HOR-GUA-01', unit_price: '75.00', currency: 'MXN', moq: '12', pack_multiple: '6', lead_days: '7', lead_std_days: '1.2', preferred: '1' });
  save('supplier-product', { supplier_id: supplierAlt, product_id: products[2], supplier_sku: 'AND-GLV-9', unit_price: '79.00', currency: 'MXN', moq: '6', pack_multiple: '6', lead_days: '4', lead_std_days: '0.8', preferred: '0' });

  const lotSku = save('product', {
    sku: 'LOT-001', name: 'Sellador técnico industrial (lote FEFO)', category: categories[2], unit: units[0],
    supplier, cost: '95.00', minimum: '12', barcode: '07500000001062',
    tracking_mode: 'lot', allocation_policy: 'FEFO', shelf_life_days: '90', priority: 'high', service_level: '0.98'
  });
  save('move', {
    kind: 'in', product: lotSku, location, quantity: '15', note: 'Ingreso lote próximo a vencer',
    lot_code: 'LOTE-26A', mfg_date: day(offset(now(), -75)), expiry_date: day(offset(now(), 14))
  }, offset(now(), -20).toISOString());
  save('move', {
    kind: 'in', product: lotSku, location, quantity: '24', note: 'Ingreso lote reciente',
    lot_code: 'LOTE-26B', mfg_date: day(offset(now(), -10)), expiry_date: day(offset(now(), 80))
  }, offset(now(), -5).toISOString());

  const serialSku = save('product', {
    sku: 'SER-001', name: 'Lector portátil HID (serializado)', category: categories[1], unit: units[0],
    supplier: supplierAlt, cost: '680.00', minimum: '2', barcode: '07500000001079',
    tracking_mode: 'serial', allocation_policy: 'FIFO', priority: 'critical', service_level: '0.98'
  });
  save('move', {
    kind: 'in', product: serialSku, location, quantity: '3', note: 'Alta equipos serializados',
    serial_codes: 'SN-HID-001,SN-HID-002,SN-HID-003', mfg_date: day(offset(now(), -30))
  }, offset(now(), -15).toISOString());

  save('cycle-policy', { name: 'Clase A quincenal', scope_type: 'abc', scope_value: 'A', frequency_days: '14' }, now());
  save('cycle-policy', { name: 'Clase B mensual', scope_type: 'abc', scope_value: 'B', frequency_days: '30' }, now());
  save('pick-create', {
    reference: 'PK-DEMO-01', location, priority: 'high', note: 'Pedido de preparación de ejemplo',
    lines: [{ product: products[0], quantity: '10' }, { product: lotSku, quantity: '5' }]
  }, now());
}
