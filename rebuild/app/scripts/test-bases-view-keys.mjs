// S1208 RX: the Bases view menu works from the keyboard. Its search field keeps the focus
// (typing filters), while Down/Up move the highlight through the views and Enter opens one.
import assert from 'node:assert/strict';
import {withBrowser,sleep} from './browser.mjs';
const source=`views:
  - type: table
    name: All projects
  - type: table
    name: By status
  - type: map
    name: Places
`;
await withBrowser(async({run,send,click,move,press,check})=>{
 const wait=async(test,label)=>{for(let i=0;i<150;i++){if(await test())return;await sleep(20);}assert.fail(label);};
 const state=()=>run(()=>({open:!!document.querySelector('.bases-view-menu'),view:document.querySelector('.bases-view-name span')?.textContent,
  selected:document.querySelector('.bases-view-menu .menu-item.selected')?.textContent??null,rows:[...document.querySelectorAll('.bases-view-menu .menu-item')].map(el=>el.textContent),
  focus:document.activeElement?.getAttribute('aria-label')??null,query:document.querySelector('input[aria-label="Search views"]')?.value??null}));
 const bytes=()=>run(async()=>{const{api}=await import('/src/api.ts');return api.readNote('Projects.base');});
 // Real key events with text, so the field types them (not Input.insertText).
 const type=async text=>{for(const ch of text){await send('Input.dispatchKeyEvent',{type:'keyDown',key:ch,text:ch,windowsVirtualKeyCode:ch.toUpperCase().charCodeAt(0)});await send('Input.dispatchKeyEvent',{type:'keyUp',key:ch,windowsVirtualKeyCode:ch.toUpperCase().charCodeAt(0)});}await sleep(30);};
 const openMenu=async()=>{
  await run(()=>document.addEventListener('pointerdown',()=>{window.vt={visible:0};let frame=0;requestAnimationFrame(function tick(){frame++;if(!vt.visible&&document.querySelector('.bases-view-menu'))vt.visible=frame;if(frame<6)requestAnimationFrame(tick);});},{once:true,capture:true}));
  await click('.bases-view-name');await sleep(150);
  const t=await run(()=>vt);check(t.visible>0&&t.visible<=2,`view menu drawn on frame ${t.visible}`);
  assert.equal(await run(()=>[...document.querySelectorAll('.menu')].some(el=>el.getAnimations().length>0)),false,'no menu animation');
 };
 await run(async source=>{const{api}=await import('/src/api.ts');await api.createNote('Projects.base',source);await ws.vault.refreshFiles();await ws.open('Projects.base');},source);
 await wait(async()=>(await state()).view==='All projects','base open');

 // Down then Enter opens the next view; the search field has the focus all along.
 await openMenu();
 let s=await state();
 check(s.focus==='Search views',`search field focused on open (${s.focus})`);
 check(s.selected==='All projects',`the current view is highlighted on open (${s.selected})`);
 await press('ArrowDown');s=await state();
 check(s.selected==='By status',`Down moves to "By status" (${s.selected})`);
 check(s.focus==='Search views','the field keeps the focus while Down moves');
 check(await run(()=>{const rows=[...document.querySelectorAll('.bases-view-menu .menu-item')];const bg=el=>getComputedStyle(el).backgroundColor;const lit=rows.filter(el=>!['rgba(0, 0, 0, 0)','transparent'].includes(bg(el)));return lit.length===1&&lit[0].textContent==='By status';}),'one highlight: the current view gives it up to the keyed row');
 await press('Enter');await wait(async()=>(await state()).view==='By status','Enter opens "By status"');
 s=await state();check(!s.open,'Enter closes the menu');check(s.view==='By status',`view is ${s.view}`);
 assert.equal(await bytes(),source,'switching views writes nothing');

 // Up from the current view goes back; Down skips the unsupported view and wraps past the search row.
 await openMenu();
 s=await state();check(s.selected==='By status',`reopened on the current view (${s.selected})`);
 await press('ArrowDown');s=await state();check(s.selected==='Add view',`Down skips the disabled "Places" (${s.selected})`);
 await press('ArrowDown');s=await state();check(s.selected==='All projects',`Down wraps to the first view, not the search row (${s.selected})`);
 await press('ArrowUp');s=await state();check(s.selected==='Add view',`Up wraps back (${s.selected})`);
 await press('ArrowUp');await press('ArrowUp');s=await state();check(s.selected==='All projects',`Up reaches "All projects" (${s.selected})`);
 await press('Enter');await wait(async()=>(await state()).view==='All projects','Enter opens "All projects"');

 // Typing still filters, and Enter opens the first match; Left/Right stay with the caret.
 await openMenu();await type('stat');
 s=await state();
 check(s.query==='stat',`typed into the field (${s.query})`);
 check(s.rows.filter(r=>r!=='Add view'&&r!=='').join('|')==='By status',`filtered to "By status" (${s.rows.join('|')})`);
 check(s.selected==='By status',`the first match is highlighted (${s.selected})`);
 await press('ArrowLeft');
 check(await run(()=>document.querySelector('input[aria-label="Search views"]').selectionStart)===3,'ArrowLeft moves the caret in the field');
 await press('Enter');await wait(async()=>(await state()).view==='By status','Enter opens the match');

 // Escape closes; the configure button still works by mouse.
 await openMenu();await press('Escape');check(!(await state()).open,'Escape closes the view menu');
 await openMenu();
 const row=await run(()=>{const el=[...document.querySelectorAll('.bases-view-menu .menu-item')].find(el=>el.textContent==='By status');const r=el.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2};});
 await move(row);await click('.bases-view-menu .is-current-view .bases-view-options');
 await wait(()=>run(()=>!!document.querySelector('.bases-config-menu')),'configure view opens by mouse');
 await press('Escape');
 assert.equal(await bytes(),source,'nothing written');

 const seen=()=>run(()=>{const menu=document.querySelector('.bases-view-menu'),row=menu.querySelector('.menu-item.selected');if(!row)return{selected:null,scrolls:menu.scrollHeight>menu.clientHeight};const m=menu.getBoundingClientRect(),r=row.getBoundingClientRect();
  return{selected:row.textContent,visible:r.top>=m.top-1&&r.bottom<=m.bottom+1,scrollTop:menu.scrollTop,scrolls:menu.scrollHeight>menu.clientHeight,search:(()=>{const f=menu.querySelector('input[aria-label="Search views"]').getBoundingClientRect();return f.top>=m.top-1;})()};});
 // RX_ONLY=exit|ime|scroll|prefix|inputs runs one of the review sections alone (to list each one's failures on old code).
 const only=process.env.RX_ONLY;
 // Review r1: the pointer leaving the menu keeps the highlight Enter will open.
 if(!only||only==='exit'){
 await wait(async()=>(await state()).view==='By status','still on "By status"');
 await openMenu();
 await move(await run(()=>{const el=[...document.querySelectorAll('.bases-view-menu .menu-item')].find(el=>el.textContent==='All projects');const r=el.getBoundingClientRect();return{x:r.x+40,y:r.y+r.height/2};}));
 s=await state();check(s.selected==='All projects',`hover highlights "All projects" (${s.selected})`);
 await move({x:900,y:700});s=await state();
 check(s.selected==='All projects',`the highlight stays after the pointer leaves (${s.selected})`);
 check(s.focus==='Search views','the field keeps the focus after the pointer leaves');
 await press('Enter');await wait(async()=>(await state()).view==='All projects','Enter after the pointer left opens "All projects"');
 }

 // Review r1: an input method's composition keeps its field, and its Escape stays with it.
 if(!only||only==='ime'){
 await openMenu();
 await run(()=>{const f=document.querySelector('input[aria-label="Search views"]');window.rxBlur=0;f.addEventListener('blur',()=>rxBlur++);});
 await send('Input.imeSetComposition',{text:'st',selectionStart:2,selectionEnd:2});await sleep(50);
 s=await state();
 check(s.open&&s.focus==='Search views'&&s.query==='st',`composing "st" keeps the menu and its focused field (${JSON.stringify([s.open,s.focus,s.query])})`);
 check(await run(()=>rxBlur)===0,'the composing field never loses the focus');
 check(s.rows.filter(r=>r!=='Add view'&&r!=='').join('|')==='All projects|By status|Places',`the preedit text does not filter yet (${s.rows.join('|')})`);
 await run(()=>addEventListener('keydown',e=>{if(e.key==='Escape')window.rxEscComposing=e.isComposing||e.keyCode===229;},{capture:true,once:true}));
 await press('Escape');s=await state();
 check(await run(()=>window.rxEscComposing)===true,'the Escape is reported as composing');
 check(s.open,'Escape while composing does not close the menu');
 await send('Input.insertText',{text:'st'});await sleep(80);
 s=await state();
 check(s.query==='st'&&s.rows.filter(r=>r!=='Add view'&&r!=='').join('|')==='By status',`committed text filters (${s.query}: ${s.rows.join('|')})`);
 check(s.selected==='By status',`and highlights the first match (${s.selected})`);
 await press('Enter');await wait(async()=>(await state()).view==='By status','Enter opens the committed match');
 assert.equal(await bytes(),source,'nothing written');
 }

 // Review r1: in a list taller than the menu, the keyed row is always in view.
 if(!only||only==='scroll'){
 const many=`views:\n${Array.from({length:50},(_,i)=>`  - type: table\n    name: View ${String(i+1).padStart(2,'0')}\n`).join('')}`;
 await run(async many=>{const{api}=await import('/src/api.ts');await api.createNote('Many.base',many);await ws.vault.refreshFiles();await ws.open('Many.base');},many);
 await wait(async()=>(await state()).view==='View 01','many-view base open');
 await openMenu();let v=await seen();check(v.scrolls,'the view list is taller than the menu');
 await press('ArrowUp');v=await seen();check(v.selected==='Add view'&&v.visible,`Up wraps to "Add view", in view (${JSON.stringify(v)})`);
 await press('ArrowUp');v=await seen();check(v.selected==='View 50'&&v.visible,`Up to "View 50", in view (${JSON.stringify(v)})`);
 await press('Enter');await wait(async()=>(await state()).view==='View 50','Enter opens "View 50"');
 await openMenu();v=await seen();check(v.selected==='View 50'&&v.visible&&v.scrollTop>0,`reopened on "View 50", scrolled into view (${JSON.stringify(v)})`);
 await press('ArrowDown');v=await seen();check(v.selected==='Add view'&&v.visible,`Down to "Add view", in view (${JSON.stringify(v)})`);
 await press('ArrowDown');v=await seen();check(v.selected==='View 01'&&v.visible&&v.search,`Down wraps to "View 01" with the search field in view (${JSON.stringify(v)})`);
 await press('Escape');
 }
 // Review r2: disabled views above the first enabled one; that row is still revealed.
 if(!only||only==='prefix'){
 const prefix=`views:\n${Array.from({length:45},(_,i)=>`  - type: map\n    name: Map ${String(i+1).padStart(2,'0')}\n`).join('')}  - type: table\n    name: Target\n  - type: table\n    name: Other\n`;
 await run(async prefix=>{const{api}=await import('/src/api.ts');await api.createNote('Prefix.base',prefix);await ws.vault.refreshFiles();await ws.open('Prefix.base');},prefix);
 await wait(async()=>(await state()).view==='Map 01','disabled-prefix base open');
 await openMenu();let v=await seen();check(v.scrolls&&v.selected===null,`opens with no highlight on the disabled current view (${JSON.stringify(v)})`);
 await press('ArrowDown');v=await seen();check(v.selected==='Target'&&v.visible,`Down reaches "Target" below the disabled views, in view (${JSON.stringify(v)})`);
 await press('ArrowUp');v=await seen();check(v.selected==='Add view'&&v.visible,`Up wraps to "Add view", in view (${JSON.stringify(v)})`);
 await press('ArrowDown');v=await seen();check(v.selected==='Target'&&v.visible,`Down wraps to "Target", in view (${JSON.stringify(v)})`);
 await press('Enter');await wait(async()=>(await state()).view==='Target','Enter opens "Target"');
 await openMenu();v=await seen();check(v.selected==='Target'&&v.visible,`reopened on "Target", in view (${JSON.stringify(v)})`);
 await press('Escape');
 }

 // Review r2: Bases inputs inside menus leave a composing Escape or Enter to the input method.
 if(!only||only==='inputs'){
 const filtered=`filters:\n  and:\n    - status == "active"\nviews:\n  - type: table\n    name: Main\n    order: [file.name, status]\n`;
 const read=()=>run(async()=>{const{api}=await import('/src/api.ts');return api.readNote('Inputs.base');});
 await run(async filtered=>{const{api}=await import('/src/api.ts');await api.createNote('Inputs.base',filtered);await ws.vault.refreshFiles();await ws.open('Inputs.base');},filtered);
 await wait(async()=>(await state()).view==='Main','inputs base open');
 const value='.bases-filter-editor [data-scope="all"] input[aria-label="Filter value"]';
 const field=sel=>run(sel=>{const f=document.querySelector(sel);return f?{value:f.value,focused:document.activeElement===f}:null;},sel);
 await click('.bases-toolbar [aria-label="Filter"]');await wait(()=>run(()=>!!document.querySelector('.bases-filter-menu')),'filter menu');
 await click(value);await press('End');await type('x');
 check((await field(value))?.value==='activex',`typed into the filter value (${JSON.stringify(await field(value))})`);
 await send('Input.imeSetComposition',{text:'ab',selectionStart:2,selectionEnd:2});await sleep(50);
 await press('Escape');await sleep(50);let f=await field(value);
 check(!!f&&f.value.startsWith('activex'),`a composing Escape keeps the typed value (${JSON.stringify(f)})`);
 check(await run(()=>!!document.querySelector('.bases-filter-menu')),'and keeps the filter menu open');
 await send('Input.imeSetComposition',{text:'ab',selectionStart:2,selectionEnd:2});await sleep(50);
 await press('Enter');await sleep(150);
 check(await read()===filtered,'a composing Enter does not commit the filter value');
 await send('Input.insertText',{text:'ab'});await sleep(50);f=await field(value);
 await press('Enter');await wait(async()=>(await read())!==filtered,'Enter after the commit saves the filter');
 check((await read()).includes(`status == "${f.value}"`),`the saved filter holds the committed value (${f.value})`);
 await press('Escape');await wait(()=>run(()=>!document.querySelector('.bases-filter-menu')),'filter menu closed');
 const saved=await read();
 await click('th[data-property="status"]','right');
 await click(await run(()=>{const el=[...document.querySelectorAll('.menu-item')].find(el=>el.textContent.includes('Edit property'));const r=el.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2};}));
 const name='input[aria-label="Display name"]';
 await wait(async()=>(await field(name))?.focused,'display name focused');
 await send('Input.imeSetComposition',{text:'Stage',selectionStart:5,selectionEnd:5});await sleep(50);
 await press('Enter');await sleep(150);
 check(!!(await field(name)),'a composing Enter keeps the display-name menu open');
 check(await read()===saved,'and writes nothing');
 await send('Input.insertText',{text:'Stage'});await sleep(50);
 await press('Enter');await wait(async()=>(await read()).includes('displayName: Stage'),'Enter after the commit saves the display name');
 check(!(await field(name)),'and closes the menu');
 }
 check(true,'Bases view menu: Down/Up/Enter from the search field, typing filters, configure by mouse, pointer exit, composition, scrolling');
});
