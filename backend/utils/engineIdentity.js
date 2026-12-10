const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const algorithm = 'lichess-2026-12-01-terminal-equivalence-v1';
const hashes = new Map();
function fileHash(file) {
  const stat = fs.statSync(file), key = `${file}:${stat.size}:${stat.mtimeMs}`;
  if (!hashes.has(key)) hashes.set(key,createHash('sha256').update(fs.readFileSync(file)).digest('hex'));
  return hashes.get(key);
}
function engineIdentity() {
  const executable = path.resolve(process.env.STOCKFISH_ANALYSIS_PATH || path.join(__dirname,'../engines/stockfish/stockfish.exe'));
  const directory = path.dirname(executable);
  return {name:'Stockfish 19 NNUE', executable:path.basename(executable),
    sha256:fs.existsSync(executable)?fileHash(executable):null,
    nnue:{embeddedInExecutable:true, external:fs.existsSync(directory)?fs.readdirSync(directory).filter(f=>f.endsWith('.nnue')).sort().map(name=>({name,sha256:fileHash(path.join(directory,name))})):[]}};
}
function analysisIdentity(settings,workers,cache) {
  return {algorithm,engine:engineIdentity(),settings,workers,cache};
}
module.exports = {engineIdentity,analysisIdentity,algorithm};
