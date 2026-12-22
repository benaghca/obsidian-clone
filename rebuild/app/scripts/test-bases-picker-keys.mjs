// S1208 SC: the Filter menu's property picker and the Properties popover work from the keyboard,
// as the Bases view menu does since RX. Their search field keeps the focus (typing filters), while
// Down/Up move one highlight (shared with the pointer, kept in view), Enter picks the highlighted
// row and Escape closes the list. Keys that belong to an input method stay with it.
// Before, Down/Up did nothing in either field and Enter picked nothing.
import assert from 'node:assert/strict';
import {withBrowser,sleep} from './browser.mjs';
const extra=Array.from({length:24},(_,i)=>`prop${String(i+1).padStart(2,'0')}`);
const note=`---\nstatus: active\npriority: 2\ndue: 2026-12-11\n${extra.map(k=>`${k}: x`).join('\n')}\n---\nBody\n`;
// The saved filter uses a non-default operator, so a reset of the operator shows as well as a cleared value.
const source=`filters:\n  and:\n    - status != "archived"\nviews:\n  - type: table\n    name: Main\n    order: [file.name, status]\n`;
// A long Filter menu (it scrolls): two saved filters per property.
const longSource=`filters:\n  and:\n    - status != "archived"\n${extra.map(k=>`    - ${k} == "x"`).join('\n')}\n${extra.map(k=>`    - ${k} != "y"`).join('\n')}\nviews:\n  - type: table\n    name: Main\n    order: [file.name, status]\n`;
await withBrowser(async({run,send,click,move,press,check})=>{
 const wait=async(test,label)=>{for(let i=0;i<150;i++){if(await test())return;await sleep(20);}assert.fail(label);};
 const type=async text=>{for(const ch of text){await send('Input.dispatchKeyEvent',{type:'keyDown',key:ch,text:ch,windowsVirtualKeyCode:ch.toUpperCase().charCodeAt(0)});await send('Input.dispatchKeyEvent',{type:'keyUp',key:ch,windowsVirtualKeyCode:ch.toUpperCase().charCodeAt(0)});}await sleep(60);};
 const read=()=>run(async()=>{const{api}=await import('/src/api.ts');return api.readNote('Keys.base');});
 // The view's columns, from a flow list (as written here) or a block list (as Grove writes it).
 const order=async()=>{const t=await read(),flow=t.match(/order: \[(.*)\]/),block=t.match(/order:\n((?:[ \t]+- .*\n?)*)/);return (flow?flow[1].split(', '):block?block[1].trim().split('\n').map(l=>l.replace(/^\s*- /,'')):[]).join();};
 // WebKitGTK (the app's webview) sends a mousemove at the pointer's place, with no movement, when
 // the page scrolls or changes under a resting pointer, as it does when the keys scroll a list.
 // Chromium does not, so the test sends that event itself, to whatever is under the resting pointer.
 const still=pt=>run(pt=>{const el=document.elementFromPoint(pt.x,pt.y);el?.dispatchEvent(new MouseEvent('mousemove',{clientX:pt.x,clientY:pt.y,bubbles:true}));return !!el;},pt);
 const only=process.env.SC_ONLY;
 await run(async([note,source,longSource])=>{const{api}=await import('/src/api.ts');await api.createNote('Keyed note.md',note);await api.createNote('Keys.base',source);await api.createNote('Long.base',longSource);await ws.vault.refreshFiles();await ws.open('Keys.base');},[note,source,longSource]);
 await wait(()=>run(()=>!!document.querySelector('.bases-toolbar [aria-label="Filter"]')),'base open');

 // ---- The Filter menu's property picker ("Add filter" opens it on a new row).
 if(!only||only==='filter'){
 const picker=()=>run(()=>{const m=document.querySelector('.bases-filter-picker');if(!m)return{open:false,filterMenu:!!document.querySelector('.bases-filter-menu')};const sel=m.querySelector('.menu-item.selected'),f=m.querySelector('input[aria-label="Filter property search"]');
  const mr=m.getBoundingClientRect(),r=sel?.getBoundingClientRect();
  return{open:true,selected:sel?.querySelector('.menu-item-title')?.textContent??null,visible:!!r&&r.top>=mr.top-1&&r.bottom<=mr.bottom+1,scrolls:m.scrollHeight>m.clientHeight,
   rows:[...m.querySelectorAll('.menu-item .menu-item-title')].map(el=>el.textContent),focus:document.activeElement===f,query:f?.value,filterMenu:!!document.querySelector('.bases-filter-menu')};});
 const draftProperty=()=>run(()=>document.querySelector('.bases-filter-editor [data-scope="all"] [data-draft]')?.getAttribute('aria-label')??null);
 const openFilter=async()=>{await click('.bases-toolbar [aria-label="Filter"]');await wait(()=>run(()=>!!document.querySelector('.bases-filter-menu')),'filter menu');};
 const addFilter=async()=>{await click('.bases-filter-editor [data-scope="all"] .bases-filter-add [aria-label="Add filter"]');await wait(async()=>(await picker()).open,'property picker open');};
 await openFilter();
 await run(()=>{window.scDrawn=0;document.addEventListener('pointerdown',()=>{let frame=0;requestAnimationFrame(function tick(){frame++;if(!scDrawn&&document.querySelector('.bases-filter-picker'))scDrawn=frame;if(frame<6)requestAnimationFrame(tick);});},{once:true,capture:true});});
 await addFilter();
 const drawn=await run(()=>scDrawn);check(drawn>0&&drawn<=2,`the picker is drawn on frame ${drawn}`);
 let p=await picker();
 check(p.focus,'the picker\'s search field has the focus on open');
 check(p.selected===p.rows[0]&&p.selected!==null,`the chosen property ("${p.rows[0]}") is highlighted on open (${p.selected})`);
 await press('ArrowDown');p=await picker();
 check(p.selected===p.rows[1],`Down moves to "${p.rows[1]}" (${p.selected})`);
 check(p.focus,'the field keeps the focus while Down moves');
 await press('ArrowUp');await press('ArrowUp');p=await picker();
 check(p.selected===p.rows.at(-1)&&p.visible&&p.scrolls,`Up wraps to the last property, scrolled into view (${JSON.stringify([p.selected,p.visible,p.scrolls])})`);
 await press('ArrowDown');p=await picker();
 check(p.selected===p.rows[0]&&p.visible,`Down wraps to the first, in view (${p.selected})`);
 await type('prio');p=await picker();
 check(p.query==='prio'&&p.rows.join('|')==='priority',`typing filters to "priority" (${p.query}: ${p.rows.join('|')})`);
 check(p.selected==='priority',`the first match is highlighted (${p.selected})`);
 await press('ArrowLeft');
 check(await run(()=>document.querySelector('input[aria-label="Filter property search"]').selectionStart)===3,'ArrowLeft moves the caret in the field');
 await press('Enter');await wait(async()=>!(await picker()).open,'Enter closes the picker');
 p=await picker();
 check(p.filterMenu,'the filter menu stays open after picking');
 check(await draftProperty()==='priority',`Enter picks "priority" for the new filter (${await draftProperty()})`);
 // Escape closes the picker only.
 await click('.bases-filter-editor [data-scope="all"] [data-draft]');await wait(async()=>(await picker()).open,'picker reopened by click');
 p=await picker();check(p.selected==='priority',`reopened on the chosen "priority" (${p.selected})`);
 await press('Escape');p=await picker();
 check(!p.open&&p.filterMenu,`Escape closes the picker and keeps the filter menu (${JSON.stringify(p)})`);
 // The pointer stays on the Filter menu row it clicked to open the picker; WebKit's stationary
 // mousemove there, after each key, must not clear the picker's highlight.
 const opener=await run(()=>{const r=document.querySelector('.bases-filter-editor [data-scope="all"] [data-draft]').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2};});
 await click(opener);await wait(async()=>(await picker()).open,'picker reopened at a resting pointer');
 p=await picker();const from=p.rows.indexOf(p.selected);
 await press('ArrowUp');await still(opener);await press('ArrowUp');await still(opener);p=await picker();
 check(from>=2&&p.selected===p.rows[from-2],`Up twice with the pointer resting on the Filter menu keeps the keyed highlight (${p.rows[from]} -> ${p.selected})`);
 const keyed=p.selected;
 await press('Enter');await wait(async()=>!(await picker()).open,'Enter closes the picker');
 check(await draftProperty()===keyed,`Enter picks the keyed "${keyed}" (${await draftProperty()})`);
 // The pointer and the keys move one highlight; a click picks.
 await click('.bases-filter-editor [data-scope="all"] [data-draft]');await wait(async()=>(await picker()).open,'picker reopened');
 await move(await run(()=>{const el=[...document.querySelectorAll('.bases-filter-picker .menu-item')].find(el=>el.querySelector('.menu-item-title')?.textContent==='status');const r=el.getBoundingClientRect();return{x:r.x+60,y:r.y+r.height/2};}));
 p=await picker();check(p.selected==='status',`hover highlights "status" (${p.selected})`);
 await press('ArrowDown');p=await picker();check(p.selected===p.rows[p.rows.indexOf('status')+1],`Down goes on from the hovered row (${p.selected})`);
 check(await run(()=>[...document.querySelectorAll('.bases-filter-picker .menu-item')].filter(el=>!['rgba(0, 0, 0, 0)','transparent'].includes(getComputedStyle(el).backgroundColor)).length)===1,'one highlighted row: the chosen property gives its shading up to the keyed row');
 // The list scrolls (max 300px): bring "due" into view first, as a person would by scrolling.
 await click(await run(()=>{const el=[...document.querySelectorAll('.bases-filter-picker .menu-item')].find(el=>el.querySelector('.menu-item-title')?.textContent==='due');el.scrollIntoView({block:'nearest'});const r=el.getBoundingClientRect();return{x:r.x+60,y:r.y+r.height/2};}));
 await wait(async()=>!(await picker()).open,'a click closes the picker');
 check(await draftProperty()==='due',`a click picks "due" (${await draftProperty()})`);
 // An input method keeps its keys: composing Escape and Enter neither close nor pick.
 await click('.bases-filter-editor [data-scope="all"] [data-draft]');await wait(async()=>(await picker()).open,'picker reopened for IME');
 await run(()=>{const f=document.querySelector('input[aria-label="Filter property search"]');window.scBlur=0;f.addEventListener('blur',()=>scBlur++);});
 await send('Input.imeSetComposition',{text:'st',selectionStart:2,selectionEnd:2});await sleep(50);
 p=await picker();check(p.query==='st'&&p.rows.length>5,`the preedit text does not filter yet (${p.query}: ${p.rows.length} rows)`);
 await run(()=>addEventListener('keydown',e=>{if(e.key==='Escape')window.scEscComposing=e.isComposing||e.keyCode===229;},{capture:true,once:true}));
 await press('Escape');await sleep(50);p=await picker();
 check(await run(()=>window.scEscComposing)===true,'the Escape is reported as composing');
 check(p.open&&p.focus,`a composing Escape keeps the picker and its field (${JSON.stringify([p.open,p.focus,p.query])})`);
 await send('Input.imeSetComposition',{text:'st',selectionStart:2,selectionEnd:2});await sleep(50);
 await press('Enter');await sleep(80);p=await picker();
 check(p.open&&await draftProperty()==='due',`a composing Enter picks nothing (${JSON.stringify([p.open,await draftProperty()])})`);
 check(await run(()=>scBlur)===0,'the composing field never loses the focus');
 await send('Input.insertText',{text:'st'});await sleep(80);p=await picker();
 check(p.query==='st'&&p.rows.includes('status')&&p.selected===p.rows[0],`committed text filters and highlights the first match (${p.query}: ${p.rows.join('|')}; ${p.selected})`);
 await press('Escape');await press('Escape');
 await wait(()=>run(()=>!document.querySelector('.bases-filter-menu')),'filter menu closed');
 // A saved filter: accepting its own property again (Enter right away, or a click on the checked
 // row) keeps the filter as it is. It must not reset the operator "is not" or clear the value.
 const saved='.bases-filter-editor [data-scope="all"] .bases-filter-row button[aria-label="status"]:not([data-draft])';
 const savedRow=()=>run(()=>{const row=document.querySelector('.bases-filter-editor [data-scope="all"] .bases-filter-row');return row?[...row.querySelectorAll('button')].map(b=>b.getAttribute('aria-label')).slice(0,2).join(' ')+' '+row.querySelector('input[aria-label="Filter value"]')?.value:null;});
 await openFilter();await click(saved);await wait(async()=>(await picker()).open,'picker open on the saved filter');
 p=await picker();check(p.selected==='status',`the saved filter's picker opens on "status" (${p.selected})`);
 await press('Enter');await wait(async()=>!(await picker()).open,'Enter closes the saved filter\'s picker');await sleep(300);
 check(await read()===source,`Enter on the saved filter's own property leaves the file as it was (${JSON.stringify((await read()).split('\n')[2])})`);
 p=await picker();check(p.filterMenu&&(await savedRow())==='status is not archived',`the filter menu stays and the row still reads ${await savedRow()}`);
 // Each case on its own: put the saved filter back if the Enter case changed it.
 if(await read()!==source){await press('Escape');await run(async src=>{const{api}=await import('/src/api.ts');await api.writeNote('Keys.base',src);await ws.vault.refreshFiles();},source);await sleep(600);await openFilter();}
 await click(saved);await wait(async()=>(await picker()).open,'picker reopened on the saved filter');
 await click(await run(()=>{const el=[...document.querySelectorAll('.bases-filter-picker .menu-item')].find(el=>el.querySelector('.menu-item-title')?.textContent==='status');el.scrollIntoView({block:'nearest'});const r=el.getBoundingClientRect();return{x:r.x+60,y:r.y+r.height/2};}));
 await wait(async()=>!(await picker()).open,'a click on the checked row closes the picker');await sleep(300);
 check(await read()===source&&(await savedRow())==='status is not archived',`a click on the checked "status" keeps the saved filter too (${await savedRow()})`);
 await press('Escape');await wait(()=>run(()=>!document.querySelector('.bases-filter-menu')),'filter menu closed again');
 check(await read()===source,'the picker wrote nothing (the new filter is still a draft)');
 }

 // ---- The Properties popover: a checkbox per property, behind "Find or create...".
 if(!only||only==='properties'){
 const pop=()=>run(()=>{const m=document.querySelector('.bases-properties-popover');if(!m)return{open:false};const list=m.querySelector('.bases-property-list'),f=m.querySelector('input[aria-label="Find or create..."]');
  const lit=[...list.querySelectorAll('.bases-property-option.is-selected')],lr=list.getBoundingClientRect(),r=lit[0]?.getBoundingClientRect();
  return{open:true,selected:lit.map(el=>el.textContent),visible:!!r&&r.top>=lr.top-1&&r.bottom<=lr.bottom+1,scrolls:list.scrollHeight>list.clientHeight,
   rows:[...list.querySelectorAll('.bases-property-option')].map(el=>el.textContent),checked:[...list.querySelectorAll('.bases-property-option')].filter(el=>el.querySelector('input').checked).map(el=>el.textContent),
   focus:document.activeElement===f,query:f?.value,menuLit:[...m.querySelectorAll('.menu-item.selected')].map(el=>el.textContent)};});
 const openPop=async()=>{await click('.bases-toolbar [aria-label="Properties"]');await wait(async()=>(await pop()).open,'properties popover');};
 await openPop();
 let s=await pop();
 check(s.focus,'"Find or create..." has the focus on open');
 check(s.selected.length===1&&s.selected[0]===s.rows[0],`the first property is highlighted on open (${s.selected})`);
 await press('ArrowDown');s=await pop();
 check(s.selected.length===1&&s.selected[0]===s.rows[1],`Down moves to "${s.rows[1]}" (${s.selected})`);
 check(s.focus&&s.menuLit.length===0,`the field keeps the focus and no menu item below is highlighted (${JSON.stringify(s.menuLit)})`);
 await press('ArrowUp');await press('ArrowUp');s=await pop();
 check(s.selected[0]===s.rows.at(-1)&&s.visible&&s.scrolls,`Up wraps to the last property, scrolled into view (${JSON.stringify([s.selected,s.visible,s.scrolls])})`);
 await press('ArrowDown');s=await pop();
 check(s.selected[0]===s.rows[0]&&s.visible,`Down wraps to the first, in view (${s.selected})`);
 // Typing filters; Enter shows the highlighted property, as a click on it does, and the popover stays.
 await type('prio');s=await pop();
 check(s.query==='prio'&&s.rows.join('|')==='priority'&&s.selected[0]==='priority',`typing filters to "priority" and highlights it (${s.query}: ${s.rows.join('|')}; ${s.selected})`);
 await press('Enter');
 await wait(async()=>(await order())==='file.name,status,priority','Enter shows "priority" as a column');
 s=await pop();
 check(s.open&&s.focus&&s.checked.includes('priority')&&s.selected[0]==='priority',`the popover stays, the field keeps the focus and "priority" stays highlighted (${JSON.stringify([s.open,s.focus,s.checked,s.selected])})`);
 await press('Enter');
 await wait(async()=>(await order())==='file.name,status','Enter again hides "priority"');
 // A click still toggles, and leaves the keys working from the field.
 await press('Backspace');await press('Backspace');await press('Backspace');await press('Backspace');await sleep(60);
 await move(await run(()=>{const el=[...document.querySelectorAll('.bases-property-option')].find(el=>el.textContent==='due');const r=el.getBoundingClientRect();return{x:r.x+80,y:r.y+r.height/2};}));
 s=await pop();check(s.selected.length===1&&s.selected[0]==='due',`hover highlights "due" only (${s.selected})`);
 const duePoint=await run(()=>{const el=[...document.querySelectorAll('.bases-property-option')].find(el=>el.textContent==='due');const r=el.getBoundingClientRect();return{x:r.x+80,y:r.y+r.height/2};});
 await click(duePoint);
 await wait(async()=>(await order())==='file.name,status,due','a click shows "due"');
 s=await pop();check(s.open&&s.focus,`after a click the popover stays and the field has the focus (${JSON.stringify([s.open,s.focus])})`);
 await press('ArrowDown');s=await pop();check(s.selected[0]===s.rows[s.rows.indexOf('due')+1],`Down goes on from the clicked row (${s.selected})`);
 await press('ArrowDown');await still(duePoint);s=await pop();
 check(s.selected.length===1&&s.selected[0]===s.rows[s.rows.indexOf('due')+2],`with the pointer resting on "due", Down keeps the keyed highlight (${s.selected})`);
 // Showing a property moves its row up to the columns at the top of the list: the highlight follows
 // it and keeps it in view, so the next Enter never toggles a row out of sight. Hiding it again
 // sends it back to the bottom.
 for(let i=0;i<40&&(s=await pop()).selected[0]!==s.rows.at(-1);i++)await press('ArrowUp');
 const last=s.selected[0];check(last==='prop24'&&s.visible,`Up reaches the last property, "${last}", in view`);
 await press('Enter');await wait(async()=>(await order())==='file.name,status,due,prop24','Enter shows "prop24"');
 s=await pop();check(s.selected.join()==='prop24'&&s.rows.indexOf('prop24')<5&&s.visible,`shown, "prop24" moves to the top and stays highlighted, in view (${JSON.stringify([s.selected,s.rows.indexOf('prop24'),s.visible])})`);
 await press('Enter');await wait(async()=>(await order())==='file.name,status,due','Enter hides "prop24" again');
 s=await pop();check(s.selected.join()==='prop24'&&s.rows.at(-1)==='prop24'&&s.visible,`hidden, it goes back to the bottom, highlighted and in view (${JSON.stringify([s.selected,s.visible])})`);
 // One highlight between the list and the menu's own rows ("Hide all"), whichever way the pointer goes.
 const hideAll=await run(()=>{const el=[...document.querySelectorAll('.bases-properties-popover .menu-item')].find(el=>el.textContent.includes('Hide all'));const r=el.getBoundingClientRect();return{x:r.x+60,y:r.y+r.height/2};});
 const lit=x=>`${JSON.stringify(x.selected)} / ${JSON.stringify(x.menuLit)}`;
 const onlyHideAll=x=>x.selected.length===0&&x.menuLit.length===1&&x.menuLit[0].includes('Hide all');
 await move(hideAll);s=await pop();check(onlyHideAll(s),`hovering "Hide all" lights it alone (${lit(s)})`);
 const rowPoint=await run(()=>{const list=document.querySelector('.bases-property-list'),r=list.getBoundingClientRect();return{x:r.x+80,y:r.y+14};});
 const under=await run(pt=>document.elementFromPoint(pt.x,pt.y).closest('.bases-property-option')?.dataset.key,rowPoint);
 await move(rowPoint);s=await pop();check(s.selected.length===1&&s.selected[0]===under&&s.menuLit.length===0,`moving from "Hide all" onto "${under}" lights only "${under}" (${lit(s)})`);
 await move(hideAll);s=await pop();check(onlyHideAll(s),`moving back to "Hide all" lights it alone again (${lit(s)})`);
 // Leaving the menu and coming back to the very same point is a real move.
 const outside=await run(()=>{const r=document.querySelector('.bases-properties-popover').getBoundingClientRect();return{x:r.x-40,y:r.y+r.height-20};});
 await move(outside);s=await pop();check(s.menuLit.length===0,`leaving the menu clears "Hide all" (${lit(s)})`);
 await move(hideAll);s=await pop();check(onlyHideAll(s),`coming back to the same point lights "Hide all" again (${lit(s)})`);
 await press('ArrowDown');s=await pop();check(s.selected.length===1&&s.menuLit.length===0,`Down from the field takes the highlight back into the list (${lit(s)})`);
 // A write ends later than the keys and the pointer. Hold the next ones to see what its redraw does.
 const hold=()=>run(async()=>{const{api}=await import('/src/api.ts');window.scWrite??=api.writeNote;window.scGate=new Promise(r=>window.scOpen=r);api.writeNote=async(...a)=>{await window.scGate;return window.scWrite.apply(api,a);};});
 const release=()=>run(async()=>{const{api}=await import('/src/api.ts');window.scOpen();api.writeNote=window.scWrite;});
 // In the same popover: Enter shows "priority", the pointer goes to "Hide all" before the write ends,
 // and the redraw keeps "Hide all" as the only highlight.
 await type('prio');await hold();await press('Enter');await sleep(150);
 check(await order()==='file.name,status,due','the write is held');
 const hideAll2=await run(()=>{const el=[...document.querySelectorAll('.bases-properties-popover .menu-item')].find(el=>el.textContent.includes('Hide all'));const r=el.getBoundingClientRect();return{x:r.x+60,y:r.y+r.height/2};});
 await move(hideAll2);s=await pop();check(onlyHideAll(s),`during the write, "Hide all" is lit alone (${lit(s)})`);
 await release();await wait(async()=>(await order())==='file.name,status,due,priority','the held write shows "priority"');await sleep(250);
 s=await pop();check(onlyHideAll(s)&&s.checked.includes('priority'),`after the write's redraw, "Hide all" is still the only highlight (${lit(s)}; ${s.checked})`);
 await press('ArrowDown');await press('Enter');await wait(async()=>(await order())==='file.name,status,due','Enter hides "priority" again');
 // Another menu opened before the write ends keeps its own keyed highlight.
 await hold();await press('Enter');await sleep(150);
 await press('Escape');await wait(async()=>!(await pop()).open,'Escape closes the popover during the write');
 await click('.bases-toolbar [aria-label="Sort"]');await wait(()=>run(()=>!!document.querySelector('.bases-sort-menu')),'sort menu open');
 await press('ArrowDown');await press('ArrowDown');
 const sortLit=()=>run(()=>[...document.querySelectorAll('.bases-sort-menu .menu-item.selected')].map(el=>el.textContent));
 const keyedSort=await sortLit();check(keyedSort.length===1,`Down highlights an item in the Sort menu (${keyedSort})`);
 await release();await wait(async()=>(await order())==='file.name,status,due,priority','the held write ends with the Sort menu open');await sleep(250);
 check(JSON.stringify(await sortLit())===JSON.stringify(keyedSort),`the closed popover's write leaves the Sort menu's highlight alone (${JSON.stringify(await sortLit())})`);
 await press('Escape');await wait(()=>run(()=>!document.querySelector('.bases-sort-menu')),'sort menu closed');
 await openPop();await type('prio');await press('Enter');await wait(async()=>(await order())==='file.name,status,due','"priority" hidden again');
 for(let i=0;i<4;i++)await press('Backspace');await sleep(60);
 // An input method keeps its keys.
 const before=await read();
 await send('Input.imeSetComposition',{text:'st',selectionStart:2,selectionEnd:2});await sleep(50);
 await press('Enter');await sleep(150);s=await pop();
 check(s.open&&await read()===before,`a composing Enter toggles nothing (${JSON.stringify([s.open])})`);
 await send('Input.imeSetComposition',{text:'st',selectionStart:2,selectionEnd:2});await sleep(50);
 await press('Escape');await sleep(50);s=await pop();
 check(s.open&&s.focus,`a composing Escape keeps the popover and its field (${JSON.stringify([s.open,s.focus])})`);
 await send('Input.insertText',{text:'st'});await sleep(80);s=await pop();
 check(s.query==='st'&&s.selected[0]===s.rows[0]&&s.rows.includes('status'),`committed text filters and highlights the first match (${s.query}: ${s.rows.join('|')}; ${s.selected})`);
 await press('Escape');s=await pop();check(!s.open,'Escape closes the popover');
 }
 // ---- A long, scrolled Filter menu: accepting a filter's own property closes only the picker.
 // The Filter menu is the same one, at the same scroll, with the focus on that property button.
 if(!only||only==='long'){
 await run(()=>ws.open('Long.base'));await wait(()=>run(()=>(ws.active?.path??ws.active?.viewFile)==='Long.base'&&!!document.querySelector('.bases-toolbar [aria-label="Filter"]')),'Long.base open');await sleep(300);
 await click('.bases-toolbar [aria-label="Filter"]');await wait(()=>run(()=>!!document.querySelector('.bases-filter-menu')),'filter menu');
 // The rows scroll inside the menu's filter editor.
 const state=()=>run(()=>{const m=document.querySelector('.bases-filter-menu .bases-filter-editor'),f=document.activeElement;return{dims:m&&[m.scrollHeight,m.clientHeight,m.querySelectorAll('.bases-filter-row').length],last:f===[...document.querySelectorAll('.bases-filter-editor [data-scope="all"] .bases-filter-row button[aria-label="prop24"]')].at(-1),same:m===window.scMenu,scroll:m?.scrollTop,scrolls:!!m&&m.scrollHeight>m.clientHeight,picker:!!document.querySelector('.bases-filter-picker'),focus:f?.getAttribute('aria-label'),inMenu:!!m?.contains(f)};});
 const lastButton='.bases-filter-editor [data-scope="all"] .bases-filter-row button[aria-label="prop24"]';
 await run(()=>{const m=document.querySelector('.bases-filter-menu .bases-filter-editor');m.scrollTop=m.scrollHeight;window.scMenu=m;window.scScroll=m.scrollTop;});
 let st=await state();check(st.scrolls&&st.scroll>0,`the Filter menu scrolls, and is scrolled to its last rows (${st.scroll}; ${JSON.stringify(st.dims)})`);
 const keepScroll=st.scroll;
 for(const how of ['Enter at once','typing "prop24", then Enter']){
  await click(await run(sel=>{const r=[...document.querySelectorAll(sel)].at(-1).getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2};},lastButton));await wait(()=>run(()=>!!document.querySelector('.bases-filter-picker')),'picker on prop24');
  if(how!=='Enter at once')await type('prop24');
  const sel=await run(()=>document.querySelector('.bases-filter-picker .menu-item.selected .menu-item-title')?.textContent);
  check(sel==='prop24',`${how}: the picker highlights the filter's own "prop24" (${sel})`);
  await press('Enter');await wait(()=>run(()=>!document.querySelector('.bases-filter-picker')),'the picker closes');await sleep(300);
  st=await state();
  check(st.same&&st.scroll===keepScroll,`${how}: the same Filter menu stays, at its scroll (${JSON.stringify([st.same,st.scroll,keepScroll])})`);
  check(st.last&&st.inMenu,`${how}: the focus is on that last row's "prop24" button (${st.focus})`);
  check(await run(async()=>{const{api}=await import('/src/api.ts');return api.readNote('Long.base');})===longSource,`${how}: Long.base is unchanged`);
 }
 await press('Escape');
 }
 check(true,'Filter property picker and Properties popover: Down/Up/Enter/Escape from the search field');
});
