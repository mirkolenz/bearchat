// Uploads of files, folders and zip archives, whose files keep their paths relative to the folder they are added to.
import { byteSize, decimalNumber, t } from "@/i18n";
import { splitExtension } from "@/lib/convert";
import { type StoredEntry, type StoredFile } from "@/lib/files";
import { baseName, joinPath, normalizePath, parentPath, pathNames } from "@/lib/paths";

// clutter that operating systems and version control add to folders and archives
const junkNames = new Set([
  ".DS_Store",
  "__MACOSX",
  ".Spotlight-V100",
  ".Trashes",
  ".fseventsd",
  "Thumbs.db",
  "desktop.ini",
  ".git",
  ".hg",
  ".svn",
]);

/** Whether a path holds clutter, including the resource forks that macOS stores as ._ files. */
export function isJunk(path: string): boolean {
  return pathNames(path).some((name) => junkNames.has(name) || name.startsWith("._"));
}

/** Whether a drag carries files, rather than text or entries of the page. */
export const carriesFiles = (transfer: DataTransfer): boolean => transfer.types.includes("Files");

export function isArchive(file: File): boolean {
  return splitExtension(file.name)[1].toLowerCase() === ".zip";
}

/** The files chosen with a file input, with the paths within a chosen folder. */
export function selectedFiles(files: Iterable<File>): StoredFile[] {
  return Array.from(files, (file) => ({ path: file.webkitRelativePath || file.name, file }));
}

const readBatch = (reader: FileSystemDirectoryReader) =>
  new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));

/** A dropped file, or a folder with its files and folders, with their paths within the drop. */
async function entryTree(entry: FileSystemEntry): Promise<StoredEntry[]> {
  if (entry instanceof FileSystemFileEntry) {
    const file = await new Promise<File>((resolve, reject) => entry.file(resolve, reject));
    return [{ path: normalizePath(entry.fullPath), file }];
  }

  if (!(entry instanceof FileSystemDirectoryEntry)) {
    return [];
  }

  // a folder is read in batches until an empty one
  const reader = entry.createReader();
  const children: FileSystemEntry[] = [];

  for (let batch = await readBatch(reader); batch.length > 0; batch = await readBatch(reader)) {
    children.push(...batch);
  }

  const entries = await Promise.all(children.map(entryTree));
  return [{ path: normalizePath(entry.fullPath) }, ...entries.flat()];
}

/** The files and folders of a drop, which must be taken before the drop event ends. */
export function droppedEntries(transfer: DataTransfer): Promise<StoredEntry[]> {
  const files = Array.from(transfer.items, (item) => {
    const entry = item.webkitGetAsEntry();
    const file = item.getAsFile();
    // files without entries, such as those of synthetic drops, are taken as they are
    return entry === null
      ? Promise.resolve(file ? [{ path: file.name, file }] : [])
      : entryTree(entry);
  });
  return Promise.all(files).then((lists) => lists.flat());
}

// Bounds of an archive's content, which is decompressed in memory, so that a zip bomb cannot exhaust it.
// The declared sizes are binding, since zip.js rejects an entry that decompresses to more.
const maxArchiveEntries = 10_000;
const maxArchiveSize = 2 ** 30;

/** Extracts a zip archive with its folders into a folder named after it, next to where the archive was uploaded. */
export async function extractArchive({ path, file }: StoredFile): Promise<StoredEntry[]> {
  const { BlobReader, BlobWriter, ZipReader, getMimeType } = await import("@zip.js/zip.js");
  // workers would load from blob URLs, which the Content-Security-Policy blocks, and decompression streams need none
  const reader = new ZipReader(new BlobReader(file), { useWebWorkers: false });
  const folder = joinPath(parentPath(path), splitExtension(file.name)[0]);

  try {
    const archived = await reader.getEntries();
    const size = archived.reduce((sum, entry) => sum + entry.uncompressedSize, 0);

    if (archived.length > maxArchiveEntries || size > maxArchiveSize) {
      throw new Error(
        t(($) => $.errors.archiveTooLarge, {
          name: file.name,
          entries: decimalNumber.format(maxArchiveEntries),
          size: byteSize.format(maxArchiveSize),
        }),
      );
    }

    const entries: StoredEntry[] = [];

    // one entry at a time, since each is decompressed in memory
    for (const entry of archived) {
      // validated like all paths, so that no entry escapes the folder, where folders end with a slash
      const entryPath = normalizePath(
        entry.filename.endsWith("/") ? entry.filename.slice(0, -1) : entry.filename,
      );
      const target = joinPath(folder, entryPath);

      if (entry.directory) {
        entries.push({ path: target });
        continue;
      }

      const name = baseName(entryPath);
      const blob = await entry.getData(new BlobWriter(getMimeType(name)));
      entries.push({ path: target, file: new File([blob], name, { type: blob.type }) });
    }

    return entries;
  } finally {
    await reader.close();
  }
}
