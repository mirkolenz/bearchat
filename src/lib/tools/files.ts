import { tool } from "ai";
import { z } from "zod";

import { storeBlob } from "@/lib/blobs";
import { imageFormat, isImageName } from "@/lib/convert";
import {
  deleteFiles,
  listEntries,
  readBlob,
  readFile,
  renameFile,
  updateFile,
  writeFile,
} from "@/lib/files";
import { type ContentResult, contentModelOutput } from "@/lib/tools/content";
import { rangeSchema, sliceRange } from "@/lib/tools/range";

const pathSchema = z.object({
  path: z.string().describe("File path, such as notes.md or docs/notes.md"),
});

export const fileTools = {
  list_files: tool({
    description:
      "List the files and folders in the browser's private file storage recursively, " +
      "files with their sizes in bytes.",
    inputSchema: z.object({
      folder: z.string().optional().describe("Folder to list, such as docs, all files by default"),
    }),
    execute: async ({ folder }) =>
      (await listEntries(folder)).map(({ path, file }) =>
        file === undefined ? { path, folder: true } : { path, size: file.size },
      ),
  }),
  read_file: tool({
    description:
      "Read a text file from the browser's private file storage, optionally only a range of lines.",
    inputSchema: pathSchema.extend(rangeSchema("line").shape),
    execute: async ({ path, ...range }) => {
      // the line breaks stay attached, so joining restores the exact text
      const lines = (await readFile(path)).split(/(?<=\n)/);
      return { total_lines: lines.length, content: sliceRange(lines, range).join("") };
    },
  }),
  read_media: tool({
    description: "Look at an image file from the browser's private file storage.",
    inputSchema: pathSchema,
    // stored images are already converted, since only they may carry the image extension
    execute: async ({ path }): Promise<ContentResult> => {
      if (!isImageName(path)) {
        throw new Error(`${path} is not an image`);
      }

      const uri = await storeBlob(await readBlob(path));
      return {
        content: [{ type: "resource_link", uri, name: path, mimeType: imageFormat.mediaType }],
      };
    },
    toModelOutput: ({ output }) => contentModelOutput(output),
  }),
  write_file: tool({
    description:
      "Create or overwrite a text file in the browser's private file storage, creating its folders.",
    inputSchema: pathSchema.extend({ content: z.string().describe("Complete text of the file") }),
    execute: async ({ path, content }) => {
      await writeFile(path, content);
      return "written";
    },
  }),
  edit_file: tool({
    description:
      "Edit a text file in the browser's private file storage by exact text replacements, " +
      "applied in order. Each old_text must occur exactly once, otherwise no edit is applied.",
    inputSchema: pathSchema.extend({
      edits: z
        .array(
          z.object({
            old_text: z.string().min(1).describe("Exact text to replace, including whitespace"),
            new_text: z.string().describe("Text to put in its place"),
          }),
        )
        .min(1)
        .describe("Replacements applied in order, each to the result of the previous one"),
    }),
    execute: async ({ path, edits }) => {
      await updateFile(path, (text) =>
        edits.reduce((content, { old_text: search, new_text: replacement }) => {
          const index = content.indexOf(search);

          if (index === -1) {
            throw new Error(`Not found: ${search}`);
          }

          if (content.includes(search, index + 1)) {
            throw new Error(`Found more than once, add context to make it unique: ${search}`);
          }

          return content.slice(0, index) + replacement + content.slice(index + search.length);
        }, text),
      );
      return "edited";
    },
  }),
  move_file: tool({
    description:
      "Rename or move a file or folder in the browser's private file storage to a path that does not exist.",
    inputSchema: pathSchema.extend({
      target: z.string().describe("New path, such as archive/notes.md"),
    }),
    execute: async ({ path, target }) => {
      await renameFile(path, target);
      return "moved";
    },
  }),
  delete_files: tool({
    description:
      "Delete files and folders with their content from the browser's private file storage, " +
      "none of them if one is missing.",
    inputSchema: z.object({
      paths: z
        .array(z.string())
        .min(1)
        .describe("Paths of files or folders, such as notes.md or docs"),
    }),
    execute: async ({ paths }) => {
      await deleteFiles(paths);
      return "deleted";
    },
  }),
};
