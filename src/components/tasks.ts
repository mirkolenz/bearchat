import { deliverMessage, holdChat, type OpenChat } from "@/components/open-chats";
import { type ChatMessage, userMessage } from "@/lib/chat";
import { createStore } from "@/lib/store";
import { frameResult, type TaskOutput, type TaskResult } from "@/lib/tasks";
import { watchDeletedThreads } from "@/lib/threads";
import { agentToolName } from "@/lib/tools/agents";
import { errorMessage } from "@/lib/utils";

/**
 * A subagent that runs beside the replies of its chat.
 * A tool call waits for it in the foreground, and in the background, a message reports its end to the chat.
 */
interface Task {
  // the id of the subagent's chat, which every run of the subagent shares
  readonly id: string;
  // the id of this run, since a stopped run may still end while the next run of the subagent is listed
  readonly runId: string;
  // a short label that the interface shows
  readonly description: string;
  readonly background: boolean;
  readonly parent: OpenChat;
  readonly result: Promise<TaskResult>;
  readonly stop: () => void;
}

interface TaskSpec extends Pick<Task, "id" | "description" | "background"> {
  // resolves the result once the task ends, which the signal asks for early
  run: (signal: AbortSignal) => Promise<TaskResult>;
}

// the running tasks of all chats, replaced on every change
const tasks = createStore<readonly Task[]>([]);

export function useTasks(): readonly Task[] {
  return tasks.useValue();
}

export function findTask(id: string): Task | undefined {
  return tasks.get().find((task) => task.id === id);
}

/** The listed state of a run, which moving it to the background replaces. */
function findRun({ runId }: Task): Task | undefined {
  return tasks.get().find((task) => task.runId === runId);
}

export function countTasks(): number {
  return tasks.get().length;
}

/** The message that reports the end of a task in the background, which the model reads framed like a tool result. */
function noticeMessage({ id, description }: Task, { status, output }: TaskResult): ChatMessage {
  return userMessage(frameResult(agentToolName, { id, status, output }), [], {
    notice: { id, description, status },
  });
}

/**
 * Waits for a task in the foreground, resolving its output once it ends or moves to the background.
 * The signal stops it while it is in the foreground.
 */
async function awaitForeground(task: Task, signal?: AbortSignal): Promise<TaskOutput> {
  // a reply that stopped before the task started stops it
  if (signal?.aborted === true) {
    task.stop();
  }

  signal?.addEventListener("abort", task.stop);
  const settled = new AbortController();

  try {
    return await Promise.race([
      task.result.then((ended): TaskOutput => ({ id: task.id, ...ended })),
      tasks
        .when(() => findRun(task)?.background === true, settled.signal)
        .then((): TaskOutput => ({ id: task.id, status: "background" })),
    ]);
  } finally {
    settled.abort();
    signal?.removeEventListener("abort", task.stop);
  }
}

/**
 * Starts a task of the chat, which keeps the chat open until the task ended and its end is reported,
 * and resolves its output once it ends or moves to the background, see awaitForeground.
 */
export function startTask(
  parent: OpenChat,
  { run, ...spec }: TaskSpec,
  signal?: AbortSignal,
): Promise<TaskOutput> {
  const release = holdChat(parent);
  const controller = new AbortController();
  const result = run(controller.signal).catch((error: unknown): TaskResult => ({
    status: controller.signal.aborted ? "stopped" : "failed",
    output: errorMessage(error),
  }));
  const task: Task = {
    ...spec,
    runId: crypto.randomUUID(),
    parent,
    result,
    stop: () => controller.abort(),
  };
  tasks.set([...tasks.get(), task]);

  void result.then(async (ended) => {
    // the task of a deleted chat is no longer listed, and reports to no one
    const current = findRun(task);
    tasks.set(tasks.get().filter((other) => other !== current));

    try {
      if (current?.background === true) {
        await deliverMessage(parent, noticeMessage(current, ended));
      }
    } finally {
      release();
    }
  });

  return awaitForeground(task, signal);
}

export function moveToBackground(id: string) {
  tasks.set(tasks.get().map((task) => (task.id === id ? { ...task, background: true } : task)));
}

/** Stops the tasks that match without reporting their end, such as one that a tool stops, whose result reports it. */
export function dropTasks(match: (task: Task) => boolean) {
  const dropped = tasks.get().filter(match);
  tasks.set(tasks.get().filter((task) => !dropped.includes(task)));

  for (const task of dropped) {
    task.stop();
  }
}

// deleting a chat stops its tasks, which then report to no one
watchDeletedThreads((ids) => {
  const deleted = new Set(ids);
  dropTasks((task) => deleted.has(task.parent.chat.id));
});
