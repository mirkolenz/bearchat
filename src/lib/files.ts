// The browser's origin private file system, shared by all chats, where paths such as docs/notes.md name files in folders.
// It holds text and the images of uploads, which pass the same conversion as attachments.
// Names carry the type, since the storage has none, so writes keep the image extension for images.
// Failures are the exceptions of Python's file functions, such as FileNotFoundError, which Python receives as they are.
import { useEffect } from "react";

import { imageFormat, isImageName, splitExtension } from "@/lib/convert";
import { createStore } from "@/lib/store";
import {
  decodeText,
  exclusive,
  memoize,
  namedError,
  settleConcurrently,
  throwRejected,
} from "@/lib/utils";

declare global {
  // part of the File System standard and shipped by all major browsers, but not yet in TypeScript's DOM types
  interface FileSystemFileHandle {
    move(destination: FileSystemDirectoryHandle, name: string): Promise<void>;
  }
}

/** A stored file with its path, or a folder, which has no file. */
export interface StoredEntry {
  path: string;
  file?: File;
}

export type StoredFile = Required<StoredEntry>;

export const isStoredFile = (entry: StoredEntry): entry is StoredFile => entry.file !== undefined;

/** The path and kind of a file or folder, which lists without opening the files. */
export interface StoredPath {
  path: string;
  kind: FileSystemHandleKind;
}

const root = () => navigator.storage.getDirectory();

// the errors of POSIX that the storage can cause, with their exception in Python, number and message
const osErrors = {
  notFound: ["FileNotFoundError", 2, "No such file or directory"],
  exists: ["FileExistsError", 17, "File exists"],
  notADirectory: ["NotADirectoryError", 20, "Not a directory"],
  isADirectory: ["IsADirectoryError", 21, "Is a directory"],
  invalid: ["OSError", 22, "Invalid argument"],
  notEmpty: ["OSError", 39, "Directory not empty"],
} as const;

type OSErrorKind = keyof typeof osErrors;

/** An error of a file operation, which Python shows like its own, such as [Errno 2] No such file or directory: 'notes.md'. */
class FileError extends Error {
  readonly kind: OSErrorKind;

  constructor(kind: OSErrorKind, path: string) {
    const [name, errno, message] = osErrors[kind];
    super(`[Errno ${errno}] ${message}: '${path}'`);
    this.name = name;
    this.kind = kind;
  }
}

/** The error for an entry of the other kind than expected. */
const mismatchError = (expected: FileSystemHandleKind): OSErrorKind =>
  expected === "file" ? "isADirectory" : "notADirectory";

/** Awaits a step of the storage, raising the error of POSIX for its failure, where a mismatch is an entry of the other kind. */
async function step<T>(path: string, task: Promise<T>, mismatch: OSErrorKind): Promise<T> {
  try {
    return await task;
  } catch (error) {
    if (error instanceof DOMException) {
      switch (error.name) {
        case "NotFoundError":
          throw new FileError("notFound", path);
        case "TypeMismatchError":
          throw new FileError(mismatch, path);
        case "InvalidModificationError":
          throw new FileError("notEmpty", path);
      }
    }

    throw error;
  }
}

/**
 * Splits a relative path into its names, where an empty path is the root.
 * A leading slash is accepted, since Python passes absolute paths, while names that could escape are rejected.
 */
export function pathNames(path: string): string[] {
  const names = path.startsWith("/") ? path.slice(1).split("/") : path.split("/");

  if (names.length === 1 && names[0] === "") {
    return [];
  }

  if (names.some((name) => name === "" || name === "." || name === "..")) {
    throw namedError("ValueError", `Invalid path: ${path}`);
  }

  return names;
}

/** The names of the path of a file or folder, which the root is not. */
function entryNames(path: string): string[] {
  const names = pathNames(path);

  if (names.length === 0) {
    throw namedError("ValueError", `Invalid path: ${path}`);
  }

  return names;
}

