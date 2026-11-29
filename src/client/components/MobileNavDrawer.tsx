import React, { useCallback, useEffect, useRef } from 'react';
import { X } from 'lucide-react';

interface MobileNavDrawerProps {
  id: string;
  open: boolean;
  onClose: () => void;
  title?: string;
  children: React.ReactNode;
}

/**
 * Scroll-snap swipeable mobile navigation drawer on native `<dialog>`
 * following `modern-web-guidance` (`navigation-drawer`).
 */
export function MobileNavDrawer({
  id,
  open,
  onClose,
  title = 'Menu do RPG Desk',
  children,
}: MobileNavDrawerProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const sheetRef = useRef<HTMLElement | null>(null);

  const slideClose = useCallback(() => {
    const scroller = scrollerRef.current;
    const dialog = dialogRef.current;
    if (!scroller || !dialog || !dialog.open) {
      onClose();
      return;
    }
    scroller.scrollTo({ left: scroller.offsetWidth, behavior: 'auto' });
  }, [onClose]);

  useEffect(() => {
    const dialog = dialogRef.current;
    const scroller = scrollerRef.current;
    if (!dialog || !scroller) return;

    let cancelled = false;

    async function runOpen() {
      if (!dialog || !scroller) return;
      if (!dialog.open) {
        dialog.showModal();
        if (!CSS.supports('scroll-initial-target', 'nearest')) {
          scroller.scrollTo({ left: scroller.offsetWidth, behavior: 'instant' as ScrollBehavior });
          await new Promise<void>((r) =>
            requestAnimationFrame(() => requestAnimationFrame(() => r()))
          );
        }
        if (!cancelled) {
          scroller.scrollTo({ left: 0, behavior: 'auto' });
        }
      }
    }

    if (open) {
      void runOpen();
    } else if (dialog.open) {
      slideClose();
    }

    return () => {
      cancelled = true;
    };
  }, [open, slideClose]);

  useEffect(() => {
    const dialog = dialogRef.current;
    const scroller = scrollerRef.current;
    const sheet = sheetRef.current;
    if (!dialog || !scroller || !sheet) return;

    const visibleThreshold = 1 / Math.max(window.innerWidth, 320);
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries.at(-1);
        if (!entry) return;
        if (entry.intersectionRatio < visibleThreshold && dialog.open) {
          dialog.close();
          onClose();
        }
      },
      { root: dialog, threshold: [visibleThreshold, 1] }
    );
    observer.observe(sheet);

    let cleanupScrollFallback: (() => void) | undefined;
    if (!CSS.supports('animation-timeline: scroll()')) {
      const onScroll = () => {
        const ratio = Math.max(0, Math.min(1, 1 - scroller.scrollLeft / Math.max(sheet.offsetWidth, 1)));
        dialog.style.setProperty('--drawer-backdrop', String(ratio));
      };
      scroller.addEventListener('scroll', onScroll, { passive: true });
      cleanupScrollFallback = () => scroller.removeEventListener('scroll', onScroll);
    }

    const onDialogClick = (event: MouseEvent) => {
      if (!sheet.contains(event.target as Node)) {
        slideClose();
      }
    };
    const onCancel = (event: Event) => {
      if (event.cancelable) {
        event.preventDefault();
        slideClose();
      }
    };
    const onNativeClose = () => {
      onClose();
    };

    dialog.addEventListener('click', onDialogClick);
    dialog.addEventListener('cancel', onCancel);
    dialog.addEventListener('close', onNativeClose);

    return () => {
      observer.disconnect();
      cleanupScrollFallback?.();
      dialog.removeEventListener('click', onDialogClick);
      dialog.removeEventListener('cancel', onCancel);
      dialog.removeEventListener('close', onNativeClose);
    };
  }, [onClose, slideClose]);

  return (
    <dialog ref={dialogRef} id={id} className="rpg-nav-drawer" aria-label={title}>
      <div ref={scrollerRef} className="rpg-drawer-scroller">
        <nav ref={sheetRef} className="rpg-drawer-sheet p-4 gap-4">
          <div
            className="flex items-center justify-between pb-3 border-b"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <span className="font-display font-bold text-base tracking-wide">{title}</span>
            <button
              type="button"
              autoFocus
              onClick={slideClose}
              aria-label="Fechar menu"
              className="p-2 rounded-lg border cursor-pointer"
              style={{
                background: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
          <div className="flex-1 flex flex-col gap-2" onClick={(e) => {
            if ((e.target as HTMLElement).closest('a, button[data-close-drawer]')) {
              slideClose();
            }
          }}>
            {children}
          </div>
        </nav>
      </div>
    </dialog>
  );
}
