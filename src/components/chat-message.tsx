import { type FileUIPart, isFileUIPart } from "ai";
import {
  CheckIcon,
  CircleAlertIcon,
  CopyIcon,
  FastForwardIcon,
  FileTextIcon,
  FoldVerticalIcon,
  GitForkIcon,
  PencilIcon,
  RefreshCwIcon,
  Trash2Icon,
  Volume2Icon,
  XIcon,
} from "lucide-react";
import { type ComponentProps, type FormEvent, memo, type ReactNode, useState } from "react";

import { Hint } from "@/components/hint";
import { Markdown } from "@/components/markdown";
import {
  Attachment,
  AttachmentAction,
  AttachmentActions,
  AttachmentContent,
  AttachmentGroup,
  AttachmentMedia,
  AttachmentTitle,
} from "@/components/ui/attachment";
import { Button } from "@/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@/components/ui/input-group";
import { Message, MessageContent, MessageFooter } from "@/components/ui/message";
import { TraceIcon, TraceLine, TraceTitle } from "@/components/ui/trace";
import { compactNumber, decimalNumber, secondsDuration, t } from "@/i18n";
import { maxSteps } from "@/lib/chat";
import {
  type ChatMessage,
  isCheckpoint,
  isReadable,
  messageText,
  stopReason,
} from "@/lib/messages";
import { toggleReadAloud } from "@/lib/speech";
import { cn, secondsBetween } from "@/lib/utils";
import { BlobImage, MessageParts, type Responses, TraceSection } from "@/components/message-parts";

// The actions take the message's id, so that all messages share them.
interface ChatMessageViewProps {
  message: ChatMessage;
  streaming: boolean;
  busy: boolean;
  last: boolean;
  // the tokens at which the conversation is summarized, which tells why a reply stopped
  contextLength?: number;
  onRetry: (messageId: string) => void;
  onContinue: () => void;
  onEdit: (messageId: string, text: string, files: FileUIPart[]) => void;
  onFork: (messageId: string) => void;
  onDelete: (messageId: string) => void;
  responses: Responses;
}

// Memoized, so that only the streaming message re-renders while a reply streams.
export const ChatMessageView = memo(function ChatMessageView({
  message,
  streaming,
  busy,
  last,
  contextLength,
  onRetry,
  onContinue,
  onEdit,
  onFork,
  onDelete,
  responses,
}: ChatMessageViewProps) {
  const [editing, setEditing] = useState(false);
  const isUser = message.role === "user";
  const files = message.parts.filter(isFileUIPart);
  const text = messageText(message);
  const stopped = isUser || streaming ? undefined : stopReason(message, contextLength);

  if (isCheckpoint(message)) {
    return <Checkpoint summary={text} busy={busy} onDelete={() => onDelete(message.id)} />;
  }

  const deleteAction = (
    <Action label={t(($) => $.common.delete)} disabled={busy} onClick={() => onDelete(message.id)}>
      <Trash2Icon />
    </Action>
  );

  if (!isReadable(message)) {
    return (
      <div className="flex items-center gap-1">
        <ErrorLine>{t(($) => $.message.unreadable)}</ErrorLine>
        {deleteAction}
      </div>
    );
  }

  if (editing) {
    return (
      <EditForm
        text={text}
        files={files}
        onCancel={() => setEditing(false)}
        onSave={(nextText, nextFiles) => {
          setEditing(false);
          onEdit(message.id, nextText, nextFiles);
        }}
      />
    );
  }

  return (
    <Message align={isUser ? "end" : "start"}>
      <MessageContent>
        {files.length > 0 && <Attachments files={files} />}
        <MessageParts
          message={message}
          streaming={streaming}
          responses={last ? responses : undefined}
        />
        {stopped && (
          <ErrorLine>{t(($) => $.message.stopped[stopped], { steps: maxSteps })}</ErrorLine>
        )}
        {/* hidden instead of removed while streaming, so the reply does not jump once it ends */}
        <MessageFooter
          inert={streaming}
          className={cn(
            "flex-wrap gap-1",
            // revealed on hover with a mouse, always shown on touch screens
            "pointer-fine:opacity-0 pointer-fine:transition-opacity pointer-fine:group-hover/message:opacity-100 pointer-fine:focus-within:opacity-100",
            !isUser && "px-0",
            streaming && "invisible",
          )}
        >
          <CopyButton text={text} />
          <Action label={t(($) => $.message.readAloud)} onClick={() => void toggleReadAloud(text)}>
            <Volume2Icon />
          </Action>
          {isUser ? (
            <Action
              label={t(($) => $.common.edit)}
              disabled={busy}
              onClick={() => setEditing(true)}
            >
              <PencilIcon />
            </Action>
          ) : (
            <>
              <Action
                label={t(($) => $.common.retry)}
                disabled={busy}
                onClick={() => onRetry(message.id)}
              >
                <RefreshCwIcon />
              </Action>
              {last && (
                <Action label={t(($) => $.message.continue)} disabled={busy} onClick={onContinue}>
                  <FastForwardIcon />
                </Action>
              )}
            </>
          )}
          <Action
            label={t(($) => $.message.fork)}
            disabled={busy}
            onClick={() => onFork(message.id)}
          >
            <GitForkIcon />
          </Action>
          {deleteAction}
          {message.metadata?.model && <MessageDetails message={message} />}
        </MessageFooter>
      </MessageContent>
    </Message>
  );
});