/** Normalizes the path of a file or folder, such as /docs/notes.md to docs/notes.md. */
export const normalizePath = (path: string): string => entryNames(path).join("/");

/** Joins paths, where the empty path of the root adds nothing. */
export const joinPath = (...paths: string[]): string =>
  paths.filter((path) => path !== "").join("/");

/** The path of the folder holding an entry, the empty path for the root. */
export const parentPath = (path: string): string => pathNames(path).slice(0, -1).join("/");

export const baseName = (path: string): string => pathNames(path).at(-1) ?? "";

/** Whether a path is inside a folder, comparing whole names. */
export function isInside(path: string, folder: string): boolean {
  const names = pathNames(path);
  const folderNames = pathNames(folder);
  return (
    names.length > folderNames.length && folderNames.every((name, index) => names[index] === name)
  );
}

/** The paths that are not inside another of them, since a folder takes its content along. */
export function outermostPaths(paths: readonly string[]): string[] {
  const parsed = paths.map((path) => ({ path, names: pathNames(path) }));
  const all = new Set(parsed.map(({ names }) => names.join("/")));
  return parsed
    .filter(({ names }) => !names.some((_, depth) => all.has(names.slice(0, depth).join("/"))))
    .map(({ path }) => path);
}

/** Opens the folder of the names, creating missing ones if asked to, where path names the entry for errors. */
async function openFolder(names: readonly string[], path: string, create = false) {
  let folder = await root();

  for (const name of names) {
    folder = await step(path, folder.getDirectoryHandle(name, { create }), "notADirectory");
  }

  return folder;
}

/** Opens the folder holding the entry at the path, together with the entry's name. */
async function openParent(path: string, create = false) {
  const names = entryNames(path);
  const name = names.pop() ?? "";
  return { parent: await openFolder(names, path, create), name };
}

/** Opens a file, raising IsADirectoryError for a folder, and with parents creating its folders. */
async function openFile(
  path: string,
  { create = false, parents = false }: { create?: boolean; parents?: boolean } = {},
): Promise<FileSystemFileHandle> {
  const { parent, name } = await openParent(path, parents);
  return step(path, parent.getFileHandle(name, { create }), "isADirectory");
}

type Handle = FileSystemFileHandle | FileSystemDirectoryHandle;

/** The result of a step, or undefined if the entry is missing or of the other kind. */
async function probe<T>(task: Promise<T>): Promise<T | undefined> {
  try {
    return await task;
  } catch (error) {
    if (
      error instanceof DOMException &&
      (error.name === "NotFoundError" || error.name === "TypeMismatchError")
    ) {
      return undefined;
    }

    throw error;
  }
}

/** The file or folder with the name in the folder, or undefined if there is none. */
async function child(folder: FileSystemDirectoryHandle, name: string): Promise<Handle | undefined> {
  return (await probe(folder.getFileHandle(name))) ?? probe(folder.getDirectoryHandle(name));
}

/** The file or folder at the path, the root for an empty path, or undefined if its folder holds neither. */
async function lookup(path: string): Promise<Handle | undefined> {
  const names = pathNames(path);
  const name = names.pop();
  return name === undefined ? root() : child(await openFolder(names, path), name);
}

/** Opens a file or folder, the root for an empty path. */
async function openEntry(path: string): Promise<Handle> {
  const handle = await lookup(path);

  if (handle === undefined) {
    throw new FileError("notFound", path);
  }

  return handle;
}

/** Whether a file or a folder is at the path, or undefined if neither is. */
export async function entryKind(path: string): Promise<FileSystemHandleKind | undefined> {
  try {
    return (await lookup(path))?.kind;
  } catch (error) {
    // a missing folder of the path, or a file in its place
    if (
      error instanceof FileError &&
      (error.kind === "notFound" || error.kind === "notADirectory")
    ) {
      return undefined;
    }

    throw error;
  }
}

