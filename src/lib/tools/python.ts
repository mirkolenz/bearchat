import { tool, type ToolSet } from "ai";
import { z } from "zod";

import {
  createFolder,
  deleteEntry,
  entryKind,
  listPaths,
  pathNames,
  readBlob,
  readFile,
  renameFile,
  type WritePosition,
  writeFile,
} from "@/lib/files";
import { errorMessage, exclusive, lazy } from "@/lib/utils";

// Monty is loaded on first use, since its WebAssembly build is large.
const loadMonty = lazy(() => import("@pydantic/monty/wasm"));
// Runs of one chat take turns, so a few workers serve the rare parallel runs of different chats.
const montyPool = lazy(async () => (await loadMonty()).Monty.create({ maxProcesses: 2 }));

// The globals of each chat, dumped after every run, so that a chat holds a worker only while it runs.
const chatStates = new Map<string, Uint8Array>();
// the runs of a chat take turns, so that each one starts from the globals of the one before
const chatLock = (threadId: string) => `python:${threadId}`;

/** Discards the Python globals of a deleted chat, after a run that is still going stores them. */
export function forgetPythonState(threadId: string) {
  void exclusive(chatLock(threadId), async () => {
    chatStates.delete(threadId);
  });
}

type FileCall = (
  path: string,
  args: unknown[],
  kwargs: Record<string, unknown>,
) => Promise<unknown>;

/** Writes the text or bytes of Python at the position, returning the length that Python's write methods return. */
async function writeData(path: string, data: unknown, position: WritePosition): Promise<number> {
  if (data instanceof Uint8Array) {
    // copied into a buffer of its own, which the storage accepts unlike a shared one
    await writeFile(path, new Uint8Array(data), { position, parents: false });
    return data.length;
  }

  const text = String(data);
  await writeFile(path, text, { position, parents: false });
  // Python counts code points, while JavaScript counts UTF-16 units
  return Array.from(text).length;
}

// the effect of opening a file, by the first letter of its canonical mode, while reading only checks that it exists
const openPositions: Partial<Record<string, WritePosition>> = { w: "replace", a: "append" };

/** Opens a file for Python with the effect of its mode, then Monty reads and writes it with the calls below. */
async function openFile(path: string, mode: string, position = openPositions[mode[0]]) {
  if (position === undefined) {
    // raises FileNotFoundError or IsADirectoryError
    await readBlob(path);
  } else {
    await writeFile(path, "", { position, parents: false });
  }

  return new (await loadMonty()).MontyFileHandle(path, mode);
}

// Python reaches the browser files through open(), pathlib, os and imports, which Monty turns into these calls
// with absolute paths, where "/" is the root folder holding all files.
// Each call behaves like its counterpart in POSIX, except that there are no symbolic links,
// and os.stat() is missing, since Monty's JavaScript binding cannot return a stat_result.
// Calls with the same effect, such as write_text and write_bytes, share their handler.
const fileCallHandlers: [string | string[], FileCall][] = [
  ["open", (path, [, mode]) => openFile(path, String(mode))],
  ["Path.create_exclusive", (path, [, mode]) => openFile(path, String(mode), "exclusive")],
  ["Path.read_text", (path) => readFile(path)],
  ["Path.read_bytes", async (path) => (await readBlob(path)).bytes()],
  [["Path.write_text", "Path.write_bytes"], (path, [, data]) => writeData(path, data, "replace")],
  [["Path.append_text", "Path.append_bytes"], (path, [, data]) => writeData(path, data, "append")],
  ["Path.write_bytes_at", (path, [, offset, data]) => writeData(path, data, Number(offset))],
  ["Path.exists", async (path) => (await entryKind(path)) !== undefined],
  ["Path.is_file", async (path) => (await entryKind(path)) === "file"],
  ["Path.is_dir", async (path) => (await entryKind(path)) === "directory"],
  ["Path.is_symlink", async () => false],
  ["Path.iterdir", async (path) => (await listPaths(path, 1)).map((entry) => `/${entry.path}`)],
  // os.scandir, os.walk and Path.glob, answered with entries of (path, is_dir, is_file, is_symlink) relative to the path
  [
    "Path.scan",
    async (path, _, { max_depth: depth }) => {
      if ((await entryKind(path)) === "file") {
        return [["", false, true, false]];
      }

      const start = pathNames(path).length;
      const entries = await listPaths(path, typeof depth === "number" ? depth : Infinity);
      return [
        ["", true, false, false],
        ...entries.map(({ path: entry, kind }) => [
          pathNames(entry).slice(start).join("/"),
          kind === "directory",
          kind === "file",
          false,
        ]),
      ];
    },
  ],
  [
    "Path.mkdir",
    (path, _, { parents, exist_ok }) =>
      createFolder(path, { parents: parents === true, existOk: exist_ok === true }),
  ],
  ["Path.unlink", (path) => deleteEntry(path, "file")],
  ["Path.rmdir", (path) => deleteEntry(path, "directory")],
  // os.rename and os.replace alike, which replace an existing file as on POSIX
  [
    "Path.rename",
    (path, [, target]) => renameFile(path, String(target), { replace: true, parents: false }),
  ],
  [["Path.resolve", "Path.absolute"], async (path) => path],
];
const pythonFileCalls: ReadonlyMap<string, FileCall> = new Map(
  fileCallHandlers.flatMap(([names, call]) => [names].flat().map((name) => [name, call] as const)),
);

