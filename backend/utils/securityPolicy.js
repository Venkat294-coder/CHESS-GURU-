const os=require('node:os');
function securityPolicy(env=process.env){
 const allowed=(env.APP_ORIGINS||'').split(',').map(s=>s.trim()).filter(Boolean);
 if(env.NODE_ENV==='production'&&!allowed.length)throw Error('APP_ORIGINS is required in production.');
 for(const s of allowed){const u=new URL(s);if(!['http:','https:'].includes(u.protocol)||u.origin!==s)throw Error('APP_ORIGINS must contain exact HTTP(S) origins.');}
 const hosts=new Set(['localhost','127.0.0.1','[::1]',...Object.values(os.networkInterfaces()).flat().filter(Boolean).map(i=>i.family==='IPv6'?'['+i.address+']':i.address)]);
 const accepts=(origin,host)=>{if(!origin)return true;if(allowed.length)return allowed.includes(origin);try{const u=new URL(origin),h=new URL('http://'+host);return ['http:','https:'].includes(u.protocol)&&u.host===h.host&&hosts.has(u.hostname);}catch{return false;}};
 return {accepts,headers(req,res,next){res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('X-Frame-Options','DENY');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()');res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");if(env.NODE_ENV==='production')res.setHeader('Strict-Transport-Security','max-age=31536000');if(!accepts(req.headers.origin,req.headers.host))return res.status(403).send('Origin denied.');next();}};
}
class RoomClock{
 constructor(initialMs=600000,now=performance.now()){this.remaining={w:initialMs,b:initialMs};this.active='w';this.since=now;}
 sync(now=performance.now()){if(this.active){this.remaining[this.active]=Math.max(0,this.remaining[this.active]-Math.max(0,now-this.since));this.since=now;}return this.active&&this.remaining[this.active]===0?this.active:null;}
 move(turn,now=performance.now()){const flag=this.sync(now);if(!flag)this.active=turn;return flag;}
 stop(now=performance.now()){this.sync(now);this.active=null;}
 snapshot(){return {whiteMs:this.remaining.w,blackMs:this.remaining.b,active:this.active};}
}
function timeoutWinner(game,flagged){
 const winner=flagged==='w'?'b':'w';
 // A bare king cannot deliver mate, even when the flagged side still has material.
 if(game.isInsufficientMaterial()||!game.board().flat().some(p=>p&&p.color===winner&&p.type!=='k'))return null;
 return winner;
}
module.exports={securityPolicy,RoomClock,timeoutWinner};
