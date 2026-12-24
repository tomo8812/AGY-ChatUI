import {type Library,defineComponent,useIsStreaming} from '@openuidev/react-lang';
import {z} from 'zod/v4';
import {inline} from '@agy/openui-inline';
import {useRunAction} from '@agy/openui-field/controls';
import {isElement} from '@agy/openui-slots';
import {textOf} from '@agy/openui-strings';
import {structureLegacyNames} from './structure/kit';
import {makeBatchStructure} from '../../../v87/batch/structure.jsx';
import './structure/structure.css';
const controls=new Set(['Button','IconButton','Link','Pressable','Checkbox','Input','TextArea','Select','Slider','RadioGroup','SegmentedControl','DatePicker','Form','Timer','Flashcard','Carousel','Popover','HtmlView','YouTube']);
function stripTrigger(value:any):any{
 if(Array.isArray(value))return value.map(stripTrigger);
 if(!isElement(value))return value;
 if(!controls.has(value.typeName))return {...value,props:Object.fromEntries(Object.entries(value.props).map(([k,v])=>[k,stripTrigger(v)]))};
 if(value.typeName==='Link')return value.props.text??null;
 if(value.typeName==='IconButton')return {...value,typeName:'Icon',props:{name:value.props.icon,size:'sm'}};
 if(value.typeName==='Pressable')return stripTrigger(value.props.children);
 return typeof value.props.label==='string'?value.props.label:null;
}
export const structureMobileNames=[...structureLegacyNames];
export function createStructureComponents(base:Required<Library>){
 const hostLegacy=(n:string)=>base.components[n];
 const children=(base.components.Col.props as z.ZodObject).shape.children as z.ZodType;
 const kit=makeBatchStructure({z:{object:z.object,str:z.string,num:z.number,bool:z.boolean,length:()=>z.union([z.number(),z.string()]),children:()=>children,slot:()=>z.union([z.string(),children])},
  inline,isElement,stripTrigger,usePaused:useIsStreaming,useRun:()=>{const run=useRunAction();return(el:any,a:any)=>run(textOf(el),a,false)}});
 const register=(d:any)=>defineComponent({name:d.name,props:d.props,description:d.description??'',component:d.component});
 return {override:structureLegacyNames.filter(n=>n in base.components).map(n=>register(kit.upgrade(hostLegacy(n) as any))),add:kit.extra().map(register)};
}
