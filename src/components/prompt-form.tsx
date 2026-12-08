import { type FileUIPart, isFileUIPart, isTextUIPart } from "ai";
import {
  ArrowUpIcon,
  DatabaseIcon,
  FoldVerticalIcon,
  MicIcon,
  PaperclipIcon,
  PlusIcon,
  SquareIcon,
  SquareSlashIcon,
  ZapIcon,
} from "lucide-react";
import {
  type ClipboardEvent,
  type FormEvent,
  type KeyboardEvent,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";

import { Attachments } from "@/components/chat-message";
import { convertFiles } from "@/components/convert-files";
import {
  ModelPicker,
  modeOption,
  OptionPicker,
  OptionSubmenu,
  reasoningOption,
} from "@/components/chat-settings";
import { Hint } from "@/components/hint";
import { McpPicker, promptEntries, resourceEntries, skillEntries } from "@/components/mcp-picker";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupText,
  InputGroupTextarea,
} from "@/components/ui/input-group";
import { compactNumber, t } from "@/i18n";
import { storeFile } from "@/lib/blobs";
import type { Model } from "@/lib/connection";
import { preloadConverter } from "@/lib/convert";
import { enabledServers, type PromptMessages } from "@/lib/mcp";
import { hasHardwareKeyboard, isTouchScreen } from "@/lib/pointer";
import { lockedSettings, type ResolvedSettings, type Settings } from "@/lib/settings";
import { useSkillCatalog } from "@/lib/skills";
import { useDictation } from "@/lib/speech";
import { carriesFiles } from "@/lib/uploads";
import { cn } from "@/lib/utils";

/** What the form of a chat offers besides messaging, which the form of a subagent in its narrow side panel leaves out. */
export interface PromptOptions {
  models: Model[];
  settings: ResolvedSettings;
  // tokens of the last exchange, compared against the model's context length
  contextUsed?: number;
  onSettingsChange: (patch: Partial<Settings>) => void;
  // messages of an MCP prompt that precede the user's own turn
  onInsertMessages: (messages: PromptMessages) => void;
  // summarizes the conversation, undefined if there is nothing to summarize
  onCompact?: () => void;
}

interface PromptFormProps {
  busy: boolean;
  // a reply runs that takes messages without attachments, see deliverMessage
  canSteer: boolean;
  // receives the files that are dropped on it, by default only the form
  dropTarget?: GlobalEventHandlers;
  options?: PromptOptions;
  // interrupt cuts the model call of the reply short, if it has not answered yet
  onSubmit: (text: string, files: FileUIPart[], interrupt: boolean) => void;
  onStop: () => void;
}

