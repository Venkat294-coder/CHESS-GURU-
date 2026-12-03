const fs=require('node:fs');
const path=require('node:path');
const {paced}=require('./optimizationBenchmark');
const {fixtures}=require('./optimizationFixtures');
const {liveSettings}=require('../utils/analysisPool');
(async()=>{
  const settings=liveSettings({}),results={settings,cases:[]};
  for(const length of [40,80,120]) {
    const r=await paced(fixtures[0],length,settings,4);
    fs.writeFileSync(path.join(__dirname,`../../.qa/optimization/quality-${length}.json`),JSON.stringify(r,null,2));
    results.cases.push({...r,report:undefined});
    fs.writeFileSync(path.join(__dirname,'../quality-benchmarks.json'),JSON.stringify(results,null,2));
    console.log(JSON.stringify(results.cases.at(-1)));
  }
})().catch(e=>{console.error(e);process.exitCode=1});
