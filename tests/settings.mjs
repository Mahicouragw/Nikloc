// Drive the Settings modal: safety toggles, contacts, decoy, recovery, posture.
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const ROOT = new URL('../www', import.meta.url).pathname;
const dom = new JSDOM(readFileSync(`${ROOT}/index.html`, 'utf8'),
  { url: 'https://localhost/', pretendToBeVisual: true, runScripts: 'outside-only' });
const { window } = dom; window.localStorage.clear();
if (!window.crypto || !window.crypto.subtle) Object.defineProperty(window,'crypto',{value:globalThis.crypto,configurable:true});
const patch=(n,v)=>{try{window[n]=v}catch{Object.defineProperty(window,n,{value:v,configurable:true})}};
patch('btoa',(s)=>Buffer.from(s,'binary').toString('base64'));
patch('atob',(s)=>Buffer.from(s,'base64').toString('binary'));
window.HTMLCanvasElement.prototype.getContext=function(){return{setTransform(){},clearRect(){},beginPath(){},arc(){},fill(){},moveTo(){},lineTo(){},stroke(){},set fillStyle(v){},set strokeStyle(v){},set lineWidth(v){},set lineCap(v){}}};
window.confirm=()=>false;
// prompt answers: question choice "1", then the answer
const answers=['1','blue'];
window.prompt=()=>answers.shift() ?? null;
for(const k of ['window','document','localStorage','crypto','btoa','atob','navigator','CustomEvent','Event','HTMLElement','Node','requestAnimationFrame','getComputedStyle','HTMLCanvasElement'])
  {try{globalThis[k]=window[k]}catch{Object.defineProperty(globalThis,k,{value:window[k],configurable:true})}}
const errs=[]; console.warn=()=>{}; console.error=(...a)=>errs.push(a.join(' '));

await import(pathToFileURL(`${ROOT}/js/app.js`).href);
await new Promise(r=>setTimeout(r,600));
const doc=window.document;
const out=[];
const click=(sel)=>doc.querySelector(sel).dispatchEvent(new window.Event('click'));
const change=(sel,checked)=>{const n=doc.querySelector(sel);n.checked=checked;n.dispatchEvent(new window.Event('change'));};

// open settings
click('#btn-settings');
await new Promise(r=>setTimeout(r,150));
out.push(`settings opened          : ${!doc.getElementById('modal-settings').hidden}`);

// safety toggles
change('#set-alarm-enabled', false);
change('#set-share-location', false);
await new Promise(r=>setTimeout(r,200));
const { Storage } = await import(pathToFileURL(`${ROOT}/js/storage.js`).href);
out.push(`alarm toggle persisted   : ${Storage.getDuress().alarmEnabled === false}`);

// add a trusted contact
doc.querySelector('#set-contact-name').value = 'Ammi';
doc.querySelector('#set-contact-phone').value = '+91 98123 45678';
click('#set-contact-add');
await new Promise(r=>setTimeout(r,200));
out.push(`contact added            : ${Storage.getTrustedContacts().length === 1}`);
out.push(`contact row rendered     : ${doc.querySelectorAll('#contact-list li').length === 1}`);

// decoy pin
doc.querySelector('#set-decoy-pin').value = '771234';
click('#set-decoy-save');
await new Promise(r=>setTimeout(r,400));
const { CredentialService } = await import(pathToFileURL(`${ROOT}/js/services/credential.js`).href);
out.push(`decoy pin saved          : ${CredentialService.hasDecoy()}`);

// recovery question
click('#set-recovery');
await new Promise(r=>setTimeout(r,300));
out.push(`recovery question saved  : ${CredentialService.hasRecovery()}`);

// posture text was filled
out.push(`posture text set         : ${(doc.getElementById('set-posture').textContent||'').length > 20}`);

// enable emergency mode (prompts for permissions on native; browser = graceful)
change('#set-duress-enabled', true);
await new Promise(r=>setTimeout(r,400));
out.push(`emergency armed          : ${Storage.getDuress().enabled === true}`);

console.log(out.join('\n'));
const uniq=[...new Set(errs)];
if (uniq.length) console.log('\nerrors:\n'+uniq.slice(0,6).join('\n'));
process.exit(0);
