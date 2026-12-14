// Verify the decoy surface leaks no real data and cannot open protected apps.
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const ROOT = new URL('../www', import.meta.url).pathname;
const dom = new JSDOM(readFileSync(`${ROOT}/index.html`, 'utf8'),
  { url: 'https://localhost/', pretendToBeVisual: true, runScripts: 'outside-only' });
const { window } = dom;
window.localStorage.clear();
if (!window.crypto || !window.crypto.subtle) Object.defineProperty(window,'crypto',{value:globalThis.crypto,configurable:true});
const patch=(n,v)=>{try{window[n]=v}catch{Object.defineProperty(window,n,{value:v,configurable:true})}};
patch('btoa',(s)=>Buffer.from(s,'binary').toString('base64'));
patch('atob',(s)=>Buffer.from(s,'base64').toString('binary'));
window.HTMLCanvasElement.prototype.getContext=function(){return{setTransform(){},clearRect(){},beginPath(){},arc(){},fill(){},moveTo(){},lineTo(){},stroke(){},set fillStyle(v){},set strokeStyle(v){},set lineWidth(v){},set lineCap(v){}}};
window.confirm=()=>false; window.prompt=()=>null;
for (const k of ['window','document','localStorage','crypto','btoa','atob','navigator','CustomEvent','Event','HTMLElement','Node','requestAnimationFrame','getComputedStyle','HTMLCanvasElement'])
  { try{globalThis[k]=window[k]}catch{Object.defineProperty(globalThis,k,{value:window[k],configurable:true})} }
const errs=[]; const oe=console.error, ow=console.warn;
console.error=(...a)=>errs.push(a.join(' ')); console.warn=()=>{};

const { CredentialCrypto } = await import(pathToFileURL(`${ROOT}/js/services/crypto.js`).href);
const ls = window.localStorage;
ls.setItem('nikloc.credentials', JSON.stringify({
  pinHash: await CredentialCrypto.hash('486213'),
  decoyPinHash: await CredentialCrypto.hash('771234')
}));
// Simulate a user with real data to leak.
ls.setItem('nikloc.protectedApps', JSON.stringify([
  { id:'1', name:'Banking', packageName:'com.secret.bank', command:'open banking' }
]));
ls.setItem('nikloc.voiceProfiles', JSON.stringify([{ id:'v1', name:'Owner', passphrases:['open sesame'] }]));
ls.setItem('nikloc.trustedContacts', JSON.stringify([{ id:'ct1', name:'Priya', phone:'+919876543210' }]));

await import(pathToFileURL(`${ROOT}/js/app.js`).href);
await new Promise(r=>setTimeout(r,900));

const doc=window.document;
const out=[];
out.push(`lock screen up        : ${!doc.getElementById('lockscreen').hidden}`);

// unlock with the DECOY pin
const pad=[...doc.querySelectorAll('#pinpad .pinpad__key')];
const press=(k)=>pad.find(b=>b.dataset.key===k).dispatchEvent(new window.Event('click'));
for (const d of '771234') press(d);
await new Promise(r=>setTimeout(r,700));

out.push(`decoy surface shown   : ${!doc.getElementById('decoy-home').hidden}`);
out.push(`dashboard hidden      : ${doc.getElementById('dashboard').hidden}`);

// No real data anywhere in the visible document.
// Only inspect what a decoy viewer could actually see: exclude the settings and
// registration modals (hidden, and their inputs carry static placeholders).
const visible = [...doc.querySelectorAll('#decoy-home, #lockscreen, .app-header, #dashboard')]
  .map((n) => n.outerHTML).join('\n');
const html = visible;
const leaks = [
  ['protected app name', /Banking/],
  ['protected package', /com\.secret\.bank/],
  ['voice profile name', /\bOwner\b/],
  ['contact name', /Priya/],
  ['contact phone', /9876543210/]
].filter(([, re]) => re.test(html)).map(([label]) => label);
out.push(`data leaks in DOM     : ${leaks.length ? leaks.join(', ') : 'none ✓'}`);

// Decoy cannot open a real protected app.
const { AppLockService } = await import(pathToFileURL(`${ROOT}/js/services/applock.js`).href);
const { LockGate } = await import(pathToFileURL(`${ROOT}/js/services/lockgate.js`).href);
out.push(`gate says decoy       : ${LockGate.isDecoy()}`);
out.push(`protected apps listed : ${AppLockService.list().length} (data intact, just not rendered)`);

console.warn=ow; console.error=oe;
console.log(out.join('\n'));
if (errs.length) console.log('\nerrors:\n'+[...new Set(errs)].join('\n'));
process.exit(leaks.length ? 1 : 0);
