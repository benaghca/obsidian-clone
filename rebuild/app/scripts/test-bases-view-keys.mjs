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
 check(true,'Bases view menu: Down/Up/Enter from the search field, typing filters, configure by mouse');
});
