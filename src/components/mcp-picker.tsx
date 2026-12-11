import { Combobox as ComboboxPrimitive } from "@base-ui/react";
import type { FileUIPart } from "ai";
import {
  type FormEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
} from "react";

import { DialogBody, DialogPanel } from "@/components/dialog-panel";
import { Hint } from "@/components/hint";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@/components/ui/combobox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroupButton } from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import { reportServerError, toastError } from "@/components/toaster";
import { t } from "@/i18n";
import { isTouchScreen } from "@/lib/pointer";
import { type McpServer } from "@/lib/mcp";
import {
  complete,
  type CompletionRef,
  getPrompt,
  listPrompts,
  listResources,
  type PromptMessages,
  readResource,
} from "@/lib/mcp-prompts";
import type { Skill } from "@/lib/skills";
import { expandTemplate, templateVariables } from "@/lib/uri-template";
import { errorMessage } from "@/lib/utils";

interface Argument {
  name: string;
  description?: string;
  required: boolean;
}

/** Something a server or the app offers, which is opened with values for its arguments. */
interface PickerEntry<T> {
  key: string;
  // the name of the server, or the kind of what the app offers
  source: string;
  title: string;
  description?: string;
  arguments: Argument[];
  // suggestions for an argument, given its current value and the values of the others
  complete?: (
    argument: string,
    value: string,
    context: Record<string, string>,
  ) => Promise<string[]>;
  // the signal aborts once the user abandons the entry, which also ends the server's requests for input
  open: (values: Record<string, string>, signal: AbortSignal) => Promise<T>;
}

/** A signal, read when a request starts, that aborts once the component unmounts. */
function useUnmountSignal(): () => AbortSignal {
  const controller = useRef<AbortController>(undefined);

  useEffect(() => {
    const current = new AbortController();
    controller.current = current;
    return () => current.abort();
  }, []);

  return () => controller.current?.signal ?? AbortSignal.abort();
}

/** Completions of a server for the arguments of the referenced prompt or resource template. */
const completer =
  (server: McpServer, ref: CompletionRef) =>
  (argument: string, value: string, context: Record<string, string>) =>
    complete(server, ref, argument, value, context);

/** The resources and resource templates of the servers, read into attachable parts. */
export async function resourceEntries(servers: McpServer[]): Promise<PickerEntry<FileUIPart[]>[]> {
  const { resources, templates } = await listResources(servers, reportServerError);
  return [
    ...resources.map(({ server, resource }) => ({
      key: `${server.name} ${resource.uri}`,
      source: server.name,
      title: resource.title ?? resource.name,
      description: resource.description ?? resource.uri,
      arguments: [],
      open: (_values: Record<string, string>, signal: AbortSignal) =>
        readResource(server, resource.uri, signal),
    })),
    ...templates.map(({ server, template }) => ({
      key: `${server.name} ${template.uriTemplate}`,
      source: server.name,
      title: template.title ?? template.name,
      description: template.description ?? template.uriTemplate,
      arguments: templateVariables(template.uriTemplate).map((name) => ({ name, required: false })),
      complete: completer(server, { type: "ref/resource", uri: template.uriTemplate }),
      open: (values: Record<string, string>, signal: AbortSignal) =>
        readResource(server, expandTemplate(template.uriTemplate, values), signal),
    })),
  ];
}

/** The prompts of the servers, expanded into chat messages. */
export async function promptEntries(servers: McpServer[]): Promise<PickerEntry<PromptMessages>[]> {
  return (await listPrompts(servers, reportServerError)).map(({ server, prompt }) => ({
    key: `${server.name} ${prompt.name}`,
    source: server.name,
    title: prompt.title ?? prompt.name,
    description: prompt.description,
    arguments: (prompt.arguments ?? []).map((argument) => ({
      name: argument.name,
      description: argument.description,
      required: argument.required ?? false,
    })),
    complete: completer(server, { type: "ref/prompt", name: prompt.name }),
    open: (values: Record<string, string>, signal: AbortSignal) =>
      getPrompt(server, prompt.name, values, signal),
  }));
}

/** The skills, which insert a request to use them into the message. */
export function skillEntries(skills: readonly Skill[]): PickerEntry<PromptMessages>[] {
  return skills.map((skill) => ({
    // server names cannot contain a colon
    key: `skill:${skill.name}`,
    source: t(($) => $.skills.source),
    title: skill.name,
    description: skill.description,
    arguments: [],
    open: async () => [
      {
        role: "user",
        parts: [{ type: "text", text: t(($) => $.skills.use, { name: skill.name }) }],
      },
    ],
  }));
}

/** A text field whose suggestions come from the server's completions. */
function ArgumentInput<T>({
  entry,
  argument,
  values,
  onChange,
}: {
  entry: PickerEntry<T>;
  argument: Argument;
  values: Record<string, string>;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const value = values[argument.name] ?? "";
  const timer = useRef<number>(undefined);
  // the number of the latest request for suggestions
  const latest = useRef(0);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  // Only the edited field asks for suggestions, once typing pauses.
  const suggest = (text: string) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(async () => {
      const context = Object.fromEntries(
        Object.entries(values).filter(([name]) => name !== argument.name),
      );
      const request = (latest.current += 1);
      const next = (await entry.complete?.(argument.name, text, context)) ?? [];

      // a slower answer to an earlier request must not replace a later one
      if (request === latest.current) {
        setSuggestions(next);
      }
    }, 250);
  };

  return (
    <Field>
      <FieldLabel htmlFor={id}>{argument.name}</FieldLabel>
      <Input
        id={id}
        list={`${id}-suggestions`}
        autoComplete="off"
        required={argument.required}
        value={value}
        onFocus={() => suggest(value)}
        onChange={(event) => {
          onChange(event.target.value);
          suggest(event.target.value);
        }}
      />
      <datalist id={`${id}-suggestions`}>
        {suggestions.map((suggestion) => (
          <option key={suggestion} value={suggestion}>
            {suggestion}
          </option>
        ))}
      </datalist>
      {argument.description && <FieldDescription>{argument.description}</FieldDescription>}
    </Field>
  );
}

