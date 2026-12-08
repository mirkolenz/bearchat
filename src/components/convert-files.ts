import { toast } from "@/components/ui/toast";
import { t } from "@/i18n";
import { convertFile } from "@/lib/convert";
import { isStoredFile, joinPath, parentPath, type StoredEntry } from "@/lib/files";
import { extractArchive, isArchive, isJunk } from "@/lib/uploads";
import { errorMessage, settleConcurrently } from "@/lib/utils";

// Converting decodes full-size images, so that many photos at once would exhaust the memory.
const concurrentConversions = 4;

/** Maps the items, reporting each one that fails by its name instead of dropping all. */
async function settleReported<T, R>(
  items: readonly T[],
  map: (item: T) => Promise<R>,
  nameOf: (item: T) => string,
): Promise<R[]> {
  const results = await settleConcurrently(items, concurrentConversions, map);
  return results.flatMap((result, index) => {
    if (result.status === "fulfilled") {
      return [result.value];
    }

    toast.add({
      type: "error",
      title: t(($) => $.files.notAdded, { name: nameOf(items[index]) }),
      description: errorMessage(result.reason),
    });
    return [];
  });
}

/** Converts the files the user added, reporting each one that fails instead of dropping all. */
export function convertFiles(selected: Iterable<File>): Promise<File[]> {
  return settleReported(Array.from(selected), convertFile, (file) => file.name);
}

/** Converts a file, which keeps its folder while the conversion may change its extension, and keeps a folder. */
async function convertStored({ path, file }: StoredEntry): Promise<StoredEntry> {
  if (file === undefined) {
    return { path };
  }

  const converted = await convertFile(file);
  return { path: joinPath(parentPath(path), converted.name), file: converted };
}

/** Converts uploaded files like attachments, after extracting zip archives and skipping clutter. */
export async function convertUploads(uploads: readonly StoredEntry[]): Promise<StoredEntry[]> {
  const entries = await settleReported(
    uploads,
    async (upload) =>
      isStoredFile(upload) && isArchive(upload.file) ? extractArchive(upload) : [upload],
    ({ path }) => path,
  );
  const kept = entries.flat().filter(({ path }) => !isJunk(path));
  return settleReported(kept, convertStored, ({ path }) => path);
}
