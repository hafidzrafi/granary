import { X } from 'lucide-react';
import { useEffect, useId, useRef, type ComponentProps, type ReactNode, type SyntheticEvent } from 'react';
import { cx } from '../../lib/cx';
import { pushModalHistory } from '../../lib/modalHistory';
import { Button } from './Button';

export type ModalPlacement = 'center' | 'side';
export type ModalMobilePresentation = 'sheet' | 'fullscreen';

export interface ModalSheetProps extends Omit<ComponentProps<'dialog'>, 'title' | 'open' | 'onClose' | 'children'> {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  /**
   * From 768px `center` floats a centered dialog and `side` docks a full-height panel to the right.
   */
  placement?: ModalPlacement;
  /**
   * Below 768px `sheet` docks to the bottom edge and `fullscreen` occupies the entire viewport (`100dvh`).
   */
  mobilePresentation?: ModalMobilePresentation;
  /** Omits the header's bottom divider rule when the body provides its own full-bleed header strip. */
  hideHeaderBorder?: boolean;
  /** Reduces header padding and title size for dense mobile flows. */
  compactHeader?: boolean;
  /** Extra classes merged onto the scrollable body wrapper. */
  bodyClassName?: string;
  /** Extra controls rendered next to the close button in the header. */
  headerActions?: ReactNode;
}

const MOBILE_PRESENTATION_CLASS: Record<ModalMobilePresentation, string> = {
  sheet: 'inset-x-0 top-auto bottom-0 max-h-[92dvh] rounded-t-card border-2',
  fullscreen: 'inset-0 top-0 bottom-0 h-dvh max-h-dvh rounded-none border-0',
};

const PLACEMENT_CLASS: Record<ModalPlacement, string> = {
  center:
    'md:inset-auto md:top-1/2 md:right-auto md:bottom-auto md:left-1/2 md:h-auto md:max-h-[85dvh] md:w-[min(32rem,calc(100%-2rem))] md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-card md:border-2',
  side: 'md:top-0 md:right-0 md:bottom-0 md:left-auto md:h-dvh md:max-h-none md:w-[min(26rem,100%)] md:rounded-none md:border-y-0 md:border-r-0 md:border-l-2 md:animate-[panel-in_160ms_ease-out]',
};

export function ModalSheet({
  open,
  onClose,
  title,
  children,
  placement = 'center',
  mobilePresentation = 'sheet',
  hideHeaderBorder = false,
  compactHeader = false,
  bodyClassName,
  headerActions,
  className,
  ref,
  ...rest
}: ModalSheetProps) {
  const innerRef = useRef<HTMLDialogElement | null>(null);
  const onCloseRef = useRef(onClose);
  const titleId = useId();

  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    const dialog = innerRef.current;
    if (dialog === null) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    return pushModalHistory(() => {
      onCloseRef.current();
    });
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
        'fixed m-0 w-full max-w-none overflow-hidden',
        'border-line bg-surface p-0 text-ink animate-[sheet-in_160ms_ease-out] backdrop:bg-black/60',
        'open:flex open:flex-col',
        MOBILE_PRESENTATION_CLASS[mobilePresentation],
        PLACEMENT_CLASS[placement],
        className,
      )}
      {...rest}
    >
      <header
        className={cx(
          'flex shrink-0 items-center justify-between gap-2',
          !hideHeaderBorder && 'border-b-2 border-line',
          compactHeader ? 'px-3 py-1.5' : 'px-4 py-2',
          mobilePresentation === 'fullscreen' && 'pt-[max(0.5rem,env(safe-area-inset-top))] md:pt-2',
        )}
      >
        <h2
          id={titleId}
          className={cx('min-w-0 truncate font-display font-semibold', compactHeader ? 'text-base' : 'text-lg')}
        >
          {title}
        </h2>
        <div className="flex shrink-0 items-center gap-1">
          {headerActions}
          <Button variant="ghost" size="icon" aria-label="Close" onClick={onClose}>
            <X size={20} strokeWidth={1.75} aria-hidden="true" />
          </Button>
        </div>
      </header>
      <div
        className={cx(
          'min-h-0 flex-1 overflow-y-auto px-4 pt-4 pb-[calc(1.75rem+env(safe-area-inset-bottom))]',
          bodyClassName,
        )}
      >
        {open ? children : null}
      </div>
    </dialog>
  );
}