/** Removes a file or an empty folder, with recursive also a folder with its content. */
async function remove(path: string, recursive = false): Promise<void> {
  const { parent, name } = await openParent(path);
  await step(path, parent.removeEntry(name, { recursive }), "notEmpty");
}

// Changes and listings hold one lock, also across tabs,
// so that an update cannot interleave with other changes, and a listing never sees half of a change.
const locked = <T>(task: () => Promise<T>) => exclusive("files", task);

async function* walk(
  folder: FileSystemDirectoryHandle,
  path: string,
  depth: number,
): AsyncGenerator<{ path: string; handle: Handle }> {
  if (depth <= 0) {
    return;
  }

  for await (const handle of folder.values()) {
    const entry = joinPath(path, handle.name);
    yield { path: entry, handle };

    if (handle.kind === "directory") {
      yield* walk(handle, entry, depth - 1);
    }
  }
}

// a shared collator, since localeCompare resolves the locale on every comparison
const byPath = new Intl.Collator().compare;

/** The handles of the files and folders in a folder down to the depth, with paths from the root, sorted by path. */
async function list(folder: string, depth: number) {
  const names = pathNames(folder);
  const entries = await Array.fromAsync(
    walk(await openFolder(names, folder), names.join("/"), depth),
  );
  return entries.toSorted((a, b) => byPath(a.path, b.path));
}

async function listKinds(folder: string, depth: number): Promise<StoredPath[]> {
  return (await list(folder, depth)).map(({ path, handle }) => ({ path, kind: handle.kind }));
}

async function listFiles(folder: string, depth: number): Promise<StoredEntry[]> {
  return Promise.all(
    (await list(folder, depth)).map(async ({ path, handle }) =>
      handle.kind === "file" ? { path, file: await handle.getFile() } : { path },
    ),
  );
}

/** The files and folders in a folder down to the depth, all by default, with paths from the root, sorted by path. */
export function listEntries(folder = "", depth = Infinity): Promise<StoredEntry[]> {
  return locked(() => listFiles(folder, depth));
}

/** The paths and kinds of the files and folders like listEntries, without opening the files. */
export function listPaths(folder = "", depth = Infinity): Promise<StoredPath[]> {
  return locked(() => listKinds(folder, depth));
}

// The paths of all files, listed on first use and again after the changes of this and other tabs.
const latestPaths = createStore<readonly StoredPath[] | undefined>(undefined);
// counts the changes of this and other tabs, so that what derives from the files knows when to load again
let revision = 0;
// The revision that the interface follows, which catches up at most once per interval,
// so that a burst of changes, such as a script writing many files, lists the files only once.
const shownRevision = createStore(0);
const updateInterval = 100;
let update: ReturnType<typeof setTimeout> | undefined;
// other tabs report their changes here, while a channel never receives its own messages
const channel = new BroadcastChannel("bearchat:files");
let listing: Promise<readonly StoredPath[]> | undefined;
// a listing that has not started yet already sees the changes before it starts
let queued = false;

/** Lists the paths again, unless a listing that has not started yet already does. */
function refresh(): Promise<readonly StoredPath[]> {
  if (queued && listing !== undefined) {
    return listing;
  }

  queued = true;
  const next = locked(() => {
    queued = false;
    return listKinds("", Infinity);
  }).catch(() => []);
  void next.then(latestPaths.set);
  listing = next;
  return next;
}

/** Counts a change of this or another tab, and soon after updates the interface and the listed paths. */
function changed() {
  revision++;
  update ??= setTimeout(() => {
    update = undefined;
    shownRevision.set(revision);

    if (listing !== undefined) {
      void refresh();
    }
  }, updateInterval);
}

channel.addEventListener("message", changed);

/** The number of changes of the files so far, which changes after every change of this and other tabs. */
export const fileRevision = (): number => revision;
/** The revision for the interface, see shownRevision. */
export const useFileRevision = shownRevision.useValue;

