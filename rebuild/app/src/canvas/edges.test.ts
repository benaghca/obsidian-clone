import { afterEach, expect, test, vi } from "vitest";
import { canvasEdges } from "./edges";
import { canvasWork } from "./work";
import { edgeCurve, type CanvasEdge, type CanvasNode } from "./model";
import { clippedEdge, edgeTiles } from "./edgeClip";
afterEach(() => vi.unstubAllGlobals());
class ElementStub {
  attrs = new Map<string,string>(); classes = new Set<string>(); children: ElementStub[] = []; parentElement: ElementStub | null = null; style = {}; textContent = "";
  get parentNode() { return this.parentElement; }
  set className(value: string) { this.classes = new Set(value.split(" ")); }
  classList = { add: (v: string) => this.classes.add(v), contains: (v: string) => this.classes.has(v), toggle: (v: string, on: boolean) => on ? this.classes.add(v) : this.classes.delete(v) };
  setAttribute(k: string,v: string) { this.attrs.set(k,v); if(k === "class") this.className = v; }
  getAttribute(k: string) { return this.attrs.get(k) ?? null; }
  append(...els: ElementStub[]) { for (const el of els) { el.remove(); this.children.push(el); el.parentElement = this; } }
  remove() { if(this.parentElement) this.parentElement.children = this.parentElement.children.filter(el=>el!==this); this.parentElement = null; }
}
function setup(count = 1) {
  let id = 0; const frames = new Map<number,FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame",(fn:FrameRequestCallback)=>{frames.set(++id,fn);return id;});
  vi.stubGlobal("cancelAnimationFrame",(id:number)=>frames.delete(id));
  vi.stubGlobal("document",{createElementNS:()=>new ElementStub(),createElement:()=>new ElementStub()});
  const world = new ElementStub(), svg = new ElementStub(), work = canvasWork(); world.append(svg);
  const a:CanvasNode={id:"a",type:"text",x:0,y:0,width:200,height:100},b={...a,id:"b",x:400};
  const edges:CanvasEdge[]=Array.from({length:count},(_,i)=>({id:String(i),fromNode:"a",toNode:"b",toEnd:"none" as const}));
  const drawing=canvasEdges(world as unknown as HTMLElement,svg as unknown as SVGSVGElement,edges,new Map([[a.id,a],[b.id,b]]),work,()=>"red");
  work.resume();const flush=()=>{while(frames.size){const [id,fn]=frames.entries().next().value!;frames.delete(id);fn(performance.now());}};
  return {drawing,work,svg,world,edges,a,flush};
}
/** A board whose edge work runs one job at a time, so a test can act while a title stage is pending. */
function staged(count: number, bx: number) {
  vi.stubGlobal("document",{createElementNS:()=>new ElementStub(),createElement:()=>new ElementStub()});
  const jobs = new Map<object|string,()=>void>();
  const work = { add:(key:object|string,job:()=>void)=>{jobs.delete(key);jobs.set(key,job);}, cancel:(key:object|string)=>jobs.delete(key) };
  const step = () => { const [key,job]=jobs.entries().next().value!; jobs.delete(key); job(); };
  const flush = () => { while (jobs.size) step(); };
  /** Run everything up to a title rebuild's publication, which is left queued. */
  const untilPublish = () => { while (jobs.size > 1 || jobs.keys().next().value instanceof Set) step(); };
  const world = new ElementStub(), svg = new ElementStub(); world.append(svg);
  const a:CanvasNode={id:"a",type:"text",x:0,y:0,width:200,height:100},b={...a,id:"b",x:bx};
  const edges:CanvasEdge[]=Array.from({length:count},(_,i)=>({id:String(i),fromNode:"a",toNode:"b",toEnd:"none" as const}));
  const drawing=canvasEdges(world as unknown as HTMLElement,svg as unknown as SVGSVGElement,edges,new Map([[a.id,a],[b.id,b]]),work as never,()=>"red");
  const live=()=>svg.children.filter(el=>el.classes.has("canvas-edge-batch"));
  // Batch grouping differs between a fresh build and drag repairs; the drawn path pieces must not.
  const pieces=()=>live().map(el=>el.getAttribute("d")).join(" ").split(" ").sort();
  return {drawing,svg,world,edges,a,b,step,flush,untilPublish,live,pieces};
}
test("a title batch follows geometry immediately and full-mode ends are selection-only",()=>{
  const {drawing,svg,a,flush}=setup();drawing.mode(true,-4);flush();
  const batch=svg.children.find(el=>el.classes.has("canvas-edge-batch"))!,before=batch.getAttribute("d");
  a.x+=100;drawing.changed(new Set(["a"]));expect(batch.getAttribute("d")).not.toBe(before);expect(drawing.get("0")).toBeUndefined();
  drawing.mode(false,0);flush();expect(drawing.get("0")!.ends).toHaveLength(0);
  drawing.select(new Set(["0"]));expect(drawing.get("0")!.ends).toHaveLength(2);
  drawing.mode(true,-4);flush();expect(drawing.get("0")).toBeUndefined();drawing.dispose();
});
test("a mode reversal cancels obsolete weighted construction rather than delaying the latest view",()=>{
  const {drawing,work,svg,flush}=setup(4000);drawing.mode(false,0);expect(work.stats().pending).toBeGreaterThan(200);
  drawing.mode(true,-4);expect(work.stats().pending).toBeLessThan(1100);flush();
  expect(svg.children.filter(el=>el.classes.has("canvas-edge-batch"))).toHaveLength(16);expect(drawing.get("0")).toBeUndefined();drawing.dispose();
});

