import { useChat } from "@ai-sdk/react";
import { ArrowDownToLineIcon, BotIcon, SquareIcon, XIcon } from "lucide-react";
import { useEffect } from "react";

import {
  agentCalls,
  shownAgent,
  stopAgent,
  useAgentChat,
  useAgentState,
} from "@/components/agents";
import { Action } from "@/components/chat-message";
import { ChatView } from "@/components/chat-view";
import { type OpenChat, renderInterval, showChat } from "@/components/open-chats";
import { moveToBackground, useTasks } from "@/components/tasks";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia } from "@/components/ui/empty";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { useIsMobile } from "@/hooks/use-mobile";
import { t } from "@/i18n";

/** The subagent shown next to the chat, or in a sheet on small screens. */
export function AgentsPanel({ parent }: { parent: OpenChat }) {
  const shown = shownAgent.useValue();
  const isMobile = useIsMobile();
  // the panel belongs to the shown chat
  useEffect(() => () => shownAgent.set(undefined), []);
  const content = shown !== undefined && <AgentView key={shown} id={shown} parent={parent} />;

  if (isMobile) {
    return (
      <Sheet open={shown !== undefined} onOpenChange={(open) => !open && shownAgent.set(undefined)}>
        <SheetContent
          side="right"
          showCloseButton={false}
          className="gap-0 pt-safe-0 pb-safe-0 data-[side=right]:w-full data-[side=right]:sm:max-w-md"
        >
          <SheetTitle className="sr-only">{t(($) => $.agents.title)}</SheetTitle>
          {content}
        </SheetContent>
      </Sheet>
    );
  }

  return (
    content && (
      <aside aria-label={t(($) => $.agents.title)} className="flex w-md shrink-0 flex-col border-l">
        {content}
      </aside>
    )
  );
}

/** A subagent of the chat with a switcher between them, its messages and the form to message it. */
function AgentView({ id, parent }: { id: string; parent: OpenChat }) {
  const open = useAgentChat(id, parent);

  useEffect(() => (open === undefined ? undefined : showChat(open)), [open]);

  return (
    <>
      <header className="flex h-12 shrink-0 items-center gap-1 px-2">
        <AgentSwitcher id={id} parent={parent} />
        {open && <AgentActions open={open} />}
        <Action label={t(($) => $.common.close)} onClick={() => shownAgent.set(undefined)}>
          <XIcon />
        </Action>
      </header>
      {open === undefined ? (
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <BotIcon />
            </EmptyMedia>
            <EmptyDescription>{t(($) => $.agents.unavailable)}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ChatView
          open={open}
          temporary={open.save === undefined}
          minimal
          onStop={() => stopAgent(open)}
        />
      )}
    </>
  );
}

/** Switches between the subagents of the chat, which re-renders with its messages instead of the shown subagent. */
function AgentSwitcher({ id, parent }: { id: string; parent: OpenChat }) {
  const { messages } = useChat({ chat: parent.chat, throttle: renderInterval });

  return (
    <NativeSelect
      size="sm"
      className="min-w-0 flex-1"
      aria-label={t(($) => $.agents.select)}
      value={id}
      onChange={(event) => shownAgent.set(event.target.value)}
    >
      {Array.from(agentCalls(messages), ([agentId, description]) => (
        <NativeSelectOption key={agentId} value={agentId}>
          {description}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
}

function AgentActions({ open }: { open: OpenChat }) {
  const { status } = useAgentState(open);
  const task = useTasks().find((task) => task.id === open.chat.id);

  return (
    <>
      {task?.background === false && (
        <Action label={t(($) => $.agents.background)} onClick={() => moveToBackground(task.id)}>
          <ArrowDownToLineIcon />
        </Action>
      )}
      {(status === "running" || status === "approval" || status === "input") && (
        <Action label={t(($) => $.agents.stop)} onClick={() => stopAgent(open)}>
          <SquareIcon />
        </Action>
      )}
    </>
  );
}

/** How many subagents of the chat run, which opens the first of them. */
export function RunningAgents({ parentId }: { parentId: string }) {
  const running = useTasks().filter((task) => task.parent.chat.id === parentId);

  if (running.length === 0) {
    return null;
  }

  return (
    <div className="mx-auto w-full max-w-3xl px-4 pb-2">
      <Button variant="ghost" size="xs" onClick={() => shownAgent.set(running[0].id)}>
        <Spinner data-icon="inline-start" aria-label={t(($) => $.agents.status.running)} />
        {t(($) => $.agents.running, { count: running.length })}
      </Button>
    </div>
  );
}
