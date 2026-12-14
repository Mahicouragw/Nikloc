// Attempt to bypass the lock through every reachable path.
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const ROOT = new URL('../www', import.meta.url).pathname;
const dom=new JSDOM(readFileSync(`${ROOT}/index.html`,'utf8'),{url:'https://localhost/',pretendToBeVisual:true,runScripts:'outside-only'});
const {window}=dom; window.localStorage.clear();
if(!window.crypto||!window.crypto.subtle) Object.defineProperty(window,'crypto',{value:globalThis.crypto,configurable:true});
const patch=(n,v)=>{try{window[n]=v}catch{Object.defineProperty(window,n,{value:v,configurable:true})}};
patch('btoa',(s)=>Buffer.from(s,'binary').toString('base64'));
patch('atob',(s)=>Buffer.from(s,'base64').toString('binary'));
window.HTMLCanvasElement.prototype.getContext=function(){return{setTransform(){},clearRect(){},beginPath(){},arc(){},fill(){},moveTo(){},lineTo(){},stroke(){},set fillStyle(v){},set strokeStyle(v){},set lineWidth(v){},set lineCap(v){}}};
window.confirm=()=>false;window.prompt=()=>null;
for(const k of ['window','document','localStorage','crypto','btoa','atob','navigator','CustomEvent','Event','HTMLElement','Node','requestAnimationFrame','getComputedStyle','HTMLCanvasElement'])
  {try{globalThis[k]=window[k]}catch{Object.defineProperty(globalThis,k,{value:window[k],configurable:true})}}
const errs=[];const oe=console.error;console.error=(...a)=>errs.push(a.join(' '));console.warn=()=>{};

const { CredentialCrypto } = await import(pathToFileURL(`${ROOT}/js/services/crypto.js`).href);
const ls=window.localStorage;
ls.setItem('nikloc.credentials', JSON.stringify({ pinHash: await CredentialCrypto.hash('486213') }));
ls.setItem('nikloc.protectedApps', JSON.stringify([{id:'1',name:'Bank',packageName:'com.secret.bank',command:'open bank'}]));

await import(pathToFileURL(`${ROOT}/js/app.js`).href);
await new Promise(r=>setTimeout(r,700));
const doc=window.document;

// Track native launches: monkey-patch Capacitor.Plugins.Nikloc.launchApp
let launches=0;
window.Capacitor = window.Capacitor || {};
window.Capacitor.Plugins = window.Capacitor.Plugins || {};
window.Capacitor.Plugins.Nikloc = {
  launchApp: async () => { launches++; return {ok:true}; },
  addListener: async () => ({remove(){}}),
  isDeviceAdminActive: async () => ({active:false}),
  checkBiometry: async () => ({isAvailable:false}),
};

const { AppLockService } = await import(pathToFileURL(`${ROOT}/js/services/applock.js`).href);
const { LockGate } = await import(pathToFileURL(`${ROOT}/js/services/lockgate.js`).href);

const out=[];
out.push(`starts locked                : ${!LockGate.isUnlocked()}`);
out.push(`lock screen visible          : ${!doc.getElementById('lockscreen').hidden}`);

// 1) Call the service directly while locked: it must refuse on its own.
const app = AppLockService.list()[0];
const r1 = await AppLockService.launch(app);
out.push(`service refuses while locked : ${!r1.ok && r1.code === 'LOCKED'}`);
out.push(`native launch count stays 0  : ${launches === 0}`);

// 2) Press the voice pinpad key while locked (no voice profile enrolled).
const pad=[...doc.querySelectorAll('#pinpad .pinpad__key')];
pad.find(b=>b.dataset.key==='voice')?.dispatchEvent(new window.Event('click'));
await new Promise(r=>setTimeout(r,300));
out.push(`voice button w/o profile     : gate still locked = ${!LockGate.isUnlocked()}`);

// 3) Biometrics button with no biometric support.
doc.getElementById('lock-biometric').dispatchEvent(new window.Event('click'));
await new Promise(r=>setTimeout(r,300));
out.push(`biometrics unavailable       : gate still locked = ${!LockGate.isUnlocked()}`);

// 4) 8 wrong PINs then the correct one (must stay throttled).
for (let i=0;i<9;i++){
  const {LockGate:LG}=await import(pathToFileURL(`${ROOT}/js/services/lockgate.js`).href);
  await LG.attempt({pin:'000000'});
}
const throttled = await LockGate.attempt({pin:'486213'});
out.push(`throttled blocks real PIN    : ${!throttled.ok}`);
out.push(`gate still locked            : ${!LockGate.isUnlocked()}`);

console.warn=console.warn; console.error=oe;
console.log(out.join('\n'));
console.log('done at', new Date().toISOString());
if(errs.length) console.log('\nerrors:\n'+[...new Set(errs)].slice(0,5).join('\n'));
process.exit(0);
