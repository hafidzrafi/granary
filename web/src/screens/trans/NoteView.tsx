import { jakartaDate, monthBounds } from '@granary/shared';
import { Check, Pencil, Pin, Plus, Trash2 } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import { useEntry } from '../../components/layout/AppShell';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { ModalSheet } from '../../components/ui/ModalSheet';
import { RibbonBadge } from '../../components/ui/RibbonBadge';
import { api, errorMessage, isAbortError, type NoteRecord } from '../../lib/api';
import { cx } from '../../lib/cx';
import {
  RIBBON_NAMES,
  formatDayLabel,
  formatMonthLabel,
  ribbonColorVar,
  ribbonIndexForName,
} from '../../lib/format';

export interface NoteViewProps {
  month: string;
}

interface NoteDraft {
  readonly noteDate: string;
  readonly title: string;
  readonly body: string;
  readonly color: string;
  readonly isPinned: boolean;
}

function defaultDateForMonth(month: string): string {
  const today = jakartaDate();
  if (today.startsWith(`${month}-`)) {
    return today;
  }
  return monthBounds(month).startDate;
}

function capitalize(value: string): string {
  return value === '' ? value : `${value.slice(0, 1).toUpperCase()}${value.slice(1)}`;
}

function sortNotes(items: readonly NoteRecord[]): NoteRecord[] {
  return [...items].sort((a, b) => {
    if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
    if (a.noteDate !== b.noteDate) return b.noteDate.localeCompare(a.noteDate);
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

export function NoteView({ month }: NoteViewProps) {
  const { mutationVersion, notifyMutation } = useEntry();
  const [notes, setNotes] = useState<readonly NoteRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingNote, setEditingNote] = useState<NoteRecord | null>(null);
  const [draft, setDraft] = useState<NoteDraft>(() => ({
    noteDate: defaultDateForMonth(month),
    title: '',
    body: '',
    color: 'default',
    isPinned: false,
  }));
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [pinBusyId, setPinBusyId] = useState<string | null>(null);

  const dateInputId = useId();
  const titleInputId = useId();
  const bodyInputId = useId();

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    api.notes
      .list({ month, pinnedOnly: pinnedOnly ? true : undefined }, { signal: controller.signal })
      .then((items) => {
        setNotes(sortNotes(items));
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
  }, [month, pinnedOnly, mutationVersion, refreshTick]);

  const openCreateModal = (): void => {
    setEditingNote(null);
    setDraft({
      noteDate: defaultDateForMonth(month),
      title: '',
      body: '',
      color: 'default',
      isPinned: false,
    });
    setConfirmDelete(false);
    setFormError(null);
    setModalOpen(true);
  };

  const openEditModal = (note: NoteRecord): void => {
    setEditingNote(note);
    setDraft({
      noteDate: note.noteDate,
      title: note.title,
      body: note.body,
      color: note.color,
      isPinned: note.isPinned,
    });
    setConfirmDelete(false);
    setFormError(null);
    setModalOpen(true);
  };

  const handleTogglePin = async (note: NoteRecord): Promise<void> => {
    setPinBusyId(note.id);
    setError(null);
    try {
      const updated = await api.notes.update(note.id, { isPinned: !note.isPinned });
      setNotes((prev) => {
        const replaced = prev.map((item) => (item.id === updated.id ? updated : item));
        const filtered = pinnedOnly ? replaced.filter((item) => item.isPinned) : replaced;
        return sortNotes(filtered);
      });
      notifyMutation();
    } catch (err: unknown) {
      setError(errorMessage(err));
    } finally {
      setPinBusyId(null);
    }
  };

  const handleSave = async (): Promise<void> => {
    const trimmedTitle = draft.title.trim();
    const trimmedBody = draft.body.trim();
    if (trimmedTitle === '' && trimmedBody === '') {
      setFormError('Add a title or memo text before saving.');
      return;
    }

    setSaving(true);
    setFormError(null);
    try {
      if (editingNote === null) {
        await api.notes.create({
          noteDate: draft.noteDate,
          title: trimmedTitle,
          body: trimmedBody,
          color: draft.color,
          isPinned: draft.isPinned,
        });
      } else {
        await api.notes.update(editingNote.id, {
          noteDate: draft.noteDate,
          title: trimmedTitle,
          body: trimmedBody,
          color: draft.color,
          isPinned: draft.isPinned,
        });
      }
      notifyMutation();
      setRefreshTick((tick) => tick + 1);
      setModalOpen(false);
    } catch (err: unknown) {
      setFormError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (): Promise<void> => {
    if (editingNote === null) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      await api.notes.remove(editingNote.id);
      notifyMutation();
      setRefreshTick((tick) => tick + 1);
      setModalOpen(false);
    } catch (err: unknown) {
      setFormError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const pinnedCount = useMemo(() => notes.filter((n) => n.isPinned).length, [notes]);

  return (
    <div className="flex flex-col gap-4 p-4 md:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="font-display text-base font-semibold text-ink">Notes</h2>
          <span className="font-mono text-xs text-ink-muted tabular-nums">
            {formatMonthLabel(month)} ({notes.length})
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-pressed={pinnedOnly}
            onClick={() => {
              setPinnedOnly((prev) => !prev);
            }}
            className={cx(
              'inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full border-[1.5px] px-3.5 text-xs font-bold transition-colors duration-120 ease-out md:min-h-9',
              pinnedOnly
                ? 'border-keyline bg-fill-warning text-ribbon-ink'
                : 'border-line-strong bg-transparent text-ink-muted hover:border-keyline hover:text-ink',
            )}
          >
            <Pin size={14} strokeWidth={1.75} aria-hidden="true" />
            Pinned{pinnedCount > 0 ? ` (${String(pinnedCount)})` : ''}
          </button>

          <Button variant="solid" tone="available" size="sm" onClick={openCreateModal}>
            <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
            New Note
          </Button>
        </div>
      </div>

      {error !== null ? (
        <div role="alert" className="flex items-center justify-between gap-2 rounded-control border-[1.5px] border-expense bg-surface px-3 py-2 text-xs font-bold text-expense">
          <span>{error}</span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setRefreshTick((tick) => tick + 1);
            }}
          >
            Retry
          </Button>
        </div>
      ) : null}

      {loading && notes.length === 0 ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2" role="status" aria-live="polite">
          <div className="h-36 rounded-card border-2 border-line bg-surface" />
          <div className="h-36 rounded-card border-2 border-line bg-surface" />
        </div>
      ) : notes.length === 0 ? (
        <Card className="flex flex-col items-start gap-3 py-6">
          <p className="text-sm text-ink-secondary">
            {pinnedOnly
              ? `No pinned notes in ${formatMonthLabel(month)}.`
              : `No notes recorded for ${formatMonthLabel(month)} yet.`}
          </p>
          <Button variant="solid" tone="available" size="sm" onClick={openCreateModal}>
            <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
            Add First Note
          </Button>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {notes.map((note) => {
            const ribbonSlot = ribbonIndexForName(note.color);
            return (
              <Card
                key={note.id}
                className={cx(
                  'flex flex-col gap-2.5 transition-colors duration-120 ease-out',
                  note.isPinned && 'border-keyline',
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="inline-flex items-center rounded-full border border-line-strong bg-canvas px-2.5 py-0.5 font-mono text-[11px] font-semibold text-ink-secondary tabular-nums">
                      {formatDayLabel(note.noteDate)}
                    </span>
                    {ribbonSlot !== null ? (
                      <RibbonBadge ribbonSlot={ribbonSlot}>{capitalize(note.color)}</RibbonBadge>
                    ) : null}
                  </div>

                  <div className="flex items-center gap-1">
                    <Button
                      variant={note.isPinned ? 'solid' : 'ghost'}
                      tone={note.isPinned ? 'warning' : 'neutral'}
                      size="icon"
                      disabled={pinBusyId === note.id}
                      aria-pressed={note.isPinned}
                      aria-label={note.isPinned ? 'Unpin note' : 'Pin note'}
                      onClick={() => {
                        void handleTogglePin(note);
                      }}
                    >
                      <Pin size={16} strokeWidth={1.75} aria-hidden="true" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Edit ${note.title || 'note'}`}
                      onClick={() => {
                        openEditModal(note);
                      }}
                    >
                      <Pencil size={16} strokeWidth={1.75} aria-hidden="true" />
                    </Button>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    openEditModal(note);
                  }}
                  className="flex flex-1 cursor-pointer flex-col items-start gap-1 text-left"
                >
                  <h3 className="font-display text-base font-semibold text-ink">
                    {note.title !== '' ? note.title : 'Untitled Note'}
                  </h3>
                  {note.body !== '' ? (
                    <p className="line-clamp-5 text-sm whitespace-pre-wrap text-ink-secondary">{note.body}</p>
                  ) : null}
                </button>
              </Card>
            );
          })}
        </div>
      )}

      <ModalSheet
        open={modalOpen}
        onClose={() => {
          setModalOpen(false);
        }}
        title={editingNote === null ? 'New Note' : 'Edit Note'}
        placement="center"
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void handleSave();
          }}
          className="flex flex-col gap-4"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_auto]">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={dateInputId} className="text-xs font-bold text-ink-muted">
                Date
              </label>
              <input
                id={dateInputId}
                type="date"
                required
                value={draft.noteDate}
                onChange={(event) => {
                  setDraft((prev) => ({ ...prev, noteDate: event.target.value }));
                }}
                className="min-h-11 rounded-control border-[1.5px] border-line-strong bg-canvas px-3 font-mono text-sm font-semibold text-ink tabular-nums"
              />
            </div>

            <div className="flex flex-col justify-end">
              <Button
                variant={draft.isPinned ? 'solid' : 'outline'}
                tone={draft.isPinned ? 'warning' : 'neutral'}
                size="md"
                aria-pressed={draft.isPinned}
                onClick={() => {
                  setDraft((prev) => ({ ...prev, isPinned: !prev.isPinned }));
                }}
              >
                <Pin size={16} strokeWidth={1.75} aria-hidden="true" />
                {draft.isPinned ? 'Pinned' : 'Pin Note'}
              </Button>
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={titleInputId} className="text-xs font-bold text-ink-muted">
              Title
            </label>
            <input
              id={titleInputId}
              type="text"
              maxLength={120}
              value={draft.title}
              placeholder="e.g. Monthly bill checklist"
              onChange={(event) => {
                setDraft((prev) => ({ ...prev, title: event.target.value }));
                setFormError(null);
              }}
              className="min-h-11 rounded-control border-[1.5px] border-line-strong bg-canvas px-3 text-sm font-semibold text-ink"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={bodyInputId} className="text-xs font-bold text-ink-muted">
              Memo
            </label>
            <textarea
              id={bodyInputId}
              rows={5}
              maxLength={10000}
              value={draft.body}
              placeholder="Write reminders, transfer receipts, or budget notes..."
              onChange={(event) => {
                setDraft((prev) => ({ ...prev, body: event.target.value }));
                setFormError(null);
              }}
              className="rounded-control border-[1.5px] border-line-strong bg-canvas p-3 text-sm font-medium text-ink"
            />
          </div>

          <div className="flex flex-col gap-2">
            <span className="text-xs font-bold text-ink-muted">Ribbon Color</span>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Ribbon color picker">
              <button
                type="button"
                aria-pressed={draft.color === 'default'}
                onClick={() => {
                  setDraft((prev) => ({ ...prev, color: 'default' }));
                }}
                className={cx(
                  'inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full border-[1.5px] px-3 text-xs font-bold',
                  draft.color === 'default'
                    ? 'border-keyline bg-elevated text-ink'
                    : 'border-line-strong bg-canvas text-ink-muted hover:text-ink',
                )}
              >
                {draft.color === 'default' ? <Check size={14} strokeWidth={2} aria-hidden="true" /> : null}
                Default
              </button>

              {RIBBON_NAMES.map((name, idx) => {
                const selected = draft.color === name;
                return (
                  <button
                    key={name}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => {
                      setDraft((prev) => ({ ...prev, color: name }));
                    }}
                    style={{ background: ribbonColorVar(idx) }}
                    className={cx(
                      'inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full border-[1.5px] px-3 text-xs font-bold text-ribbon-ink',
                      selected ? 'border-keyline ring-2 ring-keyline ring-offset-2 ring-offset-surface' : 'border-keyline/70',
                    )}
                  >
                    {selected ? <Check size={14} strokeWidth={2} aria-hidden="true" /> : null}
                    {capitalize(name)}
                  </button>
                );
              })}
            </div>
          </div>

          {formError !== null ? (
            <p role="alert" className="rounded-control border-[1.5px] border-expense bg-canvas px-3 py-2 text-xs font-bold text-expense">
              {formError}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t-2 border-line pt-3">
            {editingNote !== null ? (
              <Button
                variant={confirmDelete ? 'solid' : 'outline'}
                tone="expense"
                size="md"
                disabled={saving}
                onClick={() => {
                  void handleDelete();
                }}
              >
                <Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />
                {confirmDelete ? 'Confirm Delete' : 'Delete'}
              </Button>
            ) : (
              <span />
            )}

            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="md"
                disabled={saving}
                onClick={() => {
                  setModalOpen(false);
                }}
              >
                Cancel
              </Button>
              <Button type="submit" variant="solid" tone="available" size="md" disabled={saving}>
                {saving ? 'Saving...' : editingNote === null ? 'Create Note' : 'Save Note'}
              </Button>
            </div>
          </div>
        </form>
      </ModalSheet>
    </div>
  );
}