/** The paths of all files, undefined until they are listed, which starts on first use and follows every change. */
export function useFilePaths(): readonly StoredPath[] | undefined {
  useEffect(() => {
    if (listing === undefined) {
      void refresh();
    }
  }, []);

  return latestPaths.useValue();
}

/** Runs a change of the files under the lock, reporting it once, also if it failed part of the way. */
function change<T>(task: () => Promise<T>): Promise<T> {
  return locked(task).finally(() => {
    channel.postMessage(null);
    changed();
  });
}

export async function readBlob(path: string): Promise<File> {
  return (await openFile(path)).getFile();
}

export async function readFile(path: string): Promise<string> {
  const text = decodeText(await (await readBlob(path)).bytes());

  if (text === undefined) {
    throw namedError("UnicodeDecodeError", `Not a UTF-8 text file: '${path}'`);
  }

  return text;
}

function checkImageName(path: string, image: boolean) {
  if (isImageName(path) !== image) {
    throw namedError(
      "PermissionError",
      `Only images have the .${imageFormat.extension} extension: '${path}'`,
    );
  }
}

/** Whether a write replaces the content of a file or appends to it. */
export type WritePosition = "replace" | "append";

type FileData = string | Blob | BufferSource;

const isImage = (data: FileData) => data instanceof Blob && data.type === imageFormat.mediaType;

/** Writes to an opened file at the position. */
async function writeTo(
  handle: FileSystemFileHandle,
  data: FileData,
  position: WritePosition,
): Promise<void> {
  // where appends start
  const size = position === "append" ? (await handle.getFile()).size : 0;
  const writable = await handle.createWritable({ keepExistingData: size > 0 });
  await writable.write({ type: "write", position: size, data });
  await writable.close();
}

/** Writes to a file, creating it, and with parents also its folders. */
async function write(
  path: string,
  data: FileData,
  position: WritePosition,
  parents: boolean,
): Promise<void> {
  checkImageName(path, isImage(data));
  await writeTo(await openFile(path, { create: true, parents }), data, position);
}

/** Writes a file, creating its folders unless parents is false, as in Python. */
export function writeFile(
  path: string,
  data: FileData,
  { position = "replace", parents = true }: { position?: WritePosition; parents?: boolean } = {},
): Promise<void> {
  return change(() => write(path, data, position, parents));
}

/** Replaces the text of a file with the result of the update, without changes in between. */
export function updateFile(path: string, update: (text: string) => string): Promise<void> {
  return change(async () => write(path, update(await readFile(path)), "replace", false));
}

/** Creates a folder like Python's mkdir, with its parents if asked to, and keeping an existing one if exist_ok. */
export function createFolder(
  path: string,
  { parents = false, existOk = false }: { parents?: boolean; existOk?: boolean } = {},
): Promise<void> {
  return change(async () => {
    const kind = await entryKind(path);

    if (kind === "directory" && existOk) {
      return;
    }

    if (kind !== undefined) {
      throw new FileError("exists", path);
    }

    const { parent, name } = await openParent(path, parents);
    await parent.getDirectoryHandle(name, { create: true });
  });
}

/** A name in the folder that no entry has, with the path of the entry. */
async function freeName(parent: FileSystemDirectoryHandle, folder: string, wanted: string) {
  const [stem, extension] = splitExtension(wanted);
  let name = wanted;

  // numbering the stem if the name is taken, such as report-2.md
  for (let number = 2; (await child(parent, name)) !== undefined; number++) {
    name = `${stem}-${number}${extension}`;
  }

  return { name, path: joinPath(folder, name) };
}

/** Creates a new folder in a folder, numbering its name if it is taken, and returns its path. */
export function addFolder(folder: string, name: string): Promise<string> {
  return change(async () => {
    const parent = await openFolder(pathNames(folder), folder, true);
    const free = await freeName(parent, folder, name);
    await parent.getDirectoryHandle(free.name, { create: true });
    return free.path;
  });
}

