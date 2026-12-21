import { useLayoutEffect, useRef, type ReactNode } from "react";

export function Popover({ id, label, className, onDismiss, children }: {
  id: string;
  label: string;
  className: string;
  onDismiss: () => void;
  children: ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    const anchor = panel?.parentElement;
    if (!panel || !anchor) return;

    (panel.querySelector<HTMLElement>("[data-autofocus]") ?? panel).focus();

    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !anchor.contains(event.target)) onDismiss();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      anchor.querySelector<HTMLElement>("button")?.focus();
      onDismiss();
    };
    let iframeFocusCheck = 0;
    const onWindowBlur = () => {
      // Pointer events inside the cross-origin App iframe stay in its document.
      iframeFocusCheck = window.requestAnimationFrame(() => {
        if (document.activeElement instanceof HTMLIFrameElement) onDismiss();
      });
    };

    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", onWindowBlur);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", onWindowBlur);
      window.cancelAnimationFrame(iframeFocusCheck);
    };
  }, [onDismiss]);

  return (
    <div ref={panelRef} id={id} role="dialog" aria-label={label} tabIndex={-1} className={`popover ${className}`}>
      {children}
    </div>
  );
}
