import { ListChecksIcon, SquareCheckIcon, SquareIcon, Trash2Icon, XIcon } from "lucide-react";
import { type ReactNode, useCallback, useState } from "react";

import { Hint } from "@/components/hint";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  SidebarGroupAction,
  SidebarGroupLabel,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { useConfirm } from "@/hooks/use-confirm";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";

/** The items selected in a list for bulk actions, which is only selectable after start is called. */
export function useSelection<T>(items: readonly T[], keyOf: (item: T) => string) {
  const [chosen, setChosen] = useState<ReadonlySet<string>>();

  const toggle = useCallback(
    (key: string) =>
      setChosen((previous) => {
        const next = new Set(previous);

        if (!next.delete(key)) {
          next.add(key);
        }

        return next;
      }),
    [],
  );

  return {
    // listed items only, so that actions never touch entries deleted meanwhile or hidden by a search
    selected: chosen ? items.filter((item) => chosen.has(keyOf(item))) : [],
    selecting: chosen !== undefined,
    total: items.length,
    isSelected: (key: string) => chosen?.has(key) ?? false,
    toggle,
    start: () => setChosen(new Set()),
    stop: () => setChosen(undefined),
    setAll: (all: boolean) => setChosen(new Set(all ? items.map(keyOf) : [])),
  };
}

export type ListSelection<T> = ReturnType<typeof useSelection<T>>;

interface BulkAction {
  label: string;
  icon: ReactNode;
  run: () => void;
}

interface BulkActionsProps<T> {
  selected: readonly T[];
  // the action besides deleting, such as downloading
  action: BulkAction;
  onDelete: () => void;
  // ends or clears the selection
  close: Omit<BulkAction, "icon">;
  // of the label with the number
  className?: string;
}

/** The number of selected entries with the actions for all of them. */
export function BulkActions<T>({
  selected,
  action,
  onDelete,
  close,
  className,
}: BulkActionsProps<T>) {
  // a confirmation only covers the entries selected when it was asked for
  const deletion = useConfirm(onDelete, selected);

  return (
    <>
      <SidebarGroupLabel className={cn("flex-1 truncate", className)}>
        {t(($) => $.selection.selected, { count: selected.length })}
      </SidebarGroupLabel>
      <Hint label={action.label}>
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={selected.length === 0}
          onClick={action.run}
        >
          {action.icon}
        </Button>
      </Hint>
      {deletion.confirming ? (
        <Button variant="destructive" size="sm" onClick={deletion.click}>
          {t(($) => $.common.confirm)}
        </Button>
      ) : (
        <Hint label={t(($) => $.common.delete)}>
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={selected.length === 0}
            onClick={deletion.click}
          >
            <Trash2Icon />
          </Button>
        </Hint>
      )}
      <Hint label={close.label}>
        <Button variant="ghost" size="icon-sm" onClick={close.run}>
          <XIcon />
        </Button>
      </Hint>
    </>
  );
}

interface SelectableGroupLabelProps<T> {
  label: string;
  selection: ListSelection<T>;
  // the action besides deleting, such as downloading
  action: Omit<BulkAction, "run"> & { run: (items: T[]) => void };
  onDelete: (items: T[]) => void;
}

/** The label of a sidebar group, replaced by the bulk actions while selecting. */
export function SelectableGroupLabel<T>({
  label,
  selection,
  action,
  onDelete,
}: SelectableGroupLabelProps<T>) {
  const { selected, total } = selection;

  if (!selection.selecting) {
    return (
      <>
        <SidebarGroupLabel>{label}</SidebarGroupLabel>
        {total > 0 && (
          <Hint label={t(($) => $.selection.select)}>
            <SidebarGroupAction onClick={selection.start}>
              <ListChecksIcon />
            </SidebarGroupAction>
          </Hint>
        )}
      </>
    );
  }

  return (
    <div className="sticky top-0 z-10 flex h-8 shrink-0 items-center gap-0.5 bg-sidebar pl-2">
      <Checkbox
        aria-label={t(($) => $.selection.selectAll)}
        disabled={total === 0}
        checked={total > 0 && selected.length === total}
        onCheckedChange={selection.setAll}
      />
      <BulkActions
        selected={selected}
        action={{ ...action, run: () => action.run(selected) }}
        onDelete={() => {
          onDelete(selected);
          selection.stop();
        }}
        close={{ label: t(($) => $.common.done), run: selection.stop }}
        className="px-2"
      />
    </div>
  );
}

interface SelectionItemProps<T> {
  selection: ListSelection<T>;
  id: string;
  label: string;
}

/** An entry while selecting, which toggles its selection instead of opening it. */
export function SelectionItem<T>({ selection, id, label }: SelectionItemProps<T>) {
  const selected = selection.isSelected(id);

  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        isActive={selected}
        aria-pressed={selected}
        onClick={() => selection.toggle(id)}
      >
        {selected ? <SquareCheckIcon /> : <SquareIcon />}
        <span className="truncate">{label}</span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}