/**
 * Writes files and folders with paths relative to a folder, merging folders into existing ones.
 * A file whose name is taken, also by an earlier file of the same call, is numbered, such as report-2.md.
 * An entry that fails, such as one inside a folder whose name a file takes, skips only itself and is reported at the end.
 */
export function addEntries(folder: string, entries: readonly StoredEntry[]): Promise<void> {
  return change(async () => {
    // each folder is opened once, since uploads hold many files in few folders
    const open = memoize((path: string) => openFolder(pathNames(path), path, true));
    // one at a time, so that numbering sees the earlier files
    const results = await settleConcurrently(entries, 1, async ({ path, file }) => {
      const target = joinPath(folder, path);

      if (file === undefined) {
        await open(target);
        return;
      }

      // the number keeps the extension
      checkImageName(target, isImage(file));
      const targetFolder = parentPath(target);
      const parent = await open(targetFolder);
      const free = await freeName(parent, targetFolder, baseName(target));
      await writeTo(await parent.getFileHandle(free.name, { create: true }), file, "replace");
    });
    throwRejected(results);
  });
}

/** Deletes a file or an empty folder, like Python's unlink and rmdir, raising the error for an entry of the other kind. */
export function deleteEntry(path: string, kind: FileSystemHandleKind): Promise<void> {
  return change(async () => {
    if ((await openEntry(path)).kind !== kind) {
      throw new FileError(mismatchError(kind), path);
    }

    await remove(path);
  });
}

/** Deletes files and folders with their content, none of them if one is missing. */
export function deleteFiles(paths: readonly string[]): Promise<void> {
  return change(async () => {
    const outermost = outermostPaths(paths);
    await Promise.all(outermost.map((path) => openEntry(path)));
    await Promise.all(outermost.map((path) => remove(path, true)));
  });
}

/** Moves a file, or the content of a folder into a new folder with the name, which leaves the folders empty. */
async function move(
  handle: Handle,
  parent: FileSystemDirectoryHandle,
  name: string,
): Promise<void> {
  if (handle.kind === "file") {
    await handle.move(parent, name);
    return;
  }

  const folder = await parent.getDirectoryHandle(name, { create: true });

  // the children are listed first, since moving them changes the folder
  for (const [childName, childHandle] of await Array.fromAsync(handle.entries())) {
    await move(childHandle, folder, childName);
  }
}

/**
 * Renames or moves a file or folder, creating the folders of the target unless parents is false.
 * An existing target is an error, unless replace is true, which replaces a file or an empty folder like POSIX does.
 */
export function renameFile(
  path: string,
  target: string,
  { replace = false, parents = true }: { replace?: boolean; parents?: boolean } = {},
): Promise<void> {
  return change(async () => {
    const source = normalizePath(path);
    const destination = normalizePath(target);
    const handle = await openEntry(source);
    const { kind } = handle;

    if (source === destination) {
      return;
    }

    if (isInside(destination, source)) {
      throw new FileError("invalid", path);
    }

    if (kind === "file") {
      checkImageName(destination, isImageName(source));
    }

    const existing = await entryKind(destination);

    if (existing !== undefined) {
      if (!replace) {
        throw new FileError("exists", target);
      }

      if (existing !== kind) {
        throw new FileError(mismatchError(kind), target);
      }

      // the move replaces a file, so it stays if the move fails, while removing a folder checks that it is empty
      if (kind === "directory") {
        await remove(target);
      }
    }

    const { parent, name } = await openParent(destination, parents);
    await move(handle, parent, name);

    // the folder holds only the emptied folders now
    if (kind === "directory") {
      await remove(source, true);
    }
  });
}

/** Deletes all files and folders, as part of resetting the app. */
export function clearFiles(): Promise<void> {
  return change(async () => {
    const folder = await root();
    const names = await Array.fromAsync(folder.keys());
    await Promise.all(names.map((name) => folder.removeEntry(name, { recursive: true })));
  });
}
