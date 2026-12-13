import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const ROOT = new URL('../www', import.meta.url).pathname;
const dom = new JSDOM(readFileSync(`${ROOT}/index.html`, 'utf8'), {
  url: 'https://localhost/', pretendToBeVisual: true, runScripts: 'outside-only'
});
const { window } = dom;
const ls = window.localStorage; ls.clear();

if (!window.crypto || !window.crypto.subtle) Object.defineProperty(window,'crypto',{value:globalThis.crypto,configurable:true});
const patch=(n,v)=>{try{window[n]=v}catch{Object.defineProperty(window,n,{value:v,configurable:true})}};
patch('btoa',(s)=>Buffer.from(s,'binary').toString('base64'));
patch('atob',(s)=>Buffer.from(s,'base64').toString('binary'));
window.HTMLCanvasElement.prototype.getContext=function(){return{setTransform(){},clearRect(){},beginPath(){},arc(){},fill(){},moveTo(){},lineTo(){},stroke(){},set fillStyle(v){},set strokeStyle(v){},set lineWidth(v){},set lineCap(v){}}};
window.confirm=()=>false; window.prompt=()=>null;
for (const k of ['window','document','localStorage','crypto','btoa','atob','navigator','CustomEvent','Event','HTMLElement','Node','requestAnimationFrame','getComputedStyle','HTMLCanvasElement'])
  { try{globalThis[k]=window[k]}catch{Object.defineProperty(globalThis,k,{value:window[k],configurable:true})} }

const problems=[];
const oe=console.error, ow=console.warn;
console.error=(...a)=>problems.push('ERROR: '+a.join(' '));
console.warn=(...a)=>problems.push('WARN: '+a.join(' '));
process.on('unhandledRejection',(r)=>problems.push('REJECTION: '+r));

// ---- Seed a credential BEFORE the app boots ----------------------------
const { CredentialCrypto } = await import(pathToFileURL(`${ROOT}/js/services/crypto.js`).href);
const hash = await CredentialCrypto.hash('486213');
ls.setItem('nikloc.credentials', JSON.stringify({ pinHash: hash, updatedAt: Date.now() }));
ls.setItem('nikloc.recovery', JSON.stringify({
  question: 'What city were you born in?', answerHash: await CredentialCrypto.hash('hyderabad',{pepper:true}), createdAt: Date.now()
}));

await import(pathToFileURL(`${ROOT}/js/app.js`).href);
await new Promise(r=>setTimeout(r,1500));
console.warn=ow; console.error=oe;

const doc=window.document;
const out=[];
out.push(`lock screen shown on launch : ${!doc.getElementById('lockscreen').hidden}`);
out.push(`dashboard hidden            : ${doc.getElementById('dashboard').hidden}`);
out.push(`forgot link visible         : ${!doc.getElementById('lock-forgot').hidden}`);
out.push(`pin pill                    : ${doc.getElementById('pin-pill').textContent}`);

// unlock via the keypad
const pad=[...doc.querySelectorAll('#pinpad .pinpad__key')];
const press=(k)=>pad.find(b=>b.dataset.key===k).dispatchEvent(new window.Event('click'));
for (const d of '486213') press(d);
await new Promise(r=>setTimeout(r,600));
out.push(`unlocked after PIN          : ${doc.getElementById('lockscreen').hidden}`);
out.push(`dashboard visible again     : ${!doc.getElementById('dashboard').hidden}`);

// decoy flow
const { LockGate } = await import(pathToFileURL(`${ROOT}/js/services/lockgate.js`).href);
const { CredentialService } = await import(pathToFileURL(`${ROOT}/js/services/credential.js`).href);
await CredentialService.setDecoyPin('771234');
LockGate.lock();
const decoy = await LockGate.attempt({ pin: '771234' });
out.push(`decoy PIN classifies        : ${decoy.ok && decoy.kind === 'decoy'}`);
out.push(`gate in decoy mode          : ${LockGate.isDecoy()}`);

console.log(out.join('\n'));
const uniq=[...new Set(problems.filter(p=>!/not implemented|native plugin|Capacitor/i.test(p)))];
console.log(uniq.length ? '\n--- problems ---\n'+uniq.slice(0,15).join('\n') : '\nNo runtime errors ✓');
process.exit(uniq.some(p=>/^ERROR|^REJECTION/.test(p))?1:0);
