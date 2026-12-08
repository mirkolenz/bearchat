import { useEffect, useState } from "react";

import { AgentsPanel, RunningAgents } from "@/components/agents-panel";
import { agentTools } from "@/components/agents";
import { ChatView } from "@/components/chat-view";
import { openChat, showChat, stopChat } from "@/components/open-chats";
import { toast } from "@/components/ui/toast";
import { t } from "@/i18n";
import type { Session } from "@/lib/connection";
import type { Route } from "@/lib/route";
import type { LoadedThread } from "@/lib/threads";

interface ThreadProps {
  route: Route;
  thread: LoadedThread;
  session: Session;
}

export function Thread({ route: { id, temporary }, thread: initial, session }: ThreadProps) {
  useEffect(() => {
    if (initial.skipped > 0) {
      toast.add({
        type: "error",
        title: t(($) => $.chat.skipped, { count: initial.skipped }),
      });
    }
  }, [initial.skipped]);
  // a chat whose reply still runs is shown as it is, instead of as it was loaded
  const [open] = useState(() => openChat(id, temporary, initial, session, agentTools));
  useEffect(() => showChat(open), [open]);

  return (
    <div className="flex min-h-0 flex-1">
      <ChatView
        open={open}
        temporary={temporary}
        status={<RunningAgents parentId={id} />}
        onStop={() => void stopChat(open)}
      />
      <AgentsPanel parent={open} />
    </div>
  );
}