/** Asks for the arguments of an entry and opens it with them. */
function ArgumentDialog<T>({
  entry,
  onOpen,
  onClose,
}: {
  entry: PickerEntry<T>;
  onOpen: (values: Record<string, string>, signal: AbortSignal) => Promise<void>;
  onClose: () => void;
}) {
  const unmounted = useUnmountSignal();
  const [values, setValues] = useState<Record<string, string>>({});
  const [error, setError] = useState<string>();
  const [opening, setOpening] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    // React passes submit events up through the dialog's portal to any enclosing form
    event.stopPropagation();
    setOpening(true);

    try {
      // empty optional arguments are left out, which drops them from templates
      await onOpen(
        Object.fromEntries(Object.entries(values).filter(([, value]) => value !== "")),
        unmounted(),
      );
      onClose();
    } catch (failure) {
      setError(errorMessage(failure));
    }

    setOpening(false);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPanel>
        <form onSubmit={(event) => void submit(event)} className="contents">
          <DialogHeader>
            <DialogTitle>{entry.title}</DialogTitle>
            <DialogDescription>
              {entry.source}
              {entry.description && ` · ${entry.description}`}
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <FieldGroup>
              {entry.arguments.map((argument) => (
                <ArgumentInput
                  key={argument.name}
                  entry={entry}
                  argument={argument}
                  values={values}
                  onChange={(value) => setValues({ ...values, [argument.name]: value })}
                />
              ))}
            </FieldGroup>
          </DialogBody>
          <DialogFooter>
            <Button type="submit" disabled={opening}>
              {opening && (
                <Spinner data-icon="inline-start" aria-label={t(($) => $.common.loading)} />
              )}
              {t(($) => $.mcp.insert)}
            </Button>
          </DialogFooter>
        </form>
      </DialogPanel>
    </Dialog>
  );
}

interface McpPickerProps<T> {
  label: string;
  icon: ReactNode;
  // controlled, so that typing a slash can open the prompts
  open: boolean;
  onOpenChange: (open: boolean) => void;
  load: () => Promise<PickerEntry<T>[]>;
  onPick: (value: T) => void;
  // the list opens at this element, so it can also be opened while the trigger is hidden
  anchor: RefObject<HTMLElement | null>;
  className?: string;
}

/** A searchable list of what the servers offer, which asks for arguments if needed and hands the result back. */
export function McpPicker<T>({
  label,
  icon,
  open,
  onOpenChange,
  load,
  onPick,
  anchor,
  className,
}: McpPickerProps<T>) {
  const [entries, setEntries] = useState<PickerEntry<T>[]>();
  const [selected, setSelected] = useState<PickerEntry<T>>();

  // the latest load function, without reloading whenever the parent renders a new one
  const list = useEffectEvent(() => load());

  // listed afresh on every opening, so the servers' current offers are shown
  useEffect(() => {
    if (open) {
      list().then(setEntries, (error: unknown) => toastError(label, error));
    }
  }, [open, label]);

  const unmounted = useUnmountSignal();

  // the result of an entry that the user abandoned meanwhile is dropped
  const openEntry = async (
    entry: PickerEntry<T>,
    values: Record<string, string>,
    signal: AbortSignal,
  ) => {
    const value = await entry.open(values, signal);
    signal.throwIfAborted();
    onPick(value);
  };

  const pick = async (entry: PickerEntry<T>) => {
    const signal = unmounted();

    try {
      await openEntry(entry, {}, signal);
    } catch (error) {
      if (!signal.aborted) {
        toastError(entry.title, error);
      }
    }
  };

  return (
    <>
      <Combobox
        items={entries ?? []}
        value={null}
        open={open}
        onOpenChange={onOpenChange}
        itemToStringLabel={(entry: PickerEntry<T>) =>
          [entry.title, entry.source, entry.description].join(" ")
        }
        onValueChange={(entry) => {
          if (entry === null) {
            return;
          }

          if (entry.arguments.length === 0) {
            void pick(entry);
          } else {
            setSelected(entry);
          }
        }}
      >
        <Hint label={label}>
          {/* the primitive trigger, since the styled one adds a chevron to the icon button */}
          <ComboboxPrimitive.Trigger
            render={<InputGroupButton size="icon-xs" aria-label={label} className={className} />}
          >
            {icon}
          </ComboboxPrimitive.Trigger>
        </Hint>
        {/* focusing the search on touch screens would cover the list with the keyboard */}
        <ComboboxContent anchor={anchor} initialFocus={!isTouchScreen()}>
          <ComboboxInput showTrigger={false} placeholder={t(($) => $.mcp.search)} />
          <ComboboxEmpty>
            {t(($) => (entries === undefined ? $.common.loading : $.mcp.empty))}
          </ComboboxEmpty>
          <ComboboxList>
            {(entry: PickerEntry<T>) => (
              <ComboboxItem key={entry.key} value={entry}>
                <span className="flex min-w-0 flex-col">
                  <span className="truncate">{entry.title}</span>
                  <span className="truncate text-xs text-muted-foreground">
                    {entry.source}
                    {entry.description && ` · ${entry.description}`}
                  </span>
                </span>
              </ComboboxItem>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
      {selected && (
        <ArgumentDialog
          entry={selected}
          onOpen={(values, signal) => openEntry(selected, values, signal)}
          onClose={() => setSelected(undefined)}
        />
      )}
    </>
  );
}
