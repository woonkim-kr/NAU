import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';

type InfoDialogProps = {
  open: boolean;
  title: string;
  children: ReactNode;
  returnFocus: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onExit: () => void;
};

export function InfoDialog({ open, title, children, returnFocus, onClose, onExit }: InfoDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const [present, setPresent] = useState(false);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (open) setPresent(true);
  }, [open]);

  useEffect(() => {
    if (!present) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previous; };
  }, [present]);

  useEffect(() => {
    const element = dialog.current;
    if (!present || !element) return;
    if (open) {
      if (!element.open) element.showModal();
      closeButton.current?.focus();
      const frame = requestAnimationFrame(() => setVisible(true));
      return () => cancelAnimationFrame(frame);
    }
    setVisible(false);
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const timer = window.setTimeout(() => {
      element.close();
      setPresent(false);
      returnFocus.current?.focus();
    }, reducedMotion ? 0 : 200);
    return () => window.clearTimeout(timer);
  }, [open, present, returnFocus]);

  return (
    <dialog
      ref={dialog}
      className={`info-dialog ${visible ? 'is-visible' : ''}`}
      aria-labelledby="dialog-title"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
      onKeyDown={(event) => {
        if (event.key !== 'Tab') return;
        const elements = [...event.currentTarget.querySelectorAll<HTMLElement>('a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])')].filter((element) => element.getClientRects().length > 0);
        if (!elements.length) return;
        const first = elements[0];
        const last = elements[elements.length - 1];
        if (event.shiftKey && (document.activeElement === first || !event.currentTarget.contains(document.activeElement))) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && (document.activeElement === last || !event.currentTarget.contains(document.activeElement))) {
          event.preventDefault();
          first.focus();
        }
      }}
    >
      {present && <div className="dialog-panel">
        <div className="dialog-topline">
          <span className="dialog-kicker">NA:U · 초기 상담</span>
          <button ref={closeButton} className="icon-button" type="button" onClick={onClose} aria-label="닫기">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
          </button>
        </div>
        <h2 id="dialog-title">{title}</h2>
        <div className="dialog-content">{children}</div>
        <div className="dialog-footer">
          <button type="button" className="text-button exit-action" onClick={onExit}>빠른 종료 <span aria-hidden="true">↗</span></button>
          <button type="button" className="secondary" onClick={onClose}>확인</button>
        </div>
      </div>}
    </dialog>
  );
}
