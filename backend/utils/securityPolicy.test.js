const test=require('node:test'),assert=require('node:assert/strict');
const {RoomClock,securityPolicy}=require('./securityPolicy');
const {timeoutWinner}=require('./securityPolicy'),{Chess}=require('chess.js');

test('timeout cannot award a win to a bare king; material and possible mates are preserved',()=>{
 const rook=new Chess('7k/8/8/8/8/8/8/R3K3 w Q - 0 1');
 assert.equal(rook.isInsufficientMaterial(),false);
 assert.equal(timeoutWinner(rook,'w'),null);
 assert.equal(timeoutWinner(rook,'b'),'w');
 assert.equal(timeoutWinner(new Chess('7k/8/8/8/8/8/8/2B1K3 w - - 0 1'),'b'),null);
 assert.equal(timeoutWinner(new Chess('7k/8/8/8/8/8/8/1NN1K3 w - - 0 1'),'b'),'w');
 const reversed=new Chess('r6k/8/8/8/8/8/8/4K3 b - - 0 1');
 assert.equal(timeoutWinner(reversed,'b'),null);assert.equal(timeoutWinner(reversed,'w'),'b');
});
test('server clocks charge only the active side using monotonic elapsed time',()=>{const c=new RoomClock(10000,0);assert.equal(c.sync(2500),null);assert.equal(c.remaining.w,7500);c.move('b',4000);assert.equal(c.remaining.w,6000);c.sync(6500);assert.equal(c.remaining.b,7500);c.sync(14000);assert.equal(c.remaining.b,0);assert.equal(c.sync(14001),'b');c.stop(14002);assert.equal(c.active,null);});
test('origin policy rejects cross-site and malformed origins and requires production configuration',()=>{const p=securityPolicy({});assert.equal(p.accepts('http://localhost:3000','localhost:3000'),true);assert.equal(p.accepts('https://evil.example','localhost:3000'),false);assert.equal(p.accepts('not an origin','localhost:3000'),false);assert.throws(()=>securityPolicy({NODE_ENV:'production'}));const production=securityPolicy({NODE_ENV:'production',APP_ORIGINS:'https://chess.example'});assert.equal(production.accepts('https://chess.example','internal:3000'),true);assert.equal(production.accepts('http://chess.example','internal:3000'),false);});
