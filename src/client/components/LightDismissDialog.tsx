import React, { useEffect, useId, useRef } from 'react';
import { X } from 'lucide-react';

interface LightDismissDialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  closeOnBackdrop?: boolean;
  children: React.ReactNode;
}

/**
 * Accessible native <dialog> modal using showModal() + CloseWatcher (`closedby="closerequest"`)
 * and gesture-safe backdrop light-dismiss that never closes prematurely when opened from canvas pointerdown
 * or when selecting native <select> options extending outside the dialog box.
 */
export function LightDismissDialog({
  open,
  onClose,
  title,
  subtitle,
  size = 'sm',
  closeOnBackdrop = true,
  children,
}: LightDismissDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const onCloseRef = useRef(onClose);
  const openedAtRef = useRef<number>(0);
  const pressedOutsideRef = useRef<boolean>(false);
  const titleId = useId();

  onCloseRef.current = onClose;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      pressedOutsideRef.current = false;
      openedAtRef.current = performance.now();
      dialog.showModal();
    } else if (!open && dialog.open) {
      pressedOutsideRef.current = false;
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleClose = () => {
      pressedOutsideRef.current = false;
      dialog.returnValue = '';
      onCloseRef.current();
    };
    dialog.addEventListener('close', handleClose);

    const isBackdropPoint = (event: PointerEvent) => {
      if (event.target !== dialog) return false;
      const rect = dialog.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return false;
      return (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      );
    };

    const onPointerDown = (event: PointerEvent) => {
      if (!closeOnBackdrop || !dialog.open) {
        pressedOutsideRef.current = false;
        return;
      }
      // Ignore pointer events originating from the same gesture that just opened the modal
      if (performance.now() - openedAtRef.current < 140) {
        pressedOutsideRef.current = false;
        return;
      }
      pressedOutsideRef.current = isBackdropPoint(event);
    };

    const onPointerUp = (event: PointerEvent) => {
      if (!closeOnBackdrop || !dialog.open) {
        pressedOutsideRef.current = false;
        return;
      }
      if (
        pressedOutsideRef.current &&
        performance.now() - openedAtRef.current >= 140 &&
        isBackdropPoint(event)
      ) {
        pressedOutsideRef.current = false;
        dialog.close();
        return;
      }
      pressedOutsideRef.current = false;
    };

    dialog.addEventListener('pointerdown', onPointerDown);
    dialog.addEventListener('pointerup', onPointerUp);

    return () => {
      dialog.removeEventListener('close', handleClose);
      dialog.removeEventListener('pointerdown', onPointerDown);
      dialog.removeEventListener('pointerup', onPointerUp);
    };
  }, [closeOnBackdrop]);

  return (
    <dialog
      ref={dialogRef}
      data-size={size}
      className="rpg-dialog"
      aria-labelledby={titleId}
      {...({ closedby: 'closerequest' } as Record<string, string>)}
    >
      <div className="flex flex-col max-h-[inherit]">
        <div
          className="px-5 pt-4 pb-3 border-b flex items-start justify-between gap-3 shrink-0"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div>
            <h1 id={titleId} className="font-display text-base md:text-lg font-bold tracking-wide m-0">
              {title}
            </h1>
            {subtitle && (
              <p className="text-xs m-0 mt-1" style={{ color: 'var(--fg-muted)' }}>
                {subtitle}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={() => dialogRef.current?.close()}
            aria-label="Fechar janela"
            className="p-2 rounded-lg border cursor-pointer transition-opacity hover:opacity-80 shrink-0"
            style={{
              background: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--fg-secondary)',
            }}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <div className="p-5 overflow-y-auto">{children}</div>
      </div>
    </dialog>
  );
}
