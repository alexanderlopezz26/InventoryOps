import { forecast } from '../planning.mjs';

// Ocho series reproducibles. El consumo ocurre cada tercer día y cambia de tamaño.
function demandSeries(seed) {
  let state = seed;
  return Array.from({length:182},(_,index)=>{
    state = (Math.imul(1664525,state)+1013904223) >>> 0;
    return index%3 === seed%3 ? 1000*(2+(state>>>28)%5) : 0;
  });
}

const total = values => values.reduce((sum,value)=>sum+value,0);
const metrics = [];
for (const constrained of [false,true]) {
  for (const lead of [7,14]) {
    let origins = 0, lostTraining = 0, actualShortages = 0, missed = 0;
    let averageError = 0, selectedError = 0, sba = 0;
    for (let seed=1;seed<=8;seed++) {
      const truth = demandSeries(seed);
      let stock = 0;
      const observed = truth.map((demand,index)=>{
        if (index%7 === 0) stock += constrained ? 4000 : 18000;
        const shipped = Math.min(stock,demand);
        stock -= shipped;
        return shipped;
      });
      // Test windows are disjoint within a series. Both forecasters see the same prefix
      // and are selected at the nominal lead, before the realized delay is known.
      for (let origin=84;origin<=168;origin+=14) {
        const history = observed.slice(Math.max(0,origin-90),origin);
        const comparison = forecast(history,7);
        const average = total(history.slice(-28))/28;
        const actual = total(truth.slice(origin,origin+lead));
        origins++;
        sba += Number(comparison.method === 'sba');
        lostTraining += total(truth.slice(Math.max(0,origin-90),origin))-total(history);
        averageError += Math.abs(average*lead-actual);
        selectedError += Math.abs(comparison.rate*lead-actual);
        actualShortages += Number(actual > 12000);
        missed += Number(actual > 12000 && comparison.rate*lead <= 12000);
      }
    }
    metrics.push({
      history:constrained ? 'censored' : 'unconstrained', lead, origins, sba,
      meanUnrecordedTrainingUnits:+(lostTraining/origins/1000).toFixed(2),
      averageMae:+(averageError/origins/1000).toFixed(2),
      selectedMae:+(selectedError/origins/1000).toFixed(2),
      actualShortages, missed
    });
  }
}
console.log(JSON.stringify(metrics,null,2));
