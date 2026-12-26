import { describe, expect, it } from 'vitest';
import {isMouseHoverMovement} from '../../shared/pointer-hover.js';
import {installPointerHoverState} from '../../web/src/utils/pointerHover';

describe('shared input modality for hover presentation',()=>{
  it('ignores stationary, compatibility and non-mouse pointer motion',()=>{
    expect(isMouseHoverMovement({pointerType:'mouse',movementX:0,movementY:0})).toBe(false);
    expect(isMouseHoverMovement({pointerType:'touch',movementX:12,movementY:0})).toBe(false);
    expect(isMouseHoverMovement({pointerType:'pen',movementX:12,movementY:0})).toBe(false);
    expect(isMouseHoverMovement({pointerType:'mouse',movementX:0,movementY:-2})).toBe(true);
  });
  it('keeps touch hover disabled until actual mouse input, and distinguishes keyboard navigation',()=>{
    const media=Object.assign(new EventTarget(),{matches:true});
    const doc=Object.assign(new EventTarget(),{
      documentElement:{dataset:{} as Record<string,string>},
      defaultView:{matchMedia:()=>media}
    });
    installPointerHoverState(doc as unknown as Document);
    const current=()=>doc.documentElement.dataset.pointerHover;
    const emit=(type:string,properties:Record<string,unknown>)=>doc.dispatchEvent(Object.assign(new Event(type),properties));
    expect(current()).toBe('true');
    emit('pointerdown',{pointerType:'touch',isPrimary:true});expect(current()).toBe('false');
    emit('pointermove',{pointerType:'mouse',movementX:0,movementY:0});expect(current()).toBe('false');
    emit('pointermove',{pointerType:'touch',movementX:5,movementY:2});expect(current()).toBe('false');
    emit('keydown',{key:'F10'});expect(current()).toBe('false');
    expect(doc.documentElement.dataset.pointerModality).toBe('touch');
    emit('pointermove',{pointerType:'mouse',movementX:1,movementY:0});expect(current()).toBe('true');
    emit('keydown',{key:'Tab'});expect(current()).toBe('false');
    emit('pointerdown',{pointerType:'mouse',isPrimary:true});expect(current()).toBe('true');
  });
});
