"use client";
import { useLayoutEffect, useRef } from "react";
import { ErrorState } from "@/components/ui";

/**
 * Asks before something is deleted. The browser's own dialog keeps the keyboard inside it, closes
 * on Escape and returns to where you were. Cancel comes first, so Enter alone deletes nothing.
 */
export function ConfirmDialog({
  title,
  children,
  action,
  busyAction,
  busy,
  error,
  onConfirm,
  onCancel,
}: {
  title: string;
  children: React.ReactNode;
  action: string;
  busyAction: string;
  busy: boolean;
  error: Error | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  // A layout effect, so it closes while it is still on the page. Only then does the browser put
  // the keyboard back on the button that opened it.
  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="modal"
      aria-labelledby="confirm-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onCancel();
      }}
    >
      <h2 id="confirm-title">{title}</h2>
      <p>{children}</p>
      <ErrorState error={error} />
      <div className="flex justify-end gap-2">
        <button
          type="button"
          className="button secondary"
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </button>
        <button
          type="button"
          className="button destructive"
          disabled={busy}
          onClick={onConfirm}
        >
          {busy ? busyAction : action}
        </button>
      </div>
    </dialog>
  );
}
