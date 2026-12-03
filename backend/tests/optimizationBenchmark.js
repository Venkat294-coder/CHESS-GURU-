const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn, execFileSync } = require('node:child_process');
const readline = require('node:readline');
const { monitorEventLoopDelay } = require('node:perf_hooks');
const { fixtures } = require('./optimizationFixtures');
const { AnalysisPool, liveSettings } = require('../utils/analysisPool');
const { LiveAnalysisService } = require('../utils/liveAnalysisService');
const { prepare, buildReview } = require('../utils/stockfishReviewer');

const folder = path.resolve(__dirname, '../../.qa/optimization'); fs.mkdirSync(folder, { recursive: true });
const output = path.resolve(__dirname, '../optimization-benchmarks.json');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const median = a => [...a].sort((x,y) => x-y)[Math.floor(a.length / 2)];
const config = (nodes, retainHash = false) => ({ ...liveSettings({ ANALYSIS_NODES: String(nodes) }), retainHash });
function cpu(pids) {
  try {
    const raw = execFileSync('powershell.exe', ['-NoProfile', '-Command', `Get-Process -Id ${pids.join(',')} | ForEach-Object { $_.TotalProcessorTime.TotalMilliseconds }`], { windowsHide: true, encoding: 'utf8' });
    return raw.trim().split(/\s+/).reduce((a,b) => a + Number(b), 0);
  } catch (_) { return null; }
}
class PlayingProbe {
  async start() {
    const file = require('stockfish').findEngine('lite-single');
    this.child = spawn(process.execPath, [file], { cwd: path.dirname(file), windowsHide: true });
    this.child.stderr.on('data', () => {}); this.child.on('error', e => this.waiter?.reject(e));
    this.lines = readline.createInterface({ input: this.child.stdout }); this.lines.on('line', line => this.waiter?.line(line));
    await this.command('uci', 'uciok');
    for (const [name,value] of Object.entries({ Threads: 1, Hash: 128, 'Skill Level': 20, UCI_LimitStrength: false })) this.child.stdin.write(`setoption name ${name} value ${value}\n`);
    await this.command('isready', 'readyok');
  }
  command(command, prefix, timeout = 15000) {
    return new Promise((resolve,reject) => {
      const timer = setTimeout(() => { this.waiter = null; reject(new Error('playing probe timeout')); }, timeout);
      this.waiter = { reject, line: line => { if (line.startsWith(prefix)) { clearTimeout(timer); this.waiter = null; resolve(line); } } };
      this.child.stdin.write(command+'\n');
    });
  }
  async search() {
    await this.command('ucinewgame\nisready', 'readyok');
    this.child.stdin.write(`position fen ${fixtures[0].history[0].after}\n`);
    const t = performance.now(); await this.command('go depth 12','bestmove ',3000); return performance.now()-t;
  }
  close() { this.lines?.close(); this.child?.kill(); }
}
function contexts(fixture, length = fixture.history.length) {
  const prepared = prepare(fixture.history.slice(0,length));
  return { fixture, prepared, positions: prepared.positions.map((p,i) => ({ terminal: p.terminal,
    context: { initialFen: prepared.initialFen, fen: p.fen, moves: prepared.history.slice(0,i).map(m=>m.uci) } })) };
}
const workloads = [contexts(fixtures[0],40), contexts(fixtures[1]), contexts(fixtures[2])];
function differences(report, reference) {
  const important = new Set(['Mistake','Blunder']);
  return { white: report.whiteAccuracy-reference.whiteAccuracy, black: report.blackAccuracy-reference.blackAccuracy,
    agreement: report.moves.filter((m,i)=>m.classification===reference.moves[i].classification).length/report.moves.length,
    significantDisagreements: report.moves.filter((m,i)=>(important.has(m.classification)||important.has(reference.moves[i].classification))&&m.classification!==reference.moves[i].classification).length };
}
async function batch(work, nodes, workers, retainHash, withBot = true) {
  const settings = config(nodes,retainHash), pool = new AnalysisPool({ settings, workers });
  const bot = new PlayingProbe(), lag = monitorEventLoopDelay({ resolution: 10 }); const searches = [];
  let clears=0, go=0;
  const factory = pool.engineFactory;
  pool.engineFactory = () => { const engine = factory(), send=engine.send.bind(engine), evaluate=engine.evaluate.bind(engine);
    engine.send=c=>{ if(c==='ucinewgame')clears++; if(c.startsWith('go '))go++; return send(c); };
    engine.evaluate=async(...args)=>{const t=performance.now();try{return await evaluate(...args);}catch(error){fs.writeFileSync(path.join(folder,'failed-position.json'),JSON.stringify({position:args[0],error:error.message},null,2));throw error;}finally{searches.push(performance.now()-t);}};return engine;};
  try {
    const warm=performance.now(); await pool.warm(); const startupMs=performance.now()-warm;
    if(withBot)await bot.start();
    const idleBot=[];if(withBot)for(let i=0;i<3;i++)idleBot.push(await bot.search());
    const pids=pool.slots.map(s=>s.engine.child.pid),before=cpu(pids);lag.enable();const t=performance.now();
    const probe=(async()=>{const times=[];if(withBot)for(let i=0;i<3;i++){await pause(100);times.push(await bot.search());}return times;})();
    probe.catch(()=>{});
    const evaluations=await Promise.all(work.map(w=>Promise.all(w.positions.map(p=>p.terminal||pool.run(p.context)))));
    const analysisMs=performance.now()-t,loadedBot=await probe,after=cpu(pids);lag.disable();
    const reports=work.map((w,i)=>buildReview(w.prepared,evaluations[i],settings,pool.version));
    return { nodes,workers:pool.slots.length,retainHash,startupMs,analysisMs,searches:go,hashClears:clears,
      meanSearchMs:searches.reduce((a,b)=>a+b,0)/searches.length,cpuMs:before===null||after===null?null:after-before,
      cpuCoreEquivalents:before===null||after===null?null:(after-before)/analysisMs,eventLoopP99Ms:lag.percentile(99)/1e6,
      idleBotMs:idleBot,loadedBotMs:loadedBot,reports };
  } finally { lag.disable();bot.close();pool.close(); }
}
async function paced(fixture,length,settings,workers,paceMs=500) {
  const pool=new AnalysisPool({settings,workers}), service=new LiveAnalysisService({settings,pool});
  const failures=[],factory=pool.engineFactory;
  pool.engineFactory=()=>{const engine=factory(),evaluate=engine.evaluate.bind(engine);
    engine.evaluate=async(...args)=>{try{return await evaluate(...args);}catch(error){failures.push({ply:args[0].moves.length,error:error.message});throw error;}};return engine;};
  try { await service.warm();const session=service.createSession();await pause(paceMs);
    for(let i=1;i<=length;i++){service.observe(session,fixture.history.slice(0,i));if(i<length)await pause(paceMs);}
    const remaining=session.positions.filter((p,i)=>!p.terminal&&!service.cache.get('base:'+session.keys[i])?.value).length;
    const t=performance.now(),report=await service.request(fixture.history.slice(0,length),{session});
    return {name:fixture.name,length,paceMs,remainingAtEnd:remaining,postGameMs:performance.now()-t,searches:pool.metrics.searches,failures,report};
  } catch(error) {
    fs.writeFileSync(path.join(folder,`paced-failure-${length}.json`),JSON.stringify({name:fixture.name,length,failures,error:error.message},null,2));throw error;
  } finally {service.close();}
}
async function main() {
  const saved=fs.existsSync(output)?JSON.parse(fs.readFileSync(output)):{};
  const results={...saved,hardware:{cpu:os.cpus()[0].model,parallelism:os.availableParallelism(),memoryGB:os.totalmem()/2**30},
    method:'One trial per matrix cell; complete 40-ply synthetic and two historical tactical human scores. 800k-node reference. Bot depth-12 probe is a separate real Stockfish.js process; stress runs do not pause analysis.'};
  const save=()=>fs.writeFileSync(output,JSON.stringify(results,null,2)+'\n');
  if(process.argv.includes('--human')) {
    const work=[contexts(fixtures[3])],s=results.selected;
    const standard=await batch(work,s.nodes,s.workers,s.retainHash,false);
    const reference=await batch(work,800000,6,false,false);
    fs.writeFileSync(path.join(folder,'positional-human.json'),JSON.stringify({standard,reference},null,2));
    results.positionalHuman={name:fixtures[3].name,length:fixtures[3].history.length,
      standardMs:standard.analysisMs,referenceMs:reference.analysisMs,...differences(standard.reports[0],reference.reports[0])};
    save();console.log(JSON.stringify(results.positionalHuman));return;
  }
  if(process.argv.includes('--hash')) {
    if(!results.selected)throw new Error('Select a measured configuration first.');
    const reference=JSON.parse(fs.readFileSync(path.join(folder,'reference.json')));
    results.hashTrials=[];
    for(const retainHash of [false,true])for(let trial=0;trial<3;trial++) {
      const r=await batch(workloads,results.selected.nodes,results.selected.workers,retainHash);
      fs.writeFileSync(path.join(folder,`hash-${retainHash}-${trial}.json`),JSON.stringify(r,null,2));
      results.hashTrials.push({...r,reports:undefined,trial,differences:r.reports.map((report,i)=>({name:workloads[i].fixture.name,...differences(report,reference.reports[i])}))});save();console.log('HASH',JSON.stringify(results.hashTrials.at(-1)));
    }
    return;
  }
  if(process.argv.includes('--final')) {
    if(!results.selected)throw new Error('Select a measured configuration first.');
    const s=results.selected;results.paced ||= [];
    for(const length of [40,80,120]) {if(results.paced.some(r=>r.name===fixtures[0].name&&r.length===length))continue;console.log('PACED',length);const r=await paced(fixtures[0],length,config(s.nodes,s.retainHash),s.workers);fs.writeFileSync(path.join(folder,`paced-${length}.json`),JSON.stringify(r,null,2));results.paced.push({...r,report:undefined});save();console.log(JSON.stringify(results.paced.at(-1)));}
    for(const fixture of fixtures.slice(1)){const r=await paced(fixture,fixture.history.length,config(s.nodes,s.retainHash),s.workers);fs.writeFileSync(path.join(folder,`human-${fixture.history.length}.json`),JSON.stringify(r,null,2));results.paced.push({...r,report:undefined});save();}
    return;
  }
  const referenceFile=path.join(folder,'reference.json');let reference;
  if(fs.existsSync(referenceFile))reference=JSON.parse(fs.readFileSync(referenceFile));else {
    console.log('REFERENCE 800k nodes, 6 workers');reference=await batch(workloads,800000,6,false,false);fs.writeFileSync(referenceFile,JSON.stringify(reference,null,2));
  }
  results.matrix ||= [];save();
  for(const workers of [2,4,6,8])for(const nodes of [100000,150000,200000,300000]) {
    if(results.matrix.some(r=>r.workers===workers&&r.nodes===nodes))continue;
    console.log('MATRIX',workers,nodes);let r;
    try { r=await batch(workloads,nodes,workers,false); } catch(error) { results.matrix.push({workers,nodes,error:error.message});save();console.log('FAILED',workers,nodes,error.message);continue; }
    fs.writeFileSync(path.join(folder,`matrix-${workers}-${nodes}.json`),JSON.stringify(r,null,2));
    results.matrix.push({...r,reports:undefined,differences:r.reports.map((report,i)=>({name:workloads[i].fixture.name,...differences(report,reference.reports[i])}))});save();console.log(JSON.stringify(results.matrix.at(-1)));
  }
}
if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1});
module.exports={paced};