export function PromptForm({
  busy,
  canSteer,
  dropTarget,
  options,
  onSubmit,
  onStop,
}: PromptFormProps) {
  const [text, setText] = useState("");
  const [files, setFiles] = useState<FileUIPart[]>([]);
  const hasDraft = text.trim() !== "" || files.length > 0;
  const fileInput = useRef<HTMLInputElement>(null);
  const composer = useRef<HTMLDivElement>(null);
  const dictation = useDictation((spoken) =>
    setText((current) => [current, spoken].filter(Boolean).join(" ")),
  );
  const summarizeLabel = t(($) => $.composer.summarize);
  const servers = options === undefined ? [] : enabledServers(options.settings);
  const hasServers = servers.length > 0;
  const skills = [...useSkillCatalog(options?.settings.skillTools === true).skills.values()];
  // the skills are listed with the prompts, both of which a slash opens
  const hasPrompts = hasServers || skills.length > 0;
  const promptsLabel = t(($) =>
    skills.length === 0 ? $.mcp.prompts : hasServers ? $.skills.withPrompts : $.skills.title,
  );
  const [picker, setPicker] = useState<"resources" | "prompts">();
  const showMode = options !== undefined && hasServers && !lockedSettings.has("mode");
  const showReasoning =
    options !== undefined &&
    !lockedSettings.has("reasoning") &&
    options.settings.reasoningLevels.length > 1;
  const showModel = options !== undefined && !lockedSettings.has("model");
  const canDictate = dictation.supported && options !== undefined;
  const dictationLabel = t(($) => $.composer[dictation.listening ? "stopDictation" : "dictate"]);
  const contextLength = options?.settings.contextLength;
  const contextUsed = options?.contextUsed;
  const context =
    contextLength !== undefined && contextUsed !== undefined
      ? `${compactNumber.format(contextUsed)} / ${compactNumber.format(contextLength)}`
      : undefined;

  // The prompt's last user message becomes the draft, so it can be edited before sending.
  const insertPrompt = (messages: PromptMessages) => {
    const draft = messages.at(-1)?.role === "user" ? messages.at(-1) : undefined;
    const earlier = draft ? messages.slice(0, -1) : messages;

    if (earlier.length > 0) {
      options?.onInsertMessages(earlier);
    }

    if (draft) {
      setText(
        draft.parts
          .filter(isTextUIPart)
          .map((part) => part.text)
          .join("\n\n"),
      );
      setFiles((current) => [...current, ...draft.parts.filter(isFileUIPart)]);
    }
  };

  const addFiles = async (selected: FileList | null) => {
    const parts = await Promise.all((await convertFiles(selected ?? [])).map(storeFile));
    setFiles((current) => [...current, ...parts]);
  };

  // Dropped files are attached instead of the browser leaving the app to open them.
  const drop = useEffectEvent((event: DragEvent) => {
    event.preventDefault();
    event.stopPropagation();
    void addFiles(event.dataTransfer?.files ?? null);
  });

  useEffect(() => {
    const target = dropTarget ?? composer.current;
    const allow = (event: DragEvent) => {
      if (event.dataTransfer && carriesFiles(event.dataTransfer)) {
        event.preventDefault();
        preloadConverter();
      }
    };
    const handle = (event: DragEvent) => drop(event);
    target?.addEventListener("dragover", allow);
    target?.addEventListener("drop", handle);
    return () => {
      target?.removeEventListener("dragover", allow);
      target?.removeEventListener("drop", handle);
    };
  }, [dropTarget]);

  const send = (interrupt: boolean) => {
    if (!hasDraft) {
      return;
    }

    onSubmit(text, files, interrupt);
    setText("");
    setFiles([]);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    send(false);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // a slash in an empty message opens the skills and the prompts of the MCP servers
    if (event.key === "/" && text === "" && hasPrompts) {
      event.preventDefault();
      setPicker("prompts");
    } else if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing &&
      // on-screen keyboards have no Shift+Enter, so their Enter starts a new line
      (event.metaKey || event.ctrlKey || hasHardwareKeyboard())
    ) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  };

  const handlePaste = (event: ClipboardEvent) => {
    if (event.clipboardData.files.length > 0) {
      event.preventDefault();
      void addFiles(event.clipboardData.files);
    }
  };

  return (
    <form onSubmit={submit} className="mx-auto w-full max-w-3xl px-4 pb-safe-4">
      <InputGroup ref={composer}>
        {files.length > 0 && (
          <InputGroupAddon align="block-start">
            <Attachments
              files={files}
              onRemove={(index) => setFiles((current) => current.filter((_, i) => i !== index))}
            />
          </InputGroupAddon>
        )}
        <InputGroupTextarea
          // the on-screen keyboard would cover half of the screen right away
          autoFocus={!isTouchScreen()}
          aria-label={t(($) => $.common.message)}
          placeholder={t(($) => $.composer.placeholder)}
          enterKeyHint={hasHardwareKeyboard() ? "send" : "enter"}
          // leaves room for the chat while the on-screen keyboard is open
          className="max-h-[min(--spacing(64),calc(var(--viewport-height)*0.4))]"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
        />
        <InputGroupAddon align="block-end">
          {/* phones get one menu instead of a row of buttons, which would not fit */}
          {options && (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <InputGroupButton
                    size="icon-xs"
                    aria-label={t(($) => $.composer.more)}
                    className="sm:hidden"
                  />
                }
              >
                <PlusIcon />
              </DropdownMenuTrigger>
              <DropdownMenuContent side="top" className="w-56">
                <DropdownMenuItem onClick={() => fileInput.current?.click()}>
                  <PaperclipIcon />
                  {t(($) => $.common.attachFiles)}
                </DropdownMenuItem>
                {hasServers && (
                  <DropdownMenuItem onClick={() => setPicker("resources")}>
                    <DatabaseIcon />
                    {t(($) => $.mcp.resources)}
                  </DropdownMenuItem>
                )}
                {hasPrompts && (
                  <DropdownMenuItem onClick={() => setPicker("prompts")}>
                    <SquareSlashIcon />
                    {promptsLabel}
                  </DropdownMenuItem>
                )}
                {canDictate && (
                  <DropdownMenuItem onClick={() => void dictation.toggle()}>
                    <MicIcon />
                    {dictationLabel}
                  </DropdownMenuItem>
                )}
                {options.onCompact && (
                  <DropdownMenuItem disabled={busy} onClick={options.onCompact}>
                    <FoldVerticalIcon />
                    {summarizeLabel}
                  </DropdownMenuItem>
                )}
                {(showReasoning || showMode) && <DropdownMenuSeparator />}
                {showReasoning && (
                  <OptionSubmenu
                    option={reasoningOption(options.settings.reasoningLevels)}
                    value={options.settings.reasoning}
                    onChange={(reasoning) => options.onSettingsChange({ reasoning })}
                  />
                )}
                {showMode && (
                  <OptionSubmenu
                    option={modeOption}
                    value={options.settings.mode}
                    onChange={(mode) => options.onSettingsChange({ mode })}
                  />
                )}
                {context && (
                  <>
                    <DropdownMenuSeparator />
                    {/* a label has to be inside a group */}
                    <DropdownMenuGroup>
                      <DropdownMenuLabel className="tabular-nums">
                        {t(($) => $.composer.contextUsed)}: {context}
                      </DropdownMenuLabel>
                    </DropdownMenuGroup>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <Hint label={t(($) => $.common.attachFiles)}>
            <InputGroupButton
              size="icon-xs"
              className={cn(options && "max-sm:hidden")}
              onClick={() => fileInput.current?.click()}
            >
              <PaperclipIcon />
            </InputGroupButton>
          </Hint>
          {hasServers && (
            <McpPicker
              label={t(($) => $.mcp.resources)}
              icon={<DatabaseIcon />}
              className="max-sm:hidden"
              anchor={composer}
              open={picker === "resources"}
              onOpenChange={(open) => setPicker(open ? "resources" : undefined)}
              load={() => resourceEntries(servers)}
              onPick={(parts) => setFiles((current) => [...current, ...parts])}
            />
          )}
          {hasPrompts && (
            <McpPicker
              label={promptsLabel}
              icon={<SquareSlashIcon />}
              className="max-sm:hidden"
              anchor={composer}
              open={picker === "prompts"}
              onOpenChange={(open) => setPicker(open ? "prompts" : undefined)}
              load={async () => [...skillEntries(skills), ...(await promptEntries(servers))]}
              onPick={insertPrompt}
            />
          )}
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            onClick={preloadConverter}
            onChange={(event) => {
              void addFiles(event.target.files);
              event.target.value = "";
            }}
          />
          {canDictate && (
            <Hint label={dictationLabel}>
              <InputGroupButton
                size="icon-xs"
                variant={dictation.listening ? "secondary" : "ghost"}
                // on phones only while listening, so it can be stopped
                className={cn(!dictation.listening && "max-sm:hidden")}
                aria-pressed={dictation.listening}
                onClick={() => void dictation.toggle()}
              >
                <MicIcon />
              </InputGroupButton>
            </Hint>
          )}
          {showMode && (
            <OptionPicker
              option={modeOption}
              className="max-sm:hidden"
              value={options.settings.mode}
              onChange={(mode) => options.onSettingsChange({ mode })}
            />
          )}
          {showReasoning && (
            <OptionPicker
              option={reasoningOption(options.settings.reasoningLevels)}
              className="max-sm:hidden"
              value={options.settings.reasoning}
              onChange={(reasoning) => options.onSettingsChange({ reasoning })}
            />
          )}
          {showModel && (
            <ModelPicker
              value={options.settings.model}
              models={options.models}
              onChange={(model) => options.onSettingsChange({ model })}
            />
          )}
          <span className="ml-auto" />
          {options?.onCompact && (
            <Hint label={summarizeLabel}>
              <InputGroupButton
                size="icon-xs"
                className="max-sm:hidden"
                disabled={busy}
                onClick={options.onCompact}
              >
                <FoldVerticalIcon />
              </InputGroupButton>
            </Hint>
          )}
          {context && (
            <Hint label={t(($) => $.composer.contextUsed)}>
              <InputGroupText className="shrink-0 text-xs tabular-nums max-sm:hidden">
                {context}
              </InputGroupText>
            </Hint>
          )}
          {canSteer && hasDraft && files.length === 0 && (
            <Hint label={t(($) => $.composer.interrupt)}>
              <InputGroupButton size="icon-sm" className="shrink-0" onClick={() => send(true)}>
                <ZapIcon />
              </InputGroupButton>
            </Hint>
          )}
          {/* while busy, the message joins the reply or waits for it, left of the stop button */}
          {(!busy || hasDraft) && (
            <InputGroupButton
              size="icon-sm"
              variant="default"
              className="shrink-0"
              aria-label={t(($) => $.common.send)}
              type="submit"
            >
              <ArrowUpIcon />
            </InputGroupButton>
          )}
          {busy && (
            <InputGroupButton
              size="icon-sm"
              variant="default"
              className="shrink-0"
              aria-label={t(($) => $.composer.stop)}
              onClick={onStop}
            >
              <SquareIcon />
            </InputGroupButton>
          )}
        </InputGroupAddon>
      </InputGroup>
    </form>
  );
}
