import { TYPE_ICONS, typeItems } from "../editor/propertyFields";
import type { PropertyType } from "../editor/frontmatter";
import { h } from "../shell/dom";
import { icon, type IconName } from "../shell/icons";
import { clearMenuHighlight, closeMenu, composing, pointerMoved, SEPARATOR, showMenu, type MenuItems } from "../shell/menu";
import type { Workspace } from "../workspace";
import { baseModel, noteKey, propertyId, viewGlyph } from "./model";
import { addView, writeFilters, writeTop, writeView, type Sort } from "./write";
import { filterMenu } from "./filterMenu";
import { drag, dropSlot, reordered } from "./drag";
import { resultsMenu, type ShownTable } from "./results";
import { newRow, rowSeed } from "./newRow";
import { mapping, readYaml, type Yaml } from "./yaml";
import { menuInputEscape } from "./menuInput";
import { configureView } from "./config";
import { writeViewSetting } from "./groups";
import { SUMMARY_NAMES, summaryFor } from "./summaries";
import { groupMenu, hideGroup, type GroupMenuHost } from "./groupMenu";
import { parseManual, type RowGroup } from "./groups";
type Model = ReturnType<typeof baseModel>;
const same = (a: string, b: string) => noteKey(a) === noteKey(b);
const sortsOf = (base: Model): Sort[] => base.sorts.map(s => ({property:s.property,direction:s.direction === 1 ? "ASC" : "DESC"}));
/** Where a base's YAML is read from and written to: a .base file, or a ```base block in a note. */
export interface BaseFile { read(): Promise<string>; write(text: string): Promise<void> }
/** What the Group menu reads from the drawn view (groups.ts). */
export interface GroupState { groups(): readonly RowGroup[]; hiddenRows(): number }
export function baseMenus(ws: Workspace, file: BaseFile, current: () => Model, types: () => Map<string, PropertyType>, error: (e: unknown) => void, changed: (index?: number) => Promise<void>, table: () => ShownTable, search: (query: string) => void, inferred: (key: string) => PropertyType, grouping: GroupState, exportView: () => void) {
  let writing = Promise.resolve(), gone = false;
  const save = (change: (source: string, base: Model) => string, done?: () => void, select?: (base: Model) => number) => {
    const index = current().viewIndex;
    writing = writing.then(async () => {
      const source = await file.read(), base = baseModel(source, index), next = change(source, base);
      if (next !== source) {
        // Text Grove couldn't read again is never written: the base would not open.
        try { readYaml(next); } catch (e) { throw Error(`This change can't be saved in this base: ${e instanceof Error ? e.message : String(e)}`); }
        await file.write(next);
      }
      if (!gone) { await changed(select?.(base)); done?.(); }
    }).catch(error);
    return writing;
  };
  const write = (key: "sort" | "order", change: (base: Model) => Sort[] | string[], done?: () => void) => save((source, base) => writeView(source, key, change(base), base.viewIndex), done);
  const keys = () => {
    const seen = new Set<string>();
    return [...current().columns, "file.name", "file.ctime", "file.ext", "file.folder", "file.mtime", "file.path", "file.size", "file.tags", ...types().keys(), ...current().formulaNames].filter(key => { const id = noteKey(key); if (seen.has(id)) return false; seen.add(id); return true; });
  };
  const kind = (key: string) => key.startsWith("formula.") ? "square-function" : key === "file.name" ? "info" : TYPE_ICONS[types().get(noteKey(key)) ?? (key === "file.size" ? "number" : /file\.[cm]time/.test(key) ? "datetime" : key === "file.tags" ? "tags" : "text")];
  const button = (name: string, glyph: IconName, run: () => void) => h("button", {type:"button","aria-label":name,onclick:(e:MouseEvent)=>{e.stopPropagation();run();}},icon(glyph),name);
  function sortMenu(at: HTMLElement, refresh = false) {
    const base = current();
    const items: MenuItems = [{title:"Sort by",label:true}];
    base.sorts.forEach((sort,i)=>{
      const direction=sort.direction===1?"ASC":"DESC", type=types().get(noteKey(sort.property))??(/file\.[cm]time/.test(sort.property)?"datetime":sort.property==="file.size"?"number":"text");
      const numeric=type==="number", date=["date","datetime"].includes(type);
      const label=(asc:boolean)=>date?asc?"Old to new":"New to old":numeric?asc?"0 → 1":"1 → 0":asc?"A → Z":"Z → A";
      const property = button(base.label(sort.property),sort.property==="file.name"?"text":kind(sort.property),()=>{const r=property.getBoundingClientRect();showMenu(keys().map(key=>({title:base.label(key),icon:key==="file.name"?"text":kind(key),action:()=>write("sort",b=>sortsOf(b).map((s,n)=>n===i?{...s,property:key}:s),()=>sortMenu(at,true))})),{x:r.x,y:r.bottom});});
      const toggle = button(label(direction==="ASC"),"chevrons-up-down",()=>showMenu((["ASC","DESC"] as const).map(d=>({title:label(d==="ASC"),checked:d===direction,action:()=>write("sort",b=>sortsOf(b).map((s,n)=>n===i?{...s,direction:d}:s),()=>sortMenu(at,true))})),toggle));
      const remove = button("Remove sort","trash-2",()=>write("sort",b=>sortsOf(b).filter((_,n)=>n!==i),()=>sortMenu(at,true)));
      property.append(icon("chevrons-up-down"));toggle.replaceChildren(h("span",null,label(direction==="ASC")),icon("chevrons-up-down"));remove.replaceChildren(icon("trash-2"));
      const grip=h("span",{class:"bases-sort-grip","aria-label":"Reorder sort"},icon("grip-vertical",16));
      const row=h("div",{class:"bases-sort-row"},grip,property,toggle,remove);
      grip.addEventListener("pointerdown",e=>{
        if(e.button!==0)return;let slot:number|null=null, moved=false;
        const rows=()=>[...document.querySelectorAll<HTMLElement>(".bases-sort-row")];
        const clear=()=>rows().forEach(row=>row.classList.remove("drop-before","drop-after"));
        drag(e,event=>{moved ||= Math.abs(event.clientY-e.clientY)>4;clear();slot=dropSlot(rows(),event.clientX,event.clientY,true);if(moved&&slot!==null){const list=rows();list[Math.min(slot,list.length-1)].classList.add(slot===list.length?"drop-after":"drop-before");}},(cancelled,event)=>{
          clear();if(event)slot=dropSlot(rows(),event.clientX,event.clientY,true);
          if(!cancelled&&moved&&slot!==null){const before=slot;write("sort",b=>reordered(sortsOf(b),b.sorts.findIndex(s=>same(s.property,sort.property)),before),()=>sortMenu(at,true));}
        });
      });
      items.push({title:`Sort ${sort.property}`,content:row});
    });
    items.push(SEPARATOR,{title:"Add sort",icon:"plus",action:()=>showMenu(keys().filter(key=>!base.sorts.some(s=>same(s.property,key))).map(key=>({title:base.label(key),icon:kind(key),action:()=>write("sort",b=>[...sortsOf(b),{property:key,direction:"ASC"}],()=>sortMenu(at,true))})),at)});
    // A write completion rebuilds a menu at the same anchor; close first to avoid toggling it off.
    if(refresh)closeMenu();showMenu(items,at,{className:"bases-sort-menu",align:"right"});
  }
  function properties(at: HTMLElement, refresh = false) {
    const search=h("input",{type:"search",placeholder:"Find or create...","aria-label":"Find or create..."});
    const list=h("div",{class:"bases-property-list"});
    // One highlight, moved by the pointer and by Down/Up in the field (kept in view); Enter toggles
    // the highlighted row as a click does. The menu keeps Escape, and an input method its keys.
    // It is shared with the menu's rows below ("Hide all"): lighting one clears the other.
    let lit:string|undefined;
    const light=(row?:HTMLElement,reveal=false)=>{for(const r of list.children)r.classList.toggle("is-selected",r===row);lit=row?.dataset.key;if(row)clearMenuHighlight(list);if(reveal)row?.scrollIntoView({block:"nearest"});};
    const draw=(keep=false)=>{
      list.replaceChildren(...keys().filter(key=>current().label(key).toLowerCase().includes(search.value.toLowerCase())).map(key=>{
        const check=h("input",{type:"checkbox","aria-label":current().label(key)});check.checked=current().columns.some(k=>same(k,key));
        // The write ends later: by then this popover may be closed (nothing to redraw).
        const toggle=()=>write("order",b=>b.columns.some(k=>same(k,key))?b.columns.filter(k=>!same(k,key)):[...b.columns,key],()=>{if(list.isConnected)draw(true);});
        check.addEventListener("change",toggle);
        const row=h("label",{class:`bases-property-option${check.checked?"":" is-unchecked"}`,"data-key":key,onmousedown:(e:MouseEvent)=>e.stopPropagation(),onclick:(e:MouseEvent)=>e.stopPropagation(),onmousemove:(e:MouseEvent)=>{if(pointerMoved(e)){e.stopPropagation();if(lit!==key)light(row);}}},check,icon(kind(key)),h("span",null,current().label(key)),icon("chevron-right"));
        return row;
      }));
      // A redraw after a write keeps the highlight where it is now: on the toggled row, which may
      // have moved (a shown property joins the columns at the top), so kept in view; or on none,
      // when the pointer has since gone to "Hide all". While searching, on the first match.
      const rows=[...list.children] as HTMLElement[];
      light(keep?rows.find(r=>r.dataset.key===lit):rows[0],true);
      // A click put the focus on its checkbox, which this redraw removed: the field takes it back.
      if(list.isConnected&&document.activeElement!==search)search.focus({preventScroll:true});
    };
    search.addEventListener("keydown",e=>{
      if(composing(e))return;
      const rows=[...list.children] as HTMLElement[],i=rows.findIndex(r=>r.dataset.key===lit);
      if((e.key==="ArrowDown"||e.key==="ArrowUp")&&rows.length){e.preventDefault();light(rows[e.key==="ArrowDown"?(i+1)%rows.length:i<=0?rows.length-1:i-1],true);}
      else if(e.key==="Enter"&&i>=0){e.preventDefault();rows[i].querySelector("input")!.click();}
    });
    search.addEventListener("input",()=>draw());draw();
    const content=h("div",{class:"bases-properties-menu",onclick:(e:MouseEvent)=>e.stopPropagation()},h("div",{class:"bases-search"},icon("search",14),search),list);
    if(refresh)closeMenu();showMenu([{title:"Properties",content},{title:"Add formula",icon:"plus",disabled:true},{title:"Hide all",icon:"eye-off",action:()=>write("order",()=>[],()=>properties(at,true))}],at,{className:"bases-properties-popover",align:"right"});
    content.closest(".menu")?.addEventListener("mousemove",e=>{if(pointerMoved(e as MouseEvent)&&!content.contains(e.target as Node))light();});
    search.focus();
  }
  const hide=(key:string)=>write("order",b=>b.columns.filter(k=>!same(k,key)));
  function header(e: MouseEvent,key: string) {
    e.preventDefault();
    const sort=(direction:Sort["direction"])=>write("sort",b=>[{property:key,direction},...sortsOf(b).filter(s=>!same(s.property,key))]);
    const group=(direction?: "ASC"|"DESC")=>save((source,b)=>writeViewSetting(source,"groupBy",direction?{property:propertyId(key),direction}:undefined,b.viewIndex));
    const summarize=(name?:string)=>save((source,b)=>{
      const choices={...mapping(b.view.summaries)};delete choices[key];delete choices[propertyId(key)];delete choices[noteKey(key)];
      if(name)choices[propertyId(key)]=name;
      return writeViewSetting(source,"summaries",Object.keys(choices).length?choices:undefined,b.viewIndex);
    });
    const activeGroup=!!current().groupBy&&same(current().groupBy!.property,key), manual=activeGroup&&!!parseManual(current().view.groupBy);
    const summaryItems=():MenuItems=>[
      {title:"None",checked:!summaryFor(current().summaryPlan,key),action:()=>summarize()},
      ...SUMMARY_NAMES.map(name=>({title:name,checked:summaryFor(current().summaryPlan,key)?.toLowerCase()===name.toLowerCase(),action:()=>summarize(name)})),
      current().summaryPlan.custom.size>0&&SEPARATOR,
      // A custom summary is saved by its name; `custom.` only when the name is also a built-in's.
      ...[...current().summaryPlan.custom.keys()].map(name=>{const id=SUMMARY_NAMES.some(n=>n.toLowerCase()===name.toLowerCase())?`custom.${name}`:name;return {title:`Custom: ${name}`,checked:[id,`custom.${name}`].includes(summaryFor(current().summaryPlan,key)??""),action:()=>summarize(id)};}),
    ];
    showMenu([{title:"Hide column",icon:"eye-off",action:()=>hide(key)},{title:"Summarize...",icon:"sigma",submenu:summaryItems},{title:"Group by this property",icon:"group",checked:activeGroup,action:()=>group("ASC")},activeGroup&&{title:"Group A → Z",checked:!manual&&current().groupBy!.direction==="ASC",action:()=>group("ASC")},activeGroup&&{title:"Group Z → A",checked:!manual&&current().groupBy!.direction==="DESC",action:()=>group("DESC")},activeGroup&&{title:"Clear grouping",action:()=>group()},SEPARATOR,{title:"Sort A → Z",icon:"arrow-down-a-z",checked:current().sorts.some(s=>same(s.property,key)&&s.direction===1),action:()=>sort("ASC")},{title:"Sort Z → A",icon:"arrow-up-z-a",checked:current().sorts.some(s=>same(s.property,key)&&s.direction===-1),action:()=>sort("DESC")},current().sorts.some(s=>same(s.property,key)) && {title:"Clear sort",icon:"list-x",danger:true,action:()=>write("sort",b=>sortsOf(b).filter(s=>!same(s.property,key)))},SEPARATOR,{title:"Edit property...",icon:"pen-line",action:()=>editProperty({x:e.clientX,y:e.clientY},key)},SEPARATOR,
      // A note property's type is the vault's (types.json), shared with the Properties block and view; file and formula columns have none to choose.
      /^(file|formula)\./.test(key)?{title:"Property type",icon:"type",disabled:true}:{title:"Property type",icon:"type",submenu:()=>typeItems(noteKey(key),inferred(key),ws.propertyHost)}],{x:e.clientX,y:e.clientY});
  }
  /** The column's display name (`properties.<id>.displayName` in the YAML); empty gives back the default. */
  function editProperty(at:{x:number;y:number},key:string) {
    const label=current().label(key);
    const input=h("input",{type:"text","aria-label":"Display name",placeholder:label,value:label,spellcheck:"false"}),shown=input.value;
    let done=false;
    const commit=()=>{
      const name=input.value.trim();if(done||input.value===shown||name===current().label(key))return;done=true;
      save((source,b)=>{
        const props={...mapping(b.root.properties)},id=[propertyId(key),key,noteKey(key)].find(k=>Object.hasOwn(props,k))??propertyId(key),config={...mapping(props[id])};
        if(name)config.displayName=name;else delete config.displayName;
        if(Object.keys(config).length)props[id]=config;else delete props[id];
        return writeTop(source,"properties",Object.keys(props).length?props as Yaml:undefined);
      });
    };
    input.addEventListener("blur",commit);
    input.addEventListener("keydown",e=>{if(e.key==="Enter"&&!composing(e)){e.preventDefault();commit();closeMenu();}});
    const content=h("div",{class:"bases-results-limit bases-edit-property",onclick:(e:MouseEvent)=>e.stopPropagation()},h("span",null,"Display name"),input);
    const cleanup=menuInputEscape(content);
    showMenu([{title:"Display name",content}],at,{className:"bases-edit-property-menu"});
    if(!content.isConnected)cleanup();else{input.focus();input.select();}
  }
  function views(at: HTMLElement) {
    const configure=()=>configureView(at,current(),(key,value)=>save((source,b)=>writeView(source,key,value,b.viewIndex)),()=>draw(true));
    const search=h("input",{type:"search",placeholder:"Search...","aria-label":"Search views","data-menu-keys":""});
    const content=h("div",{class:"bases-search",onclick:(e:MouseEvent)=>e.stopPropagation()},icon("search",14),search);
    const draw=(refresh=false)=>{
      const base=current();
      if(refresh)closeMenu();
      const shown=base.views.flatMap((v,i)=>{
        const title=typeof mapping(v).name==="string"?String(mapping(v).name):"View";
        if(!title.toLowerCase().includes(search.value.toLowerCase()))return [];
        const viewType = mapping(v).type;
        return [{title,content:h("div",{class:`bases-view-option${i===base.viewIndex?" is-current-view":""}`},icon(viewGlyph(String(viewType ?? "")),14),h("span",{class:"menu-item-title"},title),h("button",{class:"bases-view-options",type:"button","aria-label":"Configure view",onclick:(e:MouseEvent)=>{e.stopPropagation();if(i===current().viewIndex)configure();else void changed(i).then(configure);}},icon("chevron-right",14))),disabled:viewType!=null&&viewType!=="table"&&viewType!=="cards"&&viewType!=="kanban"&&viewType!=="list"&&viewType!=="board",action:()=>void changed(i)}];
      });
      // The keys start on the current view; while searching, on the first view that matches.
      const start=search.value?shown.findIndex(v=>!v.disabled):shown.findIndex(v=>v.content.classList.contains("is-current-view"));
      showMenu([{title:"Search views",content},...shown,SEPARATOR,{title:"Add view",icon:"plus",action:()=>{
        save((source,b)=>{
          const names=new Set(b.views.map(v=>mapping(v).name));let n=0;while(names.has(n?`View ${n}`:"View"))n++;
          return addView(source,n?`View ${n}`:"View");
        },configure,b=>b.views.length);
      }}],at,{className:"bases-view-menu",selected:start<0?undefined:start+1});search.focus({preventScroll:true});
    };
    // Redrawing remounts the field, which would break an input method's composition:
    // filter on committed text only (compositionend, or an input outside composition).
    let query="";const filter=()=>{if(search.value!==query){query=search.value;draw(true);}};
    search.addEventListener("input",e=>{if(!(e as InputEvent).isComposing)filter();});search.addEventListener("compositionend",filter);draw();
  }
  function filters(at: HTMLElement) {
    filterMenu({filters:local=>local?current().view.filters:current().root.filters,
      write:(local,change,done)=>save((source,b)=>writeFilters(source,change(local?b.view.filters:b.root.filters),local?b.viewIndex:undefined),done),
      keys,label:key=>current().label(key),kind,type:key=>types().get(noteKey(key))??(key==="file.size"?"number":"text")},at);
  }
  const groupHost: GroupMenuHost = {current,groups:()=>grouping.groups(),keys,kind,type:key=>types().get(noteKey(key))??(key==="file.size"?"number":/file\.[cm]time/.test(key)?"datetime":key==="file.tags"?"tags":"text"),save:(change,done)=>save(change,done)};
  /** A group heading's context menu. */
  const groupHeading=(e: MouseEvent,g: RowGroup)=>showMenu([{title:"Hide group",icon:"eye-off",action:()=>hideGroup(groupHost,g)}],{x:e.clientX,y:e.clientY});
  /** "Group · status · Manual" on the toolbar button (the detail is hidden in an embed's compact toolbar). */
  const groupDetail=(base: Model)=>base.groupBy?`${base.label(base.groupBy.property)}${parseManual(base.view.groupBy)?" · Manual":""}`:"";
  const baseLimit=()=>{const value=current().view.limit;return typeof value==="number"?value:undefined;};
  let buttons: HTMLElement[] | null = null;
  function toolbar() {
    const base=current();
    if (buttons) {
      buttons[0].querySelector("span")!.textContent = base.name;
      buttons[1].querySelector("span")!.textContent = `${base.results} results`;
      const hidden=grouping.hiddenRows();buttons[1].title=hidden?`${hidden} in hidden groups`:"";
      const grouped=buttons[2].querySelector('[aria-label="Group"]')!;grouped.classList.toggle("is-active",!!base.groupBy);grouped.querySelector(".bases-group-detail")!.textContent=groupDetail(base);
      const sort=buttons[2].querySelector("button")!;sort.classList.toggle("is-active",!!base.sorts.length);
      sort.querySelector(".bases-badge")?.remove();if(base.sorts.length)sort.append(h("span",{class:"bases-badge"},String(base.sorts.length)));
      buttons[2].querySelector('[aria-label="Filter"]')!.classList.toggle("is-active",base.filtered);
      return buttons;
    }
    const view=h("button",{type:"button",class:"bases-view-name","aria-label":"View",onclick:()=>views(view)},icon(viewGlyph(base.type)),h("span",null,base.name),icon("chevrons-up-down"));
    const count=h("button",{type:"button",class:"bases-count","aria-label":"Results",onclick:()=>resultsMenu(count,baseLimit(),current().total,table,exportView,value=>save((source,b)=>writeView(source,"limit",value,b.viewIndex)))},icon("text-align-start"),h("span",null,`${base.results} results`));
    const sort=button("Sort","arrow-up-narrow-wide",()=>sortMenu(sort));sort.classList.toggle("is-active",!!base.sorts.length);if(base.sorts.length)sort.append(h("span",{class:"bases-badge"},String(base.sorts.length)));
    const grouped=button("Group","group",()=>groupMenu(grouped,groupHost));grouped.classList.toggle("is-active",!!base.groupBy);grouped.append(h("span",{class:"bases-group-detail"},groupDetail(base)));
    const filter=button("Filter","list-filter",()=>filters(filter));filter.classList.toggle("is-active",base.filtered);
    const props=button("Properties","list",()=>properties(props));
    // Search: an icon that opens a text box. Typing filters the rows shown (view.ts); it writes nothing.
    const find=h("input",{type:"search",class:"bases-search-input",placeholder:"Search...","aria-label":"Search results",spellcheck:"false"});find.hidden=true;
    const close=()=>{if(find.value)search(find.value="");find.hidden=true;finder.classList.remove("is-active");};
    const finder=h("button",{type:"button",class:"bases-search-toggle","aria-label":"Search",onclick:(e:MouseEvent)=>{e.stopPropagation();if(find.hidden){find.hidden=false;find.focus();}else if(find.value)find.focus();else close();}},icon("search"));
    find.addEventListener("input",()=>{finder.classList.toggle("is-active",!!find.value);search(find.value);});
    find.addEventListener("keydown",e=>{if(e.key==="Escape"){e.preventDefault();e.stopPropagation();close();finder.focus();}});
    find.addEventListener("focusout",e=>{if(!find.value&&e.relatedTarget!==finder)find.hidden=true;});
    const create=button("New","plus",()=>void newRow(ws,rowSeed(current().columns,[current().root.filters,current().view.filters],types())).catch(error));
    return buttons = [view,count,h("div",{class:"bases-toolbar-actions"},sort,grouped,filter,props,h("div",{class:"bases-toolbar-search"},finder,find),create)];
  }
  const size=(key:string,width?:number)=>save((source,b)=>{
    const sizes={...b.sizes}, id=propertyId(key);delete sizes[key];delete sizes[id];
    if(width!==undefined)sizes[id]=Math.max(40,width);
    return writeView(source,"columnSize",Object.keys(sizes).length?sizes:undefined,b.viewIndex);
  });
  return {toolbar,header,groupHeading,groupHost,size,order:(change:(keys:string[])=>string[])=>write("order",b=>change(b.columns)),dispose(){gone=true;}};
}