// Every file access suspends the sandbox for the host, which the duration limit does not count.
const limits = { maxMemory: 256_000_000, maxFeedDurationSecs: 30, maxSuspensions: 10_000 };
const maxOutputBytes = 100_000;

// Python dicts and sets arrive as maps and sets, and large ints as bigints, which JSON cannot represent.
const pythonValue = (_key: string, value: unknown): unknown => {
  if (value instanceof Map) {
    return Object.fromEntries(value);
  }

  if (value instanceof Set) {
    return [...value];
  }

  return typeof value === "bigint" ? value.toString() : value;
};

/**
 * Runs code with the chat's globals, taking turns with the other runs of the chat so that none misses theirs.
 * Returns the printed output, followed by the value of the last expression as JSON or the traceback.
 */
function runPython(
  threadId: string,
  fileCalls: ReadonlyMap<string, FileCall>,
  source: () => string | Promise<string>,
): Promise<string> {
  return exclusive(chatLock(threadId), async () => {
    const { CollectString, MontyError, NOT_HANDLED } = await loadMonty();
    // Type checking is left off, since it cannot resolve the imports of the browser's Python files.
    const session = await (
      await montyPool()
    ).checkout({
      limits,
      // sleeping would only spend the time limit
      osPolicy: { timezone: Temporal.Now.timeZoneId(), sleep: "zero" },
    });
    const output = new CollectString(maxOutputBytes);
    let ending: string;

    try {
      const state = chatStates.get(threadId);

      if (state !== undefined) {
        await session.loadSession(state);
      }

      const result = await session.feedRun(await source(), {
        printCallback: output,
        os: (call, args, kwargs) => {
          const handler = fileCalls.get(call);
          return handler === undefined ? NOT_HANDLED : handler(String(args[0]), args, kwargs);
        },
      });
      // as JSON, so that strings show their quotes
      ending = result === null || result === undefined ? "" : JSON.stringify(result, pythonValue);
    } catch (error) {
      // Python errors show their traceback, while a crashed worker loses the globals of this run
      ending = error instanceof MontyError ? error.display() : errorMessage(error);
    } finally {
      // keeps the globals assigned before an exception, while a crashed worker keeps those of the last run
      await session.dump().then(
        (state) => chatStates.set(threadId, state),
        () => undefined,
      );
      await session.close();
    }

    return [output.output.trimEnd(), ending].filter(Boolean).join("\n");
  });
}

/** Starts loading Monty before the first run needs it, a failure is reported by that run. */
export const preloadPython = () => void montyPool().catch(() => undefined);

export function createPythonTools(files: boolean, threadId: string): ToolSet {
  // retries a failed preload of Monty before the model writes code
  preloadPython();
  const fileCalls = files ? pythonFileCalls : new Map<string, FileCall>();

  const run_python = tool({
    description:
      "Run Python code in an isolated sandbox and return the printed output and the value of the last expression. " +
      "Variables, functions and imported modules persist across the runs of this chat. " +
      "It supports a subset of Python 3.14 with modules such as json, math, statistics, re, datetime, decimal, csv " +
      "and base64, but no third-party packages or network access, " +
      `and each run is limited to ${limits.maxFeedDurationSecs} seconds, ${limits.maxMemory / 1_000_000} MB of memory ` +
      `and ${maxOutputBytes / 1_000} kB of printed output. ` +
      (files
        ? "The browser's files and folders are the working directory, available through open(), pathlib and os, " +
          "e.g. Path('docs/notes.txt').read_text(), Path('.').rglob('*.md') or os.walk('.'), " +
          "but not os.stat() or os.path.getsize(), and open() supports no '+' and 'x' modes. " +
          "Python files there can be imported as modules, packages need an __init__.py, " +
          "and modules run once per chat and are not reloaded after changes."
        : "It has no files."),
    inputSchema: z.object({ code: z.string().describe("Python source code to run") }),
    execute: ({ code }) => runPython(threadId, fileCalls, () => code),
  });

  if (!files) {
    return { run_python };
  }

  return {
    run_python,
    run_python_file: tool({
      description:
        "Run a Python file from the browser's private file storage as the main script, " +
        "like run_python with the file's current content, so it shares this chat's variables. " +
        "Unlike an import, it runs the file again on every call.",
      inputSchema: z.object({
        path: z.string().describe("Path of the Python file, such as script.py or tools/script.py"),
      }),
      execute: ({ path }) => runPython(threadId, fileCalls, () => readFile(path)),
    }),
  };
}
