const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.resolve(__dirname, '../../frontend/chess/appearance.js'), 'utf8');
function load(saved, blocked = false) {
  const style = {}, dataset = {}, events = [];
  const media = { matches: false, addEventListener: (_, listener) => { media.change = listener; } };
  let stored = saved, storageEvent; 
  const context = {
    window: { addEventListener: (name,fn) => { if (name === 'storage') storageEvent = fn; }, dispatchEvent: event => events.push(event) }, matchMedia: () => media,
    localStorage: { getItem: () => { if (blocked) throw Error('denied'); return stored; }, setItem: (_, value) => { if (blocked) throw Error('denied'); stored = value; } },
    document: { documentElement: { style: { setProperty: (key, value) => { style[key] = value; } }, dataset }, addEventListener() {} },
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } }
  };
  vm.runInNewContext(source, context);
  return { appearance: context.window.ChessAppearance, style, dataset, media, events, stored: () => stored, external: raw => { stored = raw; }, storageEvent: event => storageEvent(event) };
}
test('appearance validates stored preferences and survives blocked or malformed storage', () => {
  for (const raw of ['{invalid', 'null', '7', '[]']) assert.equal(load(raw).appearance.value.theme, 'heritage');
  const { appearance } = load(JSON.stringify({ theme: '__proto__', pieces: '../bad', orientation: 'bad', volume: 900, sound: 'false', motion: 0 }));
  assert.equal(appearance.value.theme, 'heritage'); assert.equal(appearance.value.pieces, 'classic');
  assert.equal(appearance.value.volume, 100); assert.equal(appearance.value.sound, true); assert.equal(appearance.value.motion, true);
  const blocked = load(null, true); blocked.appearance.update('theme', 'royal'); assert.equal(blocked.dataset.boardTheme, 'royal');
});
test('appearance persists presentation only, resolves player orientation and respects reduced motion', () => {
  const state = load(JSON.stringify({ theme: 'rose', pieces: 'atelier', orientation: 'auto', sound: false, volume: 35 }));
  assert.equal(state.appearance.orientation('black'), 'black');
  state.appearance.update('orientation', 'white'); assert.equal(state.appearance.orientation('black'), 'white');
  assert.equal(JSON.parse(state.stored()).orientation, 'white');
  assert.equal(state.appearance.boardOptions().pieceTheme, '../assets/chesspieces/atelier/{piece}.svg');
  assert.equal(state.appearance.boardOptions().moveSpeed, 180);
  state.media.matches = true; state.media.change(); assert.equal(state.appearance.boardOptions().moveSpeed, 0); assert.equal(state.dataset.motion, 'off');
  state.media.matches = false; state.appearance.update('motion', false); assert.equal(state.appearance.boardOptions().moveSpeed, 0);
  assert.equal(state.style['--board-dark'], '#c98eab');
  assert.ok(state.events.every(e => e.type === 'chess:appearance'));
});
test('both local piece collections contain all twelve piece images', () => {
  for (const color of ['w', 'b']) for (const piece of ['K','Q','R','B','N','P']) {
    const classic = fs.readFileSync(path.resolve(__dirname, `../../frontend/assets/chesspieces/classic/${color}${piece}.png`));
    assert.equal(classic.subarray(1,4).toString(), 'PNG');
    const atelier = fs.readFileSync(path.resolve(__dirname, `../../frontend/assets/chesspieces/atelier/${color}${piece}.svg`), 'utf8');
    assert.ok(atelier.includes('viewBox="0 0 80 80"')); assert.ok(!atelier.includes('<script'));
  }
});

test('an older tab merges just its changed preference into the latest stored value',()=>{
 const state=load(null);state.appearance.update('theme','royal');
 state.external(JSON.stringify({theme:'amethyst',pieces:'atelier',orientation:'black',sound:true,volume:20,motion:false}));
 state.appearance.update('sound',false);
 assert.equal(JSON.parse(state.stored()).theme,'amethyst');assert.equal(state.appearance.value.pieces,'atelier');
 assert.equal(state.appearance.value.orientation,'black');assert.equal(state.appearance.value.sound,false);
 state.external(JSON.stringify({theme:'rose',volume:40}));state.storageEvent({key:'arcade-chess-appearance-v1'});
 assert.equal(state.appearance.value.theme,'rose');assert.equal(state.appearance.value.volume,40);
 state.appearance.update('__proto__',{});assert.equal(state.appearance.value.theme,'rose');
});
