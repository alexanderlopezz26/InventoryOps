import { decimal, InputError } from './inventory.mjs';
import { loadPlan } from './planning.mjs';

export const portfolioLimit = 12;

// Las cantidades están en milésimas y los costos unitarios en centavos.
// Redondear cada renglón hacia arriba evita subestimar el presupuesto.
export const lineCost = (quantity, unitCost) => (BigInt(quantity) * BigInt(unitCost) + 999n) / 1000n;

export function compareBudget(candidates, budget) {
  if (candidates.length > portfolioLimit) throw new RangeError('Demasiadas propuestas para comparar.');
  const ordered = [...candidates].sort((a,b)=>
    Number(b.atRisk)-Number(a.atRisk) || (a.shortage ?? '9999').localeCompare(b.shortage ?? '9999') || a.id-b.id);
  const empty = () => ({ ids:[], cost:0n, risks:0 });
  const include = (result, item) => ({
    ids:[...result.ids,item.id], cost:result.cost+item.cost, risks:result.risks+Number(item.atRisk)
  });
  let simple = empty();
  for (const item of ordered) {
    if (simple.cost+item.cost <= budget) simple = include(simple,item);
  }

  let exact = empty();
  const better = current => current.risks > exact.risks ||
    (current.risks === exact.risks && (current.ids.length > exact.ids.length ||
      (current.ids.length === exact.ids.length && current.cost < exact.cost)));
  // Cada rama incluye o descarta una propuesta completa. Los costos positivos
  // permiten podar combinaciones que ya exceden el presupuesto.
  function visit(index, current) {
    if (better(current)) exact = current;
    for (let next=index;next<ordered.length;next++) {
      const item = ordered[next];
      if (current.cost+item.cost <= budget) visit(next+1,include(current,item));
    }
  }
  visit(0,empty());
  return { simple, exact };
}

export function loadPortfolio(db, query, products, locations, date = new Date()) {
  const ids = query.getAll('sku');
  if (ids.length < 2 || ids.length > portfolioLimit || new Set(ids).size !== ids.length ||
      ids.some(id=>!products.some(([candidate])=>String(candidate) === id))) {
    throw new InputError(`Selecciona de 2 a ${portfolioLimit} productos distintos del catálogo.`);
  }
  const location = locations.find(([id])=>String(id) === query.get('location'))?.[0];
  if (location === undefined) throw new InputError('Selecciona una ubicación registrada.');
  const budgets = ['A','B'].map(name=>BigInt(decimal(query.get('budget'+name),'Presupuesto '+name,2,true)));
  const assumptions = new URLSearchParams();
  if (query.has('demand')) assumptions.set('demand',query.get('demand'));

  // Una sola instantánea mantiene coherentes los saldos, costos y recepciones de todos los SKU.
  db.exec('SAVEPOINT portfolio_read');
  let rows;
  try {
    rows = ids.map(id=>{
      const plan = loadPlan(db,Number(id),location,assumptions,date);
      const { item, suggestion, shortage, shortageBeforeArrival, rate, due } = plan;
      const cost = suggestion > 0 && item.unitCost > 0 ? lineCost(suggestion,item.unitCost) : null;
      return {
        id:item.id, sku:item.sku, unit:item.unit, lead:item.lead, leadEstimated:item.leadEstimated,
        quantity:suggestion, cost, shortage, atRisk:shortageBeforeArrival, rate, due,
        arrivalStock:plan.timeline[item.lead].opening
      };
    });
  } finally {
    db.exec('RELEASE portfolio_read');
  }
  const candidates = rows.filter(row=>row.cost !== null);
  return { rows, scenarios:budgets.map(budget=>({budget,...compareBudget(candidates,budget)})) };
}
