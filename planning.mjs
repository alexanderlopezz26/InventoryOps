import { all, day, decimal, integer, offset, one } from './inventory.mjs';
import { analyze } from './reports.mjs';

const trainingDays = 28;
const minimumOrigins = 8;
const alpha = .1;
const sum = values => values.reduce((total,value)=>total+value,0);
const mean = values => values.length ? sum(values)/values.length : 0;

function averageRate(history) {
  return mean(history.slice(-trainingDays));
}

export function intermittentRate(history) {
  // Suaviza por separado el tamaño de las salidas y los días entre ellas.
  let size = 0, interval = 0, previous = -1, events = 0;
  for (const [index,demand] of history.entries()) {
    if (demand === 0) continue;
    if (events === 0) {
      size = demand;
      interval = index+1;
    } else {
      size += alpha*(demand-size);
      interval += alpha*(index-previous-interval);
    }
    previous = index;
    events++;
  }
  return events < 3 ? null : (1-alpha/2)*size/interval;
}

export function forecast(history, horizon) {
  const recent = history.slice(-trainingDays);
  const activeDays = recent.filter(value=>value>0).length;
  const baseline = averageRate(history);
  const alternative = activeDays > 0 && activeDays <= recent.length/2 ? intermittentRate(history) : null;
  const errors = { average:[], paired:[], sba:[] };
  const last = history.length-horizon;
  // Prefix sums make rolling-origin moving average and horizon actuals O(1) per step.
  const prefix = new Float64Array(history.length + 1);
  for (let i = 0; i < history.length; i++) prefix[i + 1] = prefix[i] + history[i];
  const startOrigin = Math.max(trainingDays, last - 27);
  // Precompute incremental Croston-SBA state up to startOrigin - 1.
  let sbaSize = 0, sbaInterval = 0, sbaPrev = -1, sbaEvents = 0;
  const stepSba = index => {
    const demand = history[index];
    if (demand === 0) return;
    if (sbaEvents === 0) {
      sbaSize = demand;
      sbaInterval = index + 1;
    } else {
      sbaSize += alpha * (demand - sbaSize);
      sbaInterval += alpha * (index - sbaPrev - sbaInterval);
    }
    sbaPrev = index;
    sbaEvents++;
  };
  for (let i = 0; i < startOrigin && i < history.length; i++) stepSba(i);
  // 'origin' is the first day evaluated. Training ends on the previous day.
  for (let origin = startOrigin; origin <= last; origin++) {
    if (origin > startOrigin) stepSba(origin - 1);
    const avgRate = (prefix[origin] - prefix[Math.max(0, origin - trainingDays)]) / Math.min(origin, trainingDays);
    const actual = prefix[origin + horizon] - prefix[origin];
    const error = avgRate * horizon - actual;
    errors.average.push(error);
    const sba = sbaEvents < 3 ? null : (1 - alpha / 2) * sbaSize / sbaInterval;
    if (sba !== null) {
      errors.paired.push(error);
      errors.sba.push(sba * horizon - actual);
    }
  }
  const score = entries => entries.length >= minimumOrigins
    ? { mae:mean(entries.map(Math.abs)), bias:mean(entries) } : null;
  const alternativeScore = alternative === null ? null : score(errors.sba);
  const origins = alternativeScore ? errors.paired : errors.average;
  const scores = { average:score(origins), sba:alternativeScore };
  const method = scores.sba && scores.average && scores.sba.mae < scores.average.mae ? 'sba' : 'average';
  return {
    method, rate:method === 'sba' ? alternative : baseline,
    days:history.length, activeDays, origins:origins.length, horizon, ...scores
  };
}

export function scenario(query, defaultLead) {
  const checked = (name,label,defaultValue,min,max) => integer(query.get(name) || defaultValue,label,min,max);
  return {
    lead:checked('lead','Plazo',defaultLead,1,365),
    coverage:checked('coverage','Cobertura después de la entrega',14,1,60),
    percent:checked('demand','Demanda relativa',100,0,300),
    capacity:query.get('capacity') ? decimal(query.get('capacity'),'Capacidad de este producto',3,true) : null
  };
}

