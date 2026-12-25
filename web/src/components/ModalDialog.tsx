import { showAppModal } from '../utils/showAppModal';
import { useLayoutEffect, useRef, useImperativeHandle, type Ref, type HTMLAttributes, type ReactNode } from 'react';
import { Sheet } from '../v87/chat.jsx';
import { useMobileLayout } from './mobile/MobileKonsta';
import './mobile/settings-konsta.css';
import {ViewerPresentationProvider,useViewerDialogPresentation} from './ViewerPresentation';

interface SheetFrameProps extends HTMLAttributes<HTMLDivElement> {
  'data-desktop-class': string;
}

function SheetFrame({ 'data-desktop-class': desktopClass, className, ...props }: SheetFrameProps) {
  const mobile = useMobileLayout();
  return <div {...props} className={mobile ? className : desktopClass} />;
}

export function DialogSheet({ className, mobileClassName, children }: {
  className: string; mobileClassName: string; children: ReactNode;
}) {
  return (
    <Sheet component={SheetFrame} data-dialog-surface="" tabIndex={-1} data-desktop-class={className} className={`${className} ${mobileClassName}`}>
      {children}
    </Sheet>
  );
}

export interface ModalDialogHandle { requestClose:(completed?:boolean)=>void }
interface ModalDialogProps {
  ref?:Ref<ModalDialogHandle>;
  viewer?:boolean;
  beforeClose?:()=>boolean;
  label: string;
  size: string;
  onClose: () => void;
  children: ReactNode;
}

export function ModalDialog({ ref:handle, viewer=false, beforeClose, label, size, onClose, children }: ModalDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);

  useLayoutEffect(() => {
    const dialog = ref.current!;
    showAppModal(dialog);
    return () => dialog.close();
  }, []);
  const motion=useViewerDialogPresentation({dialog:ref,enabled:viewer,beforeClose,onClose});
  useImperativeHandle(handle,()=>({requestClose:motion.dismiss}),[motion]);

  return (
    <dialog
      ref={ref}
      className="modal-backdrop native-dialog"
      aria-label={label}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        motion.dismiss();
      }}
      onClick={(event) => { if (event.target === event.currentTarget) motion.dismiss(); }}
    >
      <DialogSheet className={`modal-card ${size}`} mobileClassName="agy-settings-sheet">
        <ViewerPresentationProvider value={viewer?motion:null}>{children}</ViewerPresentationProvider>
      </DialogSheet>
    </dialog>
  );
}