test("an unchanged or floating-point-equivalent viewport does not dirty SVG or rebuild batches",()=>{
 const {drawing,work,svg,flush}=setup(),box={x:-1000,y:-1000,width:4000,height:4000};drawing.mode(true,-4,box);flush();
 const write=vi.spyOn(svg,"setAttribute");
 drawing.mode(true,-4,box);drawing.mode(true,-4,{...box,x:box.x+1e-10});
 expect(write).not.toHaveBeenCalled();expect(work.stats().pending).toBe(0);
 drawing.mode(true,-5,box);flush();expect(write).not.toHaveBeenCalled();
 drawing.mode(true,-5,{...box,x:box.x+100});expect(write).toHaveBeenCalledOnce();expect(work.stats().pending).toBeGreaterThan(0);drawing.dispose();
});

test("a drag while a title stage is pending redraws on-screen tiles at once and leaves no extra batches once it lands",()=>{
  const {drawing,edges,a,b,flush,untilPublish,live,pieces}=staged(1200,3000),view={x:-1000,y:-1000,width:2000,height:2000};
  drawing.mode(true,-4,view);flush();
  // Panning right brings the edge's third tile on screen; the stage has it, the screen does not yet.
  drawing.mode(true,-4,{...view,x:0});untilPublish();
  a.y+=50;drawing.changed(new Set(["a"]));
  const c=edgeCurve(a,b,edges[0]),now=edgeTiles(c,{x:-500,y:-1500,width:3000,height:3000},1024);
  // A new tile (x 2048), and one whose origin (x 1024) the screen had, cut at 476 px wide, now 1024.
  const far=now.find(t=>t.x===2048)!,wider=now.find(t=>t.x===1024)!;expect(wider.width).toBe(1024);
  for(const tile of [far,wider])expect(live().some(el=>el.getAttribute("d")!.includes(clippedEdge(c,tile)))).toBe(true);
  // The old, narrower box no longer draws the moved edge.
  const narrow=clippedEdge(c,{...wider,width:476});expect(narrow).toBeTruthy();expect(live().some(el=>el.getAttribute("d")!.includes(narrow))).toBe(false);
  flush();const landed=pieces();
  drawing.settle();flush();expect(landed).toEqual(pieces());drawing.dispose();
});
test("a title-to-title settle replaces every on-screen batch in one step, also after an interrupted settle",()=>{
  const {drawing,step,flush,untilPublish,live,pieces}=staged(1200,3000),view={x:-1000,y:-1000,width:2000,height:2000};
  drawing.mode(true,-4,view);flush();const first=live();
  drawing.mode(true,-4,{...view,x:300});for(let i=0;i<40;i++)step();
  expect(live()).toEqual(first);
  drawing.mode(true,-4,{...view,x:600});untilPublish();
  expect(live()).toEqual(first);
  step();const next=live();
  expect(next.some(el=>first.includes(el))).toBe(false);expect(next.length).toBeGreaterThan(0);
  const landed=pieces();drawing.settle();flush();expect(landed).toEqual(pieces());drawing.dispose();
});
test("switching to titles takes edge hit paths, handles and labels off at once and keeps the strokes until the batches land",()=>{
  const {drawing,svg,world,edges,flush}=setup();edges[0].label="label";drawing.mode(false,0);flush();drawing.select(new Set(["0"]));
  const item=drawing.get("0")!,label=item.label!,hit=item.hit.parentElement as unknown as ElementStub;
  expect(item.ends).toHaveLength(2);expect(world.children).toContain(label);
  drawing.mode(true,-4);
  expect(item.ends).toHaveLength(0);expect(world.children).not.toContain(label);expect(svg.children).not.toContain(hit);
  expect(svg.children).toContain(item.line);
  flush();expect(svg.children).not.toContain(item.line);expect(svg.children.some(el=>el.classes.has("canvas-edge-batch"))).toBe(true);
  drawing.mode(false,0);flush();const back=drawing.get("0")!;
  expect(svg.children).toContain(back.hit.parentElement);expect(back.ends).toHaveLength(2);drawing.dispose();
});
