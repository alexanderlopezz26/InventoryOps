import test from 'node:test';
import assert from 'node:assert/strict';
import { forecast, intermittentRate, projectPlan, scenario, loadPlan } from '../planning.mjs';
import { open, run, mutate, key } from '../inventory.mjs';

test('rolling forecasts train on the prefix and score the next complete horizon',()=>{
  // The eight forecasts before the first eight zero days are 1000 × (28−k)/28 for k=0..7.
  const history = [...Array(28).fill(1000),...Array(8).fill(0)];
  const score = forecast(history,1);
  assert.equal(score.origins,8);
  assert.equal(score.method,'average');
  assert(Math.abs(score.average.mae-875)<1e-9);
  assert(Math.abs(score.average.bias-875)<1e-9);
  assert.equal(forecast(history,365).average,null);
});

test('SBA estimates periodic intermittent demand and competes on the same origins',()=>{
  const history = Array.from({ length:90 },(_,index)=>(index+1)%3 === 0 ? 5000 : 0);
  assert.equal(intermittentRate([5000,0,5000]),null);
  assert.equal(intermittentRate(history),.95*5000/3);
  const result = forecast(history,1);
  assert.equal(result.method,'sba');
  assert.equal(result.origins,28);
  assert(result.sba.mae < result.average.mae);
  assert.equal(forecast([...history,...Array(28).fill(0)],1).method,'average');
});

test('daily projection distinguishes dates of shortages, overdue supply and available capacity',()=>{
  const date = new Date('2026-01-01T12:00:00Z');
  const orders = [{due:'2025-12-30',quantity:18000},{due:'2026-01-03',quantity:2000},{due:'2026-01-09',quantity:100000}];
  const inputs = { history:Array(28).fill(2000),stock:5000,minimum:6000,orders };
  const baseline = { lead:7,coverage:14,percent:100,capacity:null };
  const plan = projectPlan(inputs,baseline,date);
  assert.deepEqual([plan.shortage,plan.due,plan.reorder,plan.target,plan.position,plan.overdue,plan.suggestion],
    ['2026-01-04','2026-01-08',14000,42000,7000,18000,35000]);
  assert.equal(plan.timeline[2].incoming,2000);
  assert.equal(plan.timeline[8].incoming,100000);
  const capped = projectPlan(inputs,{...baseline,capacity:10000},date);
  assert.equal(capped.suggestion,10000);
  assert.equal(capped.aboveCapacity,'2026-01-09');
  assert.equal(projectPlan(inputs,{...baseline,percent:150},date).rate,3000);
  const full = projectPlan({ ...inputs, stock:30000,orders:[],minimum:50000 },{...baseline,capacity:20000},date);
  assert.equal(full.suggestion,4000);
  assert.equal(full.aboveCapacity,'2026-01-01');
});

test('stationary variation has known safety stock and insufficient data falls back to minimum',()=>{
  const assumptions = scenario(new URLSearchParams('lead=4&coverage=2&capacity=4%2C125'),7);
  const date = new Date('2026-01-01T12:00:00Z');
  assert.deepEqual(assumptions,{lead:4,coverage:2,percent:100,capacity:4125});
  const history = Array.from({length:28},(_,i)=>i%2 ? 3000 : 1000);
  const plan = projectPlan({history,stock:0,minimum:4500,orders:[]},assumptions,date);
  assert.equal(plan.safety,Math.ceil(1.645*Math.sqrt(28/27)*1000*2));
  const short = projectPlan({history:history.slice(0,10),stock:500,minimum:4500,orders:[]},assumptions,date);
  assert.deepEqual([short.rate,short.safety,short.shortage,short.suggestion],[null,null,null,3625]);
  for (const query of ['lead=366','lead=-1','coverage=0','demand=301','capacity=-3','capacity=NaN']) {
    assert.throws(()=>scenario(new URLSearchParams(query),7));
  }
});

