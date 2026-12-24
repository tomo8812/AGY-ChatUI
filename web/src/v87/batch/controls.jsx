import React from "react";
import { RadioGroup } from "@openai/apps-sdk-ui/components/RadioGroup";
import {Button} from "../../components/openui/batch/controls/Controls";
import {Input,Textarea,Form} from "../../components/openui/batch/controls/Fields";
// Kept outside the user's state store: nested controls see only their own
// presentation overrides. Value mutation and actions belong to OpenUI.
const Presentation=React.createContext({});
export const ControlsProvider=Presentation.Provider;
export const useControlPresentation=()=>React.useContext(Presentation);
export {Button as BatchButton, Form as BatchForm};
export function BatchRadioGroup(props) {
  return <RadioGroup data-agy-batch="controls" data-d-component="radio-group" {...props} />;
}
export function BatchRadio({label, children, ...props}) {
  return <RadioGroup.Item data-d-component="radio" {...props}>{children ?? label}</RadioGroup.Item>;
}
export function BatchInput({multiline,hasError,size,className,onChange,type,...props}){
  const control=useControlPresentation(), change=(_,event)=>onChange?.(event);
  return multiline?<Textarea {...props} onChange={change} error={hasError}/>:
    <Input {...props} type={control.type==='number'?'text':(control.type??type)} onChange={change} error={hasError}/>;
}
