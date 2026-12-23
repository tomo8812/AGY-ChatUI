import { useLayoutEffect, useRef, type HTMLAttributes, type ReactNode } from 'react';
import { Sheet } from 'konsta/react';
import { useMobileLayout } from './mobile/MobileKonsta';
import './mobile/settings-konsta.css';

interface SheetFrameProps extends HTMLAttributes<HTMLDivElement> {
  'data-desktop-class': string;
}

function SheetFrame({ 'data-desktop-class': desktopClass, className, ...props }: SheetFrameProps) {
  const mobile = useMobileLayout();
  return <div {...props} className={mobile ? className : desktopClass} />;
}

/** A stable host preserves focus and input state across viewport changes.
 * The native dialog owns focus/backdrop, Konsta supplies the sheet surface. */
export function DialogSheet({ className, mobileClassName, children }: {
  className: string; mobileClassName: string; children: ReactNode;
}) {
  return <Sheet component={SheetFrame} backdrop={false} data-desktop-class={className}
    className={`${className} ${mobileClassName}`}>{children}</Sheet>;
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
      {/* Native top-layer focus and cancel stay in charge, while Konsta owns
          the mobile surface. Do not ask Sheet to apply its standalone
          vertical offset: the native dialog below already positions it.
          A stable frame preserves editors across resize. */}
      <DialogSheet className={`modal-card ${size}`} mobileClassName="agy-settings-sheet">{children}</DialogSheet>
    </dialog>
  );
}
