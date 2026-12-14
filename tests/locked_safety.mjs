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
console.warn=()=>{};
const { CredentialCrypto } = await import(pathToFileURL(`${ROOT}/js/services/crypto.js`).href);
window.localStorage.setItem('nikloc.credentials', JSON.stringify({ pinHash: await CredentialCrypto.hash('486213') }));
await import(pathToFileURL(`${ROOT}/js/app.js`).href);
await new Promise(r=>setTimeout(r,600));
const doc=window.document;
const { LockGate } = await import(pathToFileURL(`${ROOT}/js/services/lockgate.js`).href);
const out=[];
out.push(`locked at start          : ${!LockGate.isUnlocked()}`);
out.push(`fake-call btn reachable  : ${!doc.getElementById('lock-fakecall').hidden}`);
out.push(`emergency btn reachable  : ${!doc.getElementById('lock-emergency').hidden}`);
// fake call from the lock screen
doc.getElementById('lock-fakecall').dispatchEvent(new window.Event('click'));
await new Promise(r=>setTimeout(r,500));
out.push(`fake call opened         : ${!doc.getElementById('fakecall').hidden}`);
out.push(`still locked             : ${!LockGate.isUnlocked()}`);
// emergency from the lock screen
doc.getElementById('lock-emergency').dispatchEvent(new window.Event('click'));
await new Promise(r=>setTimeout(r,700));
out.push(`alarm banner shown       : ${!doc.getElementById('alarm-banner').hidden}`);
out.push(`still locked after alert : ${!LockGate.isUnlocked()}`);
console.log(out.join('\n'));
process.exit(0);