test('delay extends exposure without changing the nominal purchase or blaming arrival-day demand',()=>{
  const date = new Date('2026-01-01T12:00:00Z');
  const inputs = { history:Array(28).fill(1000),stock:4000,minimum:0,orders:[{due:'2026-01-06',quantity:3000}] };
  const assumptions = { lead:4,coverage:1,percent:100,capacity:10000 };
  const baseline = projectPlan(inputs,assumptions,date);
  const { sensitivity,...nominal } = projectPlan(inputs,assumptions,date,30);
  assert.deepEqual(nominal,baseline);
  assert.deepEqual(sensitivity,[
    {due:'2026-01-05',firstShortage:null,peakDeficit:0},
    {due:'2026-02-04',firstShortage:'2026-01-05',peakDeficit:27000}
  ]);
  assert.deepEqual(projectPlan({...inputs,history:[]},assumptions,date,1).sensitivity.map(row=>row.peakDeficit),[null,null]);
});

test('due-day receipts cannot erase an earlier deficit and overdue receipts stay excluded',()=>{
  const date = new Date('2026-01-01T12:00:00Z');
  const inputs = {
    history:Array(28).fill(1000),stock:0,minimum:0,
    orders:[{due:'2025-12-31',quantity:18000},{due:'2026-01-03',quantity:5000}]
  };
  const assumptions = { lead:2,coverage:1,percent:100,capacity:10000 };
  const baseline = projectPlan(inputs,assumptions,date);
  const { sensitivity,...nominal } = projectPlan(inputs,assumptions,date,1);
  assert.deepEqual(nominal,baseline);
  assert.equal(nominal.overdue,18000);
  assert.equal(nominal.timely,5000);
  assert.deepEqual(nominal.timeline.slice(0,3).map(row=>row.close),[-1000,-2000,2000]);
  assert.deepEqual(sensitivity,[
    {due:'2026-01-03',firstShortage:'2026-01-01',peakDeficit:2000},
    {due:'2026-01-04',firstShortage:'2026-01-01',peakDeficit:2000}
  ]);
  const withoutDemand = projectPlan(inputs,{...assumptions,percent:0},date,30);
  assert.equal(withoutDemand.rate,0);
  assert.equal(withoutDemand.safety,0);
  assert.deepEqual(withoutDemand.sensitivity.map(row=>[row.firstShortage,row.peakDeficit]),[[null,0],[null,0]]);
});

test('a newly used location only has history from its first movement',t=>{
  const db = open(':memory:');
  t.after(()=>db.close());
  run(db,"INSERT INTO users(name,password,role) VALUES('Fixture','unused','admin')");
  const apply = (action,input,at)=>mutate(db,{id:1,role:'admin'},action,{request:key(),...input},at).id;
  const master = (kind,name,extra={})=>apply('master',{kind,name,...extra});
  const category = master('categories','Prueba');
  const unit = master('units','Pieza');
  const warehouse = master('warehouses','Centro');
  const old = master('locations','A',{warehouse});
  const recent = master('locations','B',{warehouse});
  const neverUsed = master('locations','C',{warehouse});
  const product = apply('product',{sku:'P',name:'Prueba',category,unit,cost:'1',minimum:'5'},'2025-10-01T12:00:00Z');
  const move = (location,at)=>apply('move',{kind:'in',location,product,quantity:'3',note:'Apertura'},at);
  move(old,'2025-11-01T12:00:00Z');
  move(recent,'2025-12-28T12:00:00Z');
  const date = new Date('2026-01-01T00:00:00Z');
  const query = new URLSearchParams();
  assert.equal(loadPlan(db,product,old,query,date).comparison.days,61);
  assert.equal(loadPlan(db,product,recent,query,date).comparison.days,4);
  const unused = loadPlan(db,product,neverUsed,query,date);
  assert.deepEqual([unused.comparison.days,unused.stock,unused.suggestion],[0,0,5000]);
});
