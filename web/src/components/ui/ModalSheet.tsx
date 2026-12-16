import { X } from 'lucide-react';
import { useEffect, useId, useRef, type ComponentProps, type ReactNode, type SyntheticEvent } from 'react';
import { cx } from '../../lib/cx';
import { Button } from './Button';

export type ModalPlacement = 'center' | 'side';

export interface ModalSheetProps extends Omit<ComponentProps<'dialog'>, 'title' | 'open' | 'onClose' | 'children'> {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  /**
   * Below 768px every sheet docks to the bottom edge. From 768px `center` floats a centered dialog and
   * `side` docks a full-height panel to the right.
   */
  placement?: ModalPlacement;
  /** Extra controls rendered next to the close button in the header. */
  headerActions?: ReactNode;
}

const PLACEMENT_CLASS: Record<ModalPlacement, string> = {
  center:
    'md:top-1/2 md:bottom-auto md:left-1/2 md:max-h-[85dvh] md:w-[min(32rem,calc(100%-2rem))] md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-card',
  side: 'md:top-0 md:right-0 md:bottom-0 md:left-auto md:h-dvh md:max-h-none md:w-[min(26rem,100%)] md:rounded-none md:border-y-0 md:border-r-0 md:border-l-2 md:animate-[panel-in_160ms_ease-out]',
};

export function ModalSheet({
  open,
  onClose,
  title,
  children,
  placement = 'center',
  headerActions,
  className,
  ref,
  ...rest
}: ModalSheetProps) {
  const innerRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = innerRef.current;
    if (dialog === null) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  const setRefs = (node: HTMLDialogElement | null): void => {
    innerRef.current = node;
    if (typeof ref === 'function') {
      ref(node);
    } else if (ref) {
      ref.current = node;
    }
  };

  const handleCancel = (event: SyntheticEvent<HTMLDialogElement>): void => {
    event.preventDefault();
    onClose();
  };

  return (
    <dialog
      ref={setRefs}
      aria-labelledby={titleId}
      onCancel={handleCancel}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className={cx(
        'fixed inset-x-0 top-auto bottom-0 m-0 max-h-[92dvh] w-full max-w-none overflow-hidden rounded-t-card',
        'border-2 border-line bg-surface p-0 text-ink animate-[sheet-in_160ms_ease-out] backdrop:bg-black/60',
        'open:flex open:flex-col',
        PLACEMENT_CLASS[placement],
        className,
      )}
      {...rest}
    >
      <header className="flex shrink-0 items-center justify-between gap-2 border-b-2 border-line px-4 py-2">
        <h2 id={titleId} className="font-display text-lg font-semibold">
          {title}
        </h2>
        <div className="flex items-center gap-1">
          {headerActions}
          <Button variant="ghost" size="icon" aria-label="Close" onClick={onClose}>
            <X size={20} strokeWidth={1.75} aria-hidden="true" />
          </Button>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
        {open ? children : null}
      </div>
    </dialog>
  );
}
