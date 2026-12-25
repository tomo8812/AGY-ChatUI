import type {ComponentProps} from 'react';
import {ChevronIcon,CloseIcon} from './Icons';

/** One shared, actual header icon control; its hit area and icon size are consistent. */
export function HeaderIconButton({className='', ...props}:ComponentProps<'button'>) {
  return <button {...props} type="button" className={['header-icon-btn',className].filter(Boolean).join(' ')}/>;
}

type ScreenNavigationProps=Omit<ComponentProps<'button'>,'children'|'aria-label'> & {
  kind:'back'|'close';label?:string;
};
export function ScreenNavigationButton({kind,label, ...props}:ScreenNavigationProps) {
  return <HeaderIconButton {...props} aria-label={label??(kind==='back'?'戻る':'閉じる')}
    data-screen-navigation={kind} data-screen-back={kind==='back'?'':undefined}>
    {kind==='back'?<ChevronIcon dir="left" size={20}/>:<CloseIcon size={20}/>}
  </HeaderIconButton>;
}
export function ScreenBackButton(props:Omit<ScreenNavigationProps,'kind'> & {label:string}) {
  return <ScreenNavigationButton {...props} kind="back"/>;
}
