const {test}=require('node:test'),assert=require('node:assert/strict');
const {normalizeWdl}=require('./nativeAnalysisEngine');
test('genuine WDL is stored in White perspective without modifying input',()=>{const raw=[700,200,100];assert.deepEqual(normalizeWdl(raw,'w'),[700,200,100]);assert.deepEqual(normalizeWdl(raw,'b'),[100,200,700]);assert.deepEqual(raw,[700,200,100]);for(const value of [[1,2,3],[-1,1,1000],null,[1,999]])assert.throws(()=>normalizeWdl(value,'w'));});