function ErrorLine({ children }: { children: ReactNode }) {
  return (
    <TraceLine status="error">
      <TraceIcon>
        <CircleAlertIcon />
      </TraceIcon>
      <TraceTitle className="whitespace-normal">{children}</TraceTitle>
    </TraceLine>
  );
}

export function Action({ label, ...props }: ComponentProps<typeof Button> & { label: string }) {
  return (
    <Hint label={label}>
      <Button variant="ghost" size="icon-xs" {...props} />
    </Hint>
  );
}

function MessageDetails({ message }: { message: ChatMessage }) {
  const { model, createdAt, firstTokenAt, finishedAt, inputTokens, outputTokens } =
    message.metadata ?? {};
  const details = [model];

  if (inputTokens !== undefined && outputTokens !== undefined) {
    details.push(
      t(($) => $.message.inputTokens, { tokens: compactNumber.format(inputTokens) }),
      t(($) => $.message.outputTokens, { tokens: compactNumber.format(outputTokens) }),
    );
  }

  if (firstTokenAt !== undefined && finishedAt !== undefined && outputTokens !== undefined) {
    const rate = outputTokens / secondsBetween(firstTokenAt, finishedAt);
    details.push(t(($) => $.message.tokenRate, { rate: decimalNumber.format(rate) }));
  }

  if (createdAt !== undefined && firstTokenAt !== undefined) {
    const duration = secondsDuration.format(secondsBetween(createdAt, firstTokenAt));
    details.push(t(($) => $.message.firstToken, { duration }));
  }

  // on its own line on phones, where the actions take the full width
  return <span className="ml-1 truncate max-sm:ml-0 max-sm:basis-full">{details.join(" · ")}</span>;
}

interface AttachmentsProps {
  files: FileUIPart[];
  onRemove?: (index: number) => void;
}

export function Attachments({ files, onRemove }: AttachmentsProps) {
  return (
    <AttachmentGroup>
      {files.map((file, index) => (
        <Attachment key={index} orientation="vertical" size="sm">
          {file.mediaType.startsWith("image/") ? (
            <AttachmentMedia variant="image">
              <BlobImage url={file.url} alt={file.filename ?? t(($) => $.message.attachment)} />
            </AttachmentMedia>
          ) : (
            <>
              <AttachmentMedia>
                <FileTextIcon />
              </AttachmentMedia>
              <AttachmentContent>
                <AttachmentTitle>{file.filename}</AttachmentTitle>
              </AttachmentContent>
            </>
          )}
          {onRemove && (
            <AttachmentActions>
              <AttachmentAction
                aria-label={t(($) => $.message.removeAttachment)}
                onClick={() => onRemove(index)}
              >
                <XIcon />
              </AttachmentAction>
            </AttachmentActions>
          )}
        </Attachment>
      ))}
    </AttachmentGroup>
  );
}

interface CheckpointProps {
  summary: string;
  busy: boolean;
  onDelete: () => void;
}

/** The summary that replaces the messages before it in requests, which deleting it sends again. */
function Checkpoint({ summary, busy, onDelete }: CheckpointProps) {
  return (
    <TraceSection
      icon={<FoldVerticalIcon />}
      title={t(($) => $.message.checkpoint)}
      contentClassName="flex flex-col gap-2"
    >
      <Markdown streaming={false}>{summary}</Markdown>
      <div className="flex gap-1">
        <CopyButton text={summary} />
        <Action label={t(($) => $.message.deleteCheckpoint)} disabled={busy} onClick={onDelete}>
          <Trash2Icon />
        </Action>
      </div>
    </TraceSection>
  );
}

export function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <Action label={t(($) => $.common.copy)} onClick={() => void copy()}>
      {copied ? <CheckIcon /> : <CopyIcon />}
    </Action>
  );
}

interface EditFormProps {
  text: string;
  files: FileUIPart[];
  onCancel: () => void;
  onSave: (text: string, files: FileUIPart[]) => void;
}

function EditForm({ text, files: initialFiles, onCancel, onSave }: EditFormProps) {
  const [value, setValue] = useState(text);
  const [files, setFiles] = useState(initialFiles);

  const submit = (event: FormEvent) => {
    event.preventDefault();

    if (value.trim() || files.length > 0) {
      onSave(value, files);
    }
  };

  return (
    <form onSubmit={submit}>
      <InputGroup>
        {files.length > 0 && (
          <InputGroupAddon align="block-start">
            <Attachments
              files={files}
              onRemove={(index) => setFiles((current) => current.filter((_, i) => i !== index))}
            />
          </InputGroupAddon>
        )}
        <InputGroupTextarea
          autoFocus
          aria-label={t(($) => $.common.message)}
          // leaves room for the buttons while the on-screen keyboard is open
          className="max-h-[calc(var(--viewport-height)*0.4)]"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => event.key === "Escape" && onCancel()}
        />
        <InputGroupAddon align="block-end" className="justify-end">
          <InputGroupButton onClick={onCancel}>{t(($) => $.common.cancel)}</InputGroupButton>
          <InputGroupButton type="submit" variant="default">
            {t(($) => $.common.send)}
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    </form>
  );
}