function arrivalExposure(timeline, lead, date, sufficient) {
  const beforeArrival = timeline.slice(0,lead);
  const firstShortage = sufficient ? beforeArrival.find(row=>row.close < -1e-6)?.date ?? null : null;
  return {
    due:day(offset(date,lead)), firstShortage,
    peakDeficit:sufficient ? Math.max(0,...beforeArrival.map(row=>-row.close)) : null
  };
}

export function projectPlan({ history, stock, minimum, orders }, assumptions, date, delay = null) {
  const { lead,coverage,percent,capacity } = assumptions;
  const comparison = forecast(history,lead);
  const sufficient = history.length >= trainingDays;
  const rate = sufficient ? comparison.rate*percent/100 : null;
  const daily = rate ?? 0;
  const recent = history.slice(-trainingDays);
  const average = mean(recent);
  // El margen supone consumo diario independiente y un plazo fijo.
  const deviation = sufficient ? Math.sqrt(sum(recent.map(value=>(value-average)**2))/(recent.length-1)) : 0;
  const safety = sufficient ? Math.ceil(1.645*deviation*percent/100*Math.sqrt(lead)) : null;
  const reorder = Math.max(minimum,Math.ceil(daily*lead+(safety ?? 0)));
  const target = Math.max(reorder,Math.ceil(daily*(lead+coverage)+(safety ?? 0)));
  const from = day(date);
  const due = day(offset(date,lead));
  const byDay = new Map();
  let overdue = 0, timely = 0;
  for (const order of orders) {
    if (order.due < from) {
      overdue += order.quantity;
      continue;
    }
    byDay.set(order.due,(byDay.get(order.due) ?? 0)+order.quantity);
    if (order.due <= due) timely += order.quantity;
  }
  const timeline = [];
  let close = stock;
  const projectionDays = Math.max(21,lead+coverage);
  for (let i=0;i<Math.max(projectionDays,lead+(delay ?? 0));i++) {
    const dateKey = day(offset(date,i));
    const incoming = byDay.get(dateKey) ?? 0;
    const opening = close+incoming;
    close = opening-daily;
    timeline.push({ date:dateKey,incoming,opening,close });
  }
  // El escenario de demora amplía la lectura, sin alterar el horizonte de la propuesta nominal.
  const nominal = timeline.slice(0,projectionDays);
  const shortage = sufficient ? nominal.find(row=>row.close < -1e-6)?.date ?? null : null;
  const position = stock+timely;
  const belowReorder = position <= reorder;
  const shortageBeforeArrival = shortage !== null && shortage < due;
  const requested = belowReorder || shortageBeforeArrival ? Math.max(0,target-position) : 0;
  const space = capacity === null ? requested : Math.max(0,Math.floor(capacity-Math.max(0,timeline[lead].opening)+1e-6));
  const suggestion = Math.min(space,requested);
  const aboveCapacity = capacity === null ? null : nominal.find(row=>
    row.opening+(row.date >= due ? suggestion : 0) > capacity+1e-6)?.date ?? null;
  return {
    comparison, rate, safety, reorder, target, stock, position, timely, overdue, due, shortage,
    requested, suggestion, belowReorder, shortageBeforeArrival, aboveCapacity, timeline:nominal, assumptions,
    ...(delay === null ? {} : { sensitivity:[
      arrivalExposure(timeline,lead,date,sufficient),arrivalExposure(timeline,lead+delay,date,sufficient)
    ] })
  };
}

export function loadPlan(db, product, location, query, date = new Date()) {
  const item = analyze(db,location,date,product)[0];
  if (!item) return null;
  const first = one(db,`SELECT MIN(o.at) AS at
    FROM ledger l JOIN operations o ON o.id=l.operation WHERE l.product=? AND (?=0 OR l.location=?)`,
  product,location,location).at?.slice(0,10);
  const history = item.daily.filter(row=>first && row.date>=first).map(row=>row.quantity);
  const orders = all(db,`SELECT o.due,SUM(l.quantity-l.received) AS quantity
    FROM order_lines l JOIN orders o ON o.id=l.order_id
    WHERE l.product=? AND o.closed=0 AND l.received<l.quantity AND (?=0 OR o.location=?)
    GROUP BY o.due ORDER BY o.due`,product,location,location);
  const delay = query.get('delay') ? integer(query.get('delay'),'Demora adicional',1,30) : null;
  return { item, ...projectPlan({ history,stock:item.stock,minimum:item.minimum,orders },scenario(query,item.lead),date,delay) };
}
