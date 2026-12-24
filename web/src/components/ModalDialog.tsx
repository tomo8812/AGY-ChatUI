import { useLayoutEffect, useRef, type HTMLAttributes, type ReactNode } from 'react';
import { Sheet } from '../v87/chat.jsx';
import { useMobileLayout } from './mobile/MobileKonsta';
import './mobile/settings-konsta.css';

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
    <Sheet component={SheetFrame} data-desktop-class={className} className={`${className} ${mobileClassName}`}>
      {children}
    </Sheet>
  );
}

interface ModalDialogProps {
  label: string;
  size: string;
  onClose: () => void;
  children: ReactNode;
}

export function ModalDialog({ label, size, onClose, children }: ModalDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);

  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  return (
    <dialog
      ref={ref}
      className="modal-backdrop native-dialog"
      aria-label={label}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <DialogSheet className={`modal-card ${size}`} mobileClassName="agy-settings-sheet">{children}</DialogSheet>
    </dialog>
  );
}
