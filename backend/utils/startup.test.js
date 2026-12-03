const test=require('node:test');
const assert=require('node:assert/strict');
const {execFile}=require('node:child_process');
const path=require('node:path');
test('failed analysis initialization never opens gameplay HTTP listener',async()=>{
  const result=await new Promise(resolve=>execFile(process.execPath,['server.js'],{
    cwd:path.resolve(__dirname,'..'),windowsHide:true,timeout:20000,
    env:{...process.env,PORT:'0',STOCKFISH_ANALYSIS_PATH:path.join(__dirname,'missing-stockfish.exe')}
  },(error,stdout,stderr)=>resolve({error,stdout,stderr})));
  assert.equal(result.error?.code,1);
  assert.match(result.stderr,/Could not initialize native analysis workers/);
  assert.doesNotMatch(result.stdout,/Server running/);
});
