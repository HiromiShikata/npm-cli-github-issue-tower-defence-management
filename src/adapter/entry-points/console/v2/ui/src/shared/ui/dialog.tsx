import { Dialog as RadixDialog } from 'radix-ui';
import { type ComponentProps, useCallback, useEffect, useState } from 'react';

export const Dialog = RadixDialog.Root;
export const DialogClose = RadixDialog.Close;

let dialogBodyScrollLockCount = 0;
let dialogBodyScrollLockOverflow = '';
let dialogBodyScrollLockMarginRight = '';

export const DialogContent = ({
  className = '',
  ref: forwardedReference,
  ...props
}: ComponentProps<typeof RadixDialog.Content>) => {
  const [dialogContentElement, setDialogContentElement] =
    useState<HTMLDivElement | null>(null);
  const dialogContentReference = useCallback(
    (element: HTMLDivElement | null) => {
      setDialogContentElement(element);
      if (typeof forwardedReference === 'function') {
        forwardedReference(element);
      } else if (forwardedReference) {
        forwardedReference.current = element;
      }
    },
    [forwardedReference],
  );

  useEffect(() => {
    if (!dialogContentElement) return;

    let dialogBodyScrollLockHeld = false;

    const updateDialogBodyScrollLock = () => {
      const dialogIsOpen = dialogContentElement.dataset.state === 'open';

      if (dialogIsOpen && !dialogBodyScrollLockHeld) {
        if (dialogBodyScrollLockCount === 0) {
          dialogBodyScrollLockOverflow = document.body.style.overflow;
          dialogBodyScrollLockMarginRight = document.body.style.marginRight;
          const scrollbarGap =
            window.innerWidth - document.documentElement.clientWidth;

          document.body.style.overflow = 'hidden';
          document.body.style.marginRight =
            scrollbarGap > 0 ? `${scrollbarGap}px` : '';
        }

        dialogBodyScrollLockCount += 1;
        dialogBodyScrollLockHeld = true;
      } else if (!dialogIsOpen && dialogBodyScrollLockHeld) {
        dialogBodyScrollLockCount -= 1;
        dialogBodyScrollLockHeld = false;

        if (dialogBodyScrollLockCount === 0) {
          document.body.style.overflow = dialogBodyScrollLockOverflow;
          document.body.style.marginRight = dialogBodyScrollLockMarginRight;
        }
      }
    };

    updateDialogBodyScrollLock();
    const dialogContentObserver = new MutationObserver(
      updateDialogBodyScrollLock,
    );
    dialogContentObserver.observe(dialogContentElement, {
      attributes: true,
      attributeFilter: ['data-state'],
    });

    return () => {
      dialogContentObserver.disconnect();
      if (!dialogBodyScrollLockHeld) return;

      dialogBodyScrollLockCount -= 1;

      if (dialogBodyScrollLockCount === 0) {
        document.body.style.overflow = dialogBodyScrollLockOverflow;
        document.body.style.marginRight = dialogBodyScrollLockMarginRight;
      }
    };
  }, [dialogContentElement]);

  return (
    <RadixDialog.Portal>
      <div
        aria-hidden="true"
        className="fixed inset-0 bg-black/60 pointer-events-auto touch-none"
        data-slot="dialog-overlay"
        data-state="open"
      />
      <RadixDialog.Content
        ref={dialogContentReference}
        className={`fixed left-1/2 top-1/2 max-h-[85vh] w-[calc(100vw-32px)] max-w-[640px] -translate-x-1/2 -translate-y-1/2 overflow-y-auto overscroll-contain rounded-lg border border-[#30363d] bg-[#161b22] p-6 text-[#e6edf3] shadow-2xl focus:outline-none ${className}`}
        {...props}
      />
    </RadixDialog.Portal>
  );
};

export const DialogHeader = ({
  className = '',
  ...props
}: ComponentProps<'div'>) => (
  <div
    className={`flex items-center justify-between gap-4 ${className}`}
    {...props}
  />
);

export const DialogTitle = ({
  className = '',
  ...props
}: ComponentProps<typeof RadixDialog.Title>) => (
  <RadixDialog.Title
    className={`text-lg font-semibold leading-none ${className}`}
    {...props}
  />
);

export const DialogCloseButton = ({
  className = '',
  ...props
}: ComponentProps<typeof RadixDialog.Close>) => (
  <RadixDialog.Close
    className={`rounded px-3 py-2 text-sm text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3] ${className}`}
    {...props}
  />
);
