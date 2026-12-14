// Every unlock method must open BOTH the app and protected apps.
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

// Native stub: record launches + fake a successful biometric prompt.
const native={launches:0, biometric:true};
window.Capacitor={ isNativePlatform:()=>true, Plugins:{ Nikloc:{
  launchApp: async ({packageName})=>{ native.launches++; return {ok:true, packageName}; },
  addListener: async ()=>({remove(){}}),
  isDeviceAdminActive: async ()=>({active:false}),
  checkBiometry: async ()=>({isAvailable:true,biometryTypes:['fingerprint','face'],hasDeviceCredential:true}),
  authenticateBiometric: async ()=>{ if(!native.biometric) throw new Error('cancel'); return {verified:true}; },
}}};
console.warn=()=>{}; const errs=[]; console.error=(...a)=>errs.push(a.join(' '));

await import(pathToFileURL(`${ROOT}/js/app.js`).href);
await new Promise(r=>setTimeout(r,600));

const { CredentialService } = await import(pathToFileURL(`${ROOT}/js/services/credential.js`).href);
const { LockGate } = await import(pathToFileURL(`${ROOT}/js/services/lockgate.js`).href);
const { AppLockService } = await import(pathToFileURL(`${ROOT}/js/services/applock.js`).href);
const { Storage } = await import(pathToFileURL(`${ROOT}/js/services/../storage.js`).href);
const { LockScreen } = await import(pathToFileURL(`${ROOT}/js/lockscreen.js`).href);

await CredentialService.setPin('486213');
await CredentialService.setPattern([0,1,2,5]);
const app = { id:'a1', name:'Bank', packageName:'com.secret.bank', command:'open bank' };
Storage.setProtectedApps([app]);

const out=[];
const tryLaunch = async (label) => {
  const before = native.launches;
  const res = await AppLockService.launch(AppLockService.list()[0]);
  out.push(`${label.padEnd(28)}: ok=${res.ok} launched=${native.launches>before}${res.code?` (${res.code})`:''}`);
};

// --- locked
await tryLaunch('locked');

// --- PIN
LockGate.lock();
await LockGate.attempt({pin:'486213'});
out.push(`PIN unlocks app              : ${LockGate.isUnlocked()}`);
await tryLaunch('after PIN');

// --- Pattern
LockGate.lock();
await LockGate.attempt({pattern:[0,1,2,5]});
out.push(`pattern unlocks app          : ${LockGate.isUnlocked()}`);
await tryLaunch('after pattern');

// --- Biometric (via the lock-screen button)
LockGate.lock();
document.getElementById('lock-biometric').dispatchEvent(new window.Event('click'));
await new Promise(r=>setTimeout(r,300));
out.push(`fingerprint unlocks app      : ${LockGate.isUnlocked()}`);
await tryLaunch('after fingerprint');

// --- Biometric failure must not unlock
LockGate.lock();
native.biometric=false;
document.getElementById('lock-biometric').dispatchEvent(new window.Event('click'));
await new Promise(r=>setTimeout(r,300));
out.push(`failed biometric stays locked: ${!LockGate.isUnlocked()}`);
await tryLaunch('after failed biometric');

console.log(out.join('\n'));
if(errs.length) console.log('\nerrors:\n'+[...new Set(errs)].slice(0,4).join('\n'));
process.exit(0);
