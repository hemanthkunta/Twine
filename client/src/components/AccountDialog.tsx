import React, { useLayoutEffect, useRef } from 'react';

/** Native modality keeps the app inert, including when 2FA covers sign-in. */
export function AccountDialog({ title, onClose, children }: React.PropsWithChildren<{
  title: string;
  onClose?: () => void;
}>) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector<HTMLElement>('[data-initial-focus], input[autocomplete="one-time-code"]')?.focus();
    return () => dialog.close();
  }, []);

  return (
    <dialog ref={ref} aria-label={title} aria-modal="true"
      onCancel={event => { event.preventDefault(); onClose?.(); }}
      className="m-auto w-full max-w-md max-h-[94dvh] bg-transparent text-white rounded-3xl p-0 border-none backdrop:bg-black/80 backdrop:backdrop-blur-md">
      {children}
    </dialog>
  );
}
