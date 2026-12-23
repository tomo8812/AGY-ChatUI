import {type ComponentRenderProps, type Library, defineComponent} from '@openuidev/react-lang';
import {RootTheme} from '@agy/openui-intelligent-theme';
import {Block} from 'konsta/react';
import {z} from 'zod/v4';
import {useIntelligentUiMobile} from '../mobile/IntelligentUiMobile';
import {KonstaCelebrationHost} from '../mobile/konstaCelebration';
import * as views from './layoutViews';
import {batchLayoutContract,batchLayoutDescriptions} from './layoutContract';
import {ALIGN_VALUES,COL_ALIGN_VALUES,JUSTIFY_VALUES,WRAP_VALUES} from './shared/normalize';
import './layout.css';

export const layoutMobileNames=Object.keys(batchLayoutContract);
type Name=keyof typeof batchLayoutContract;
export function createLayoutComponents(base: Required<Library>){
 const schemas={children:(base.components.Col.props as z.ZodObject).shape.children,
  length:z.union([z.number(),z.string()]).optional(),number:z.number().optional(),string:z.string().optional(),flag:z.boolean().optional(),
  rowAlign:z.enum(ALIGN_VALUES).optional(),colAlign:z.enum(COL_ALIGN_VALUES).optional(),justify:z.enum(JUSTIFY_VALUES).optional(),
  wrap:z.union([z.boolean(),z.enum(WRAP_VALUES)]).optional(),thickness:z.enum(['thin','thick']).optional()};
 const all=(Object.keys(batchLayoutContract) as Name[]).map(name=>{
  const props=z.object(Object.fromEntries(Object.entries(batchLayoutContract[name]).map(([k,type])=>[k,schemas[type]])));
  const View=views[`Batch${name}`];
  return defineComponent({name,props,description:batchLayoutDescriptions[name],component:function Layout({props:p,renderNode,statementId}:ComponentRenderProps){
   const mobile=useIntelligentUiMobile();
   const element=<View {...views.batchLayoutInput(name,p)} mobile={mobile} container={mobile?Block:undefined}>{p.children==null?undefined:renderNode(p.children)}</View>;
   if(statementId==='root'&&(name==='Col'||name==='Row')&&mobile)return <KonstaCelebrationHost>{element}</KonstaCelebrationHost>;
   return name==='Col'&&statementId==='root'?<RootTheme>{element}</RootTheme>:element;
  }});
 });
 return {override:all.filter(d=>d.name in base.components),add:all.filter(d=>!(d.name in base.components))};
}
