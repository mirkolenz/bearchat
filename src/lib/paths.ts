// Paths of stored files and folders, such as docs/notes.md, relative to the root of the storage.
import { namedError } from "@/lib/utils";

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
export function entryNames(path: string): string[] {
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
