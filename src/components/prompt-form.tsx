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
import { Spinner } from "@/components/ui/spinner";
import { compactNumber, t } from "@/i18n";
import { storeFile } from "@/lib/blobs";
import type { Model } from "@/lib/connection";
import { preloadConverter } from "@/lib/convert";
import { enabledServers } from "@/lib/mcp";
import { type PromptMessages } from "@/lib/mcp-prompts";
import { hasHardwareKeyboard, isTouchScreen } from "@/lib/pointer";
import { lockedSettings, type ResolvedSettings, type Settings } from "@/lib/settings";
import { useSkills } from "@/lib/skills";
import { useDictation } from "@/lib/speech";
import { carriesFiles } from "@/lib/uploads";
import { cn } from "@/lib/utils";

interface PromptFormProps {
  busy: boolean;
  models: Model[];
  settings: ResolvedSettings;
  // tokens of the last exchange, compared against the model's context length
  contextUsed?: number;
  onSettingsChange: (patch: Partial<Settings>) => void;
  // sends or queues the draft, undefined while the draft cannot be sent
  onSubmit?: (text: string, files: FileUIPart[]) => void;
  // messages of an MCP prompt that precede the user's own turn
  onInsertMessages: (messages: PromptMessages) => void;
  // summarizes the conversation, undefined if there is nothing to summarize
  onCompact?: () => void;
  onStop: () => void;
}

export function PromptForm({
  busy,
  models,
  settings,
  contextUsed,
  onSettingsChange,
  onSubmit,
  onInsertMessages,
  onCompact,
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
  const { contextLength } = settings;
  const summarizeLabel = t(($) => $.composer.summarize);
  const servers = enabledServers(settings);
  const hasServers = servers.length > 0;
  const skills = useSkills(settings);
  // the skills are listed with the prompts, both of which a slash opens
  const hasPrompts = hasServers || skills.length > 0;
  const promptsLabel = t(($) =>
    skills.length === 0 ? $.mcp.prompts : hasServers ? $.skills.withPrompts : $.skills.title,
  );
  const [picker, setPicker] = useState<"resources" | "prompts">();
  const showMode = hasServers && !lockedSettings.has("mode");
  const showReasoning = !lockedSettings.has("reasoning") && settings.reasoningLevels.length > 1;
  const dictating = dictation.status !== "idle";
  const dictationLabel = t(($) => $.composer[dictating ? "stopDictation" : "dictate"]);
  const context =
    contextLength !== undefined && contextUsed !== undefined
      ? `${compactNumber.format(contextUsed)} / ${compactNumber.format(contextLength)}`
      : undefined;

  // The prompt's last user message becomes the draft, so it can be edited before sending.
  const insertPrompt = (messages: PromptMessages) => {
    const draft = messages.at(-1)?.role === "user" ? messages.at(-1) : undefined;
    const earlier = draft ? messages.slice(0, -1) : messages;

    if (earlier.length > 0) {
      onInsertMessages(earlier);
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

  // Files dropped anywhere in the window are attached, instead of the browser leaving the app to open them.
  const drop = useEffectEvent((event: DragEvent) => {
    event.preventDefault();
    void addFiles(event.dataTransfer?.files ?? null);
  });

  useEffect(() => {
    const allow = (event: DragEvent) => {
      if (event.dataTransfer && carriesFiles(event.dataTransfer)) {
        event.preventDefault();
        preloadConverter();
      }
    };
    const handle = (event: DragEvent) => drop(event);
    window.addEventListener("dragover", allow);
    window.addEventListener("drop", handle);
    return () => {
      window.removeEventListener("dragover", allow);
      window.removeEventListener("drop", handle);
    };
  }, []);

  const submit = (event: FormEvent) => {
    event.preventDefault();

    // while busy, the message is queued until the reply ends
    if (!hasDraft || onSubmit === undefined) {
      return;
    }

    onSubmit(text, files);
    setText("");
    setFiles([]);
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
              {dictation.supported && (
                <DropdownMenuItem onClick={() => void dictation.toggle()}>
                  <MicIcon />
                  {dictationLabel}
                </DropdownMenuItem>
              )}
              {onCompact && (
                <DropdownMenuItem disabled={busy} onClick={onCompact}>
                  <FoldVerticalIcon />
                  {summarizeLabel}
                </DropdownMenuItem>
              )}
              {(showReasoning || showMode) && <DropdownMenuSeparator />}
              {showReasoning && (
                <OptionSubmenu
                  option={reasoningOption(settings.reasoningLevels)}
                  value={settings.reasoning}
                  onChange={(reasoning) => onSettingsChange({ reasoning })}
                />
              )}
              {showMode && (
                <OptionSubmenu
                  option={modeOption}
                  value={settings.mode}
                  onChange={(mode) => onSettingsChange({ mode })}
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
          <Hint label={t(($) => $.common.attachFiles)}>
            <InputGroupButton
              size="icon-xs"
              className="max-sm:hidden"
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
          {dictation.supported && (
            <Hint label={dictationLabel}>
              <InputGroupButton
                size="icon-xs"
                variant={dictating ? "secondary" : "ghost"}
                // on phones only while dictating, so it can be stopped
                className={cn(!dictating && "max-sm:hidden")}
                aria-pressed={dictating}
                onClick={() => void dictation.toggle()}
              >
                {dictation.status === "preparing" ? (
                  <Spinner aria-label={t(($) => $.common.loading)} />
                ) : (
                  <MicIcon />
                )}
              </InputGroupButton>
            </Hint>
          )}
          {showMode && (
            <OptionPicker
              option={modeOption}
              className="max-sm:hidden"
              value={settings.mode}
              onChange={(mode) => onSettingsChange({ mode })}
            />
          )}
          {showReasoning && (
            <OptionPicker
              option={reasoningOption(settings.reasoningLevels)}
              className="max-sm:hidden"
              value={settings.reasoning}
              onChange={(reasoning) => onSettingsChange({ reasoning })}
            />
          )}
          {!lockedSettings.has("model") && (
            <ModelPicker
              value={settings.model}
              models={models}
              onChange={(model) => onSettingsChange({ model })}
            />
          )}
          <span className="ml-auto" />
          {onCompact && (
            <Hint label={summarizeLabel}>
              <InputGroupButton
                size="icon-xs"
                className="max-sm:hidden"
                disabled={busy}
                onClick={onCompact}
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
          {/* while busy, a draft is queued with the button left of the stop button */}
          {(!busy || hasDraft) && (
            <InputGroupButton
              size="icon-sm"
              variant="default"
              className="shrink-0"
              aria-label={t(($) => $.common.send)}
              type="submit"
              disabled={onSubmit === undefined}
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
