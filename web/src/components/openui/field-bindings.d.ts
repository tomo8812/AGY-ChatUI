declare module '@agy/openui-field/Field' {
  export const Field: import('react').ComponentType<{
    label?: string; required?: boolean; error?: string|null; children?: import('react').ReactNode;
  }>;
}
declare module '@agy/openui-field/controls' {
  export function optionList(value:unknown):Array<{label:string;value:string;description?:string}>;
  export function useRunAction():(message:string,plan:import('@openuidev/react-lang').ActionPlan|undefined,sendLabel:boolean)=>void;
  export function useFieldName(label?:unknown, statementId?:string):string;
  export function useFieldRules(name:string,rules:unknown,value:unknown):{required:boolean;error?:string|null;clear():void;check():void};
}
declare module '@agy/openui-field/field.styles' {
  export const fieldStyles:{control:string},names:{control:string};
}
