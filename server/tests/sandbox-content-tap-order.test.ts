import {runInNewContext} from 'node:vm';
import {describe,expect,it} from 'vitest';
import {SANDBOX_ZOOM_BRIDGE_SCRIPT} from '../src/files/sandbox-bridge.js';

// Run the actual injected bridge with controllable event / frame delivery.
// Trusted is simulated solely for this unit; E2E still uses real browser input.
function bridge(){
  const posts:{type:string}[]=[];
  const listeners=new Map<string,((event:any)=>void)[]>();
  const frames=new Map<number,()=>void>();
  let id=0,selected=false;
  const parent={postMessage:(message:{type:string})=>posts.push(message)};
  const window={
    parent, getSelection:()=>({isCollapsed:!selected}),scrollX:0,scrollY:0,
    addEventListener:(type:string,fn:(event:any)=>void)=>listeners.set(type,[...(listeners.get(type)??[]),fn]),
  };
  const raf=(callback:()=>void)=>{frames.set(++id,callback);return id};
  const cancel=(n:number)=>frames.delete(n);
  runInNewContext(SANDBOX_ZOOM_BRIDGE_SCRIPT.replace(/^<script>|<\/script>$/g,''),{
    window,document:{readyState:'complete'},Element:class {},performance:{now:()=>100},
    requestAnimationFrame:raf,cancelAnimationFrame:cancel,
  });
  const emit=(type:string,props:Record<string,unknown>={})=>{
    const event={isTrusted:true,button:0,isPrimary:true,pointerId:7,pointerType:'mouse',clientX:30,clientY:20,
      detail:1,ctrlKey:false,metaKey:false,altKey:false,shiftKey:false,composedPath:()=>[],...props};
    for(const fn of listeners.get(type)??[])fn(event);
  };
  const frame=()=>{const ready=[...frames.entries()];frames.clear();for(const [,fn] of ready)fn()};
  const taps=()=>posts.filter(msg=>msg.type==='agy-sandbox-content-tap').length;
  const click=(props:Record<string,unknown>={})=>{emit('pointerdown',props);emit('pointerup',props);emit('click',props)};
  return {emit,frame,taps,click,select:(value:boolean)=>{selected=value}};
}
describe('sandbox chrome tap commit respects queued scroll',()=>{
  it('cancels the candidate when a nested scroll event arrives after release/click but before rendering',()=>{
    const app=bridge();
    app.click();
    expect(app.taps()).toBe(0);
    app.emit('scroll');
    app.frame();
    expect(app.taps()).toBe(0);
    // The next ordinary click still toggles exactly once.
    app.click();app.frame();expect(app.taps()).toBe(1);
    // If scroll is delivered earlier, the existing rejection still holds.
    app.emit('pointerdown');app.emit('scroll');app.emit('pointerup');app.emit('click');
    app.frame();expect(app.taps()).toBe(1);
  });
  it('consumes a trusted touch release and any subsequent click as one tap, but not canceled gestures',()=>{
    const app=bridge();
    app.click({pointerType:'touch'});app.frame();expect(app.taps()).toBe(1);
    app.click({pointerType:'touch'});app.emit('pointercancel');app.frame();expect(app.taps()).toBe(1);
    app.click({pointerType:'touch'});app.emit('scroll');app.frame();expect(app.taps()).toBe(1);
    app.click({isTrusted:false});app.frame();expect(app.taps()).toBe(1);
    // WebKit may not synthesize a click for an ordinary touch release.
    app.emit('pointerdown',{pointerType:'touch'});app.emit('pointerup',{pointerType:'touch'});
    app.frame();expect(app.taps()).toBe(2);
  });
  it('cancels queued commits on new interaction, late text selection and non-tap gestures',()=>{
    const app=bridge();
    for(const event of ['wheel','dragstart','contextmenu','blur','pointercancel']){
      app.click();app.emit(event);app.frame();expect(app.taps()).toBe(0);
    }
    app.click();app.select(true);app.frame();expect(app.taps()).toBe(0);
    app.select(false);
    app.click({ctrlKey:true});app.frame();expect(app.taps()).toBe(0);
    // A new press cancels even an admitted old click.
    app.click();app.emit('pointerdown',{pointerId:8});app.frame();expect(app.taps()).toBe(0);
    app.emit('pointerup',{pointerId:8});app.emit('click',{pointerId:8});
    app.frame();expect(app.taps()).toBe(1);
  });
});
