import { Bookmark, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, errorMessage, isAbortError, type BookmarkRecord } from '../../lib/api';
import { AmountText } from '../ui/AmountText';
import { Button } from '../ui/Button';
import { ModalSheet } from '../ui/ModalSheet';
import { RibbonBadge, type RibbonTone } from '../ui/RibbonBadge';

const TYPE_TONE: Record<BookmarkRecord['type'], RibbonTone> = {
  income: 'income',
  expense: 'expense',
  transfer: 'transfer',
};

const TYPE_LABEL: Record<BookmarkRecord['type'], string> = {
  income: 'Income',
  expense: 'Expense',
  transfer: 'Transfer',
};

export interface BookmarkPickerProps {
  open: boolean;
  onClose: () => void;
  onSelect: (bookmark: BookmarkRecord) => void;
  accountNames?: ReadonlyMap<string, string>;
  categoryNames?: ReadonlyMap<string, string>;
}

export function BookmarkPicker({
  open,
  onClose,
  onSelect,
  accountNames,
  categoryNames,
}: BookmarkPickerProps) {
  const [items, setItems] = useState<readonly BookmarkRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    api.bookmarks
      .list({ signal: controller.signal })
      .then((rows) => {
        setItems(rows);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (isAbortError(err)) return;
        setError(errorMessage(err));
        setLoading(false);
      });
    return () => {
      controller.abort();
    };
  }, [open]);

  const handleDelete = async (id: string): Promise<void> => {
    setDeletingId(id);
    setError(null);
    try {
      await api.bookmarks.remove(id);
      setItems((prev) => prev.filter((item) => item.id !== id));
    } catch (err: unknown) {
      setError(errorMessage(err));
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <ModalSheet open={open} onClose={onClose} title="Bookmarks" placement="center">
      {error !== null ? (
        <p className="mb-3 rounded-control border-[1.5px] border-expense bg-canvas px-3 py-2 text-xs font-bold text-expense">
          {error}
        </p>
      ) : null}

      {loading ? (
        <p className="py-6 text-center text-sm text-ink-muted">Loading bookmarks...</p>
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center gap-2 py-8 text-center">
          <Bookmark size={22} strokeWidth={1.75} className="text-ink-muted" aria-hidden="true" />
          <p className="text-sm font-bold text-ink">No saved bookmarks yet</p>
          <p className="max-w-xs text-xs text-ink-muted">
            Save frequent transactions as bookmarks from any entry to pre-fill fields in one tap.
          </p>
        </div>
      ) : (
        <div className="flex max-h-[55dvh] flex-col gap-2 overflow-y-auto pr-1">
          {items.map((item) => {
            const accName = accountNames?.get(item.accountId);
            const toAccName = item.toAccountId !== null ? accountNames?.get(item.toAccountId) : undefined;
            const catName = item.categoryId !== null ? categoryNames?.get(item.categoryId) : undefined;
            const subtitle =
              item.type === 'transfer'
                ? `${accName ?? 'Account'} -> ${toAccName ?? 'Destination'}`
                : [catName, accName].filter((v): v is string => v !== undefined).join(' · ');

            return (
              <div
                key={item.id}
                className="flex items-center gap-2 rounded-card border-2 border-line bg-canvas p-2"
              >
                <button
                  type="button"
                  onClick={() => {
                    onSelect(item);
                    onClose();
                  }}
                  className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 rounded-control px-2 py-1.5 text-left hover:bg-elevated"
                >
                  <div className="flex min-w-0 flex-col gap-1">
                    <div className="flex items-center gap-2">
                      <RibbonBadge tone={TYPE_TONE[item.type]}>{TYPE_LABEL[item.type]}</RibbonBadge>
                      <span className="truncate text-sm font-bold text-ink">{item.name}</span>
                    </div>
                    {subtitle !== '' ? <span className="truncate text-xs text-ink-muted">{subtitle}</span> : null}
                  </div>
                  {item.amount > 0 ? (
                    <AmountText
                      amount={item.amount}
                      tone={item.type === 'income' ? 'income' : item.type === 'expense' ? 'expense' : 'transfer'}
                    />
                  ) : (
                    <span className="font-mono text-xs text-ink-muted">Any</span>
                  )}
                </button>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Delete bookmark ${item.name}`}
                  disabled={deletingId === item.id}
                  onClick={() => {
                    void handleDelete(item.id);
                  }}
                >
                  <Trash2 size={16} strokeWidth={1.75} className="text-ink-muted hover:text-expense" aria-hidden="true" />
                </Button>
              </div>
            );
          })}
        </div>
      )}
    </ModalSheet>
  );
}
