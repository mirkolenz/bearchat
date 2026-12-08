import { mergeProps } from "@base-ui/react/merge-props";
import {
  dragAndDropFeature,
  hotkeysCoreFeature,
  type ItemInstance,
  renamingFeature,
  searchFeature,
  selectionFeature,
  syncDataLoaderFeature,
} from "@headless-tree/core";
import { useTree } from "@headless-tree/react";
import {
  DownloadIcon,
  FileTextIcon,
  FolderIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  FolderUpIcon,
  ImageIcon,
  PencilIcon,
  UploadIcon,
} from "lucide-react";
import { type MouseEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";

import { convertUploads } from "@/components/convert-files";
import { DeleteMenuItem } from "@/components/delete-menu-item";
import { DialogBody, DialogPanel } from "@/components/dialog-panel";
import { Hint } from "@/components/hint";
import { BulkActions } from "@/components/selection";
import { SidebarItemMenu } from "@/components/sidebar-item-menu";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { Dialog, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import {
  SidebarContent,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
} from "@/components/ui/sidebar";
import { toast } from "@/components/ui/toast";
import { byteSize, dateTime, t } from "@/i18n";
import { dataURL, imageFormat, isImageName, preloadConverter } from "@/lib/convert";
import {
  addEntries,
  addFolder,
  baseName,
  deleteFiles,
  isInside,
  joinPath,
  outermostPaths,
  parentPath,
  readBlob,
  renameFile,
  type StoredEntry,
  type StoredPath,
  useFilePaths,
} from "@/lib/files";
import { carriesFiles, droppedEntries, selectedFiles } from "@/lib/uploads";
import { cn, downloadFile, errorMessage } from "@/lib/utils";

// Items are identified by their paths, so that the root has the empty path as id.
const rootId = "";

interface FileTree {
  entries: ReadonlyMap<string, StoredPath>;
  children: ReadonlyMap<string, string[]>;
}

/** Arranges the entries by folder, with folders first, including folders that only exist as parents of files. */
function fileTree(list: readonly StoredPath[]): FileTree {
  const entries = new Map(list.map((entry) => [entry.path, entry]));
  const ids = new Set(entries.keys());

  for (const id of entries.keys()) {
    for (let parent = parentPath(id); parent !== rootId; parent = parentPath(parent)) {
      ids.add(parent);
    }
  }

  const isFolder = (id: string) => entries.get(id)?.kind !== "file";
  const sorted = [...ids].toSorted(
    (a, b) => Number(isFolder(b)) - Number(isFolder(a)) || a.localeCompare(b),
  );
  return { entries, children: Map.groupBy(sorted, parentPath) };
}

/** Runs a change of the files, reporting its failure. */
function report(change: Promise<unknown>) {
  change.catch((error: unknown) =>
    toast.add({ type: "error", title: t(($) => $.files.failed), description: errorMessage(error) }),
  );
}

/** Downloads a stored file, reporting its failure. */
function download(path: string) {
  report(readBlob(path).then((file) => downloadFile(file.name, file)));
}

/** Converts and stores uploaded files in a folder, keeping their relative paths. */
function upload(folder: string, entries: Promise<StoredEntry[]>) {
  report(entries.then(async (added) => addEntries(folder, await convertUploads(added))));
}

/** Files in the browser's private storage, converted like attachments, which the file tools and Python can read. */
export function FilesPanel() {
  // the tree and its items are stable objects whose methods return changing values, which memoization would miss
  "use no memo";

  const listed = useFilePaths();
  const data = useMemo(() => listed && fileTree(listed), [listed]);
  // the id of a new folder, which is renamed once the tree shows it
  const created = useRef<string>(undefined);
  // the path of the previewed file
  const [previewing, setPreviewing] = useState<string>();
  const input = useRef<HTMLInputElement>(null);

  const tree = useTree<StoredPath>({
    rootItemId: rootId,
    getItemName: (item) => baseName(item.getId()),
    isItemFolder: (item) => item.getItemData().kind !== "file",
    dataLoader: {
      getItem: (id) => data?.entries.get(id) ?? { path: id, kind: "directory" },
      getChildren: (id) => data?.children.get(id) ?? [],
    },
    // files keep their sorting, so items can only be dropped into folders
    canReorder: false,
    // a folder takes its content along, so the items inside other dragged folders stay where they are
    onDrop: (items, { item: folder }) => {
      const moved = outermostPaths(items.map((item) => item.getId())).filter(
        (id) => parentPath(id) !== folder.getId(),
      );
      report(
        Promise.all(moved.map((id) => renameFile(id, joinPath(folder.getId(), baseName(id))))),
      );
    },
    canDragForeignDragObjectOver: carriesFiles,
    canDropForeignDragObject: (transfer, { item }) => carriesFiles(transfer) && item.isFolder(),
    // the dropped entries are only readable while the drop event runs
    onDropForeignDragObject: (transfer, { item }) => upload(item.getId(), droppedEntries(transfer)),
    onRename: (item, name) => {
      if (name !== item.getItemName()) {
        report(renameFile(item.getId(), joinPath(parentPath(item.getId()), name)));
      }
    },
    features: [
      syncDataLoaderFeature,
      selectionFeature,
      hotkeysCoreFeature,
      dragAndDropFeature,
      renamingFeature,
      searchFeature,
    ],
  });

  // the tree reads the new data in the render after it changed
  useEffect(() => {
    tree.rebuildTree();
    // entries that were renamed, moved or deleted leave the selection
    const selection = tree.getState().selectedItems;
    const kept = selection.filter((id) => data?.entries.has(id) === true);

    if (kept.length < selection.length) {
      tree.setSelectedItems(kept);
    }

    if (created.current !== undefined && data?.entries.has(created.current) === true) {
      tree.getItemInstance(created.current).startRenaming();
      created.current = undefined;
    }
  }, [tree, data]);

  const selected = tree.getState().selectedItems;

  const choose = (folders: boolean) => {
    if (input.current !== null) {
      input.current.webkitdirectory = folders;
      input.current.click();
    }
  };

  const newFolder = (folder: string) =>
    report(
      addFolder(
        folder,
        t(($) => $.files.newFolder),
      ).then((path) => {
        tree.getItemInstance(folder).expand();
        created.current = path;
      }),
    );

  const downloadSelected = () => {
    for (const [id, { kind }] of data?.entries ?? []) {
      if (kind === "file" && selected.some((folder) => id === folder || isInside(id, folder))) {
        download(id);
      }
    }
  };

  return (
    <>
      <SidebarHeader>
        <ButtonGroup className="w-full">
          {/* the label is cut short in narrow sidebars and longer languages */}
          <Button variant="outline" className="min-w-0 flex-1" onClick={() => choose(false)}>
            <UploadIcon />
            <span className="truncate">{t(($) => $.files.upload)}</span>
          </Button>
          <Hint label={t(($) => $.files.uploadFolder)}>
            <Button variant="outline" size="icon" onClick={() => choose(true)}>
              <FolderUpIcon />
            </Button>
          </Hint>
          <Hint label={t(($) => $.files.newFolder)}>
            <Button variant="outline" size="icon" onClick={() => newFolder(rootId)}>
              <FolderPlusIcon />
            </Button>
          </Hint>
        </ButtonGroup>
        <input
          ref={input}
          type="file"
          multiple
          hidden
          onClick={preloadConverter}
          onChange={(event) => {
            upload("", Promise.resolve(selectedFiles(event.target.files ?? [])));
            event.target.value = "";
          }}
        />
        {tree.isSearchOpen() && (
          <Input
            {...tree.getSearchInputElementProps()}
            aria-label={t(($) => $.files.search)}
            placeholder={t(($) => $.files.search)}
          />
        )}
      </SidebarHeader>
      {/* the chat attaches files dropped anywhere else */}
      <SidebarContent
        onDrop={(event) => event.stopPropagation()}
        onDragOver={(event) => event.preventDefault()}
      >
        <SidebarGroup className="min-h-full">
          <div className="flex h-8 shrink-0 items-center gap-0.5">
            {selected.length > 0 ? (
              <BulkActions
                selected={selected}
                action={{
                  label: t(($) => $.common.download),
                  icon: <DownloadIcon />,
                  run: downloadSelected,
                }}
                onDelete={() => report(deleteFiles(selected))}
                close={{ label: t(($) => $.selection.clear), run: () => tree.setSelectedItems([]) }}
              />
            ) : (
              <SidebarGroupLabel className="flex-1 truncate">
                {t(($) => $.common.files)}
              </SidebarGroupLabel>
            )}
          </div>
          <SidebarMenu {...tree.getContainerProps(t(($) => $.common.files))} className="flex-1">
            {data === undefined
              ? Array.from({ length: 3 }, (_, index) => (
                  <SidebarMenuItem key={index}>
                    <SidebarMenuSkeleton />
                  </SidebarMenuItem>
                ))
              : tree
                  .getItems()
                  .map((item) => (
                    <FileItem
                      key={item.getId()}
                      item={item}
                      preview={setPreviewing}
                      newFolder={newFolder}
                    />
                  ))}
            {/* inside the tree, so that files dropped on it are added to the root */}
            {data?.children.has(rootId) === false && (
              <SidebarMenuItem role="none">
                <Empty>
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <FolderOpenIcon />
                    </EmptyMedia>
                    <EmptyTitle>{t(($) => $.files.empty)}</EmptyTitle>
                    <EmptyDescription>{t(($) => $.files.emptyHint)}</EmptyDescription>
                  </EmptyHeader>
                </Empty>
              </SidebarMenuItem>
            )}
          </SidebarMenu>
        </SidebarGroup>
      </SidebarContent>
      {previewing !== undefined && (
        <FilePreview path={previewing} onClose={() => setPreviewing(undefined)} />
      )}
    </>
  );
}

interface FileItemProps {
  item: ItemInstance<StoredPath>;
  preview: (path: string) => void;
  newFolder: (folder: string) => void;
}

function FileItem({ item, preview, newFolder }: FileItemProps) {
  "use no memo";

  const { path, kind } = item.getItemData();
  const isFile = kind === "file";
  // the indentation of each level, added to the padding of the button
  const indent = { paddingInlineStart: `${item.getItemMeta().level + 0.75}rem` };

  if (item.isRenaming()) {
    return (
      <SidebarMenuItem role="none" style={indent}>
        <Input {...item.getRenameInputProps()} aria-label={t(($) => $.files.name)} />
      </SidebarMenuItem>
    );
  }

  // a plain click previews a file, while clicks with modifiers only change the selection
  const open = (event: MouseEvent) => {
    if (isFile && !(event.ctrlKey || event.metaKey || event.shiftKey)) {
      preview(path);
    }
  };

  // the same actions in the dropdown menu and on right click
  const actions: ReactNode = (
    <>
      {isFile ? (
        <DropdownMenuItem onClick={() => download(path)}>
          <DownloadIcon />
          {t(($) => $.common.download)}
        </DropdownMenuItem>
      ) : (
        <DropdownMenuItem onClick={() => newFolder(item.getId())}>
          <FolderPlusIcon />
          {t(($) => $.files.newFolder)}
        </DropdownMenuItem>
      )}
      <DropdownMenuItem onClick={() => item.startRenaming()}>
        <PencilIcon />
        {t(($) => $.sidebar.rename)}
      </DropdownMenuItem>
      <DeleteMenuItem onDelete={() => report(deleteFiles([path]))} />
    </>
  );

  return (
    <SidebarMenuItem role="none">
      <ContextMenu>
        <ContextMenuTrigger
          render={
            <SidebarMenuButton
              {...mergeProps(item.getProps(), { onClick: open })}
              isActive={item.isSelected()}
              style={indent}
              className={cn(
                item.isDragTarget() && "ring-2 ring-sidebar-ring",
                item.isMatchingSearch() && "font-semibold",
              )}
            />
          }
        >
          {!isFile ? (
            item.isExpanded() ? (
              <FolderOpenIcon />
            ) : (
              <FolderIcon />
            )
          ) : isImageName(path) ? (
            <ImageIcon />
          ) : (
            <FileTextIcon />
          )}
          <span>{item.getItemName()}</span>
        </ContextMenuTrigger>
        <ContextMenuContent>{actions}</ContextMenuContent>
      </ContextMenu>
      <SidebarItemMenu label={t(($) => $.files.actions)}>{actions}</SidebarItemMenu>
    </SidebarMenuItem>
  );
}

// Longer texts are cut off in the preview, which would otherwise render them in full.
const maxPreviewLength = 100_000;

/** Previews a file, which is read once it opens, so it shows the current content. */
function FilePreview({ path, onClose }: { path: string; onClose: () => void }) {
  const image = isImageName(path);
  const [file, setFile] = useState<File>();
  // the text, or the data URL of an image, which is small since images are stored downscaled
  const [content, setContent] = useState<string>();

  useEffect(() => {
    const read = async () => {
      const opened = await readBlob(path);
      const text = image
        ? dataURL(imageFormat.mediaType, await opened.bytes())
        : await opened.slice(0, maxPreviewLength).text();
      setFile(opened);
      setContent(!image && opened.size > maxPreviewLength ? `${text}…` : text);
    };

    report(read());
  }, [path, image]);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPanel className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{path}</DialogTitle>
          <DialogDescription>
            {file && `${byteSize.format(file.size)} · ${dateTime.format(file.lastModified)}`}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          {image ? (
            <img src={content} alt={path} className="min-h-0 rounded-md object-contain" />
          ) : (
            <pre className="rounded-md bg-muted p-3 font-mono text-xs whitespace-pre-wrap">
              {content}
            </pre>
          )}
        </DialogBody>
      </DialogPanel>
    </Dialog>
  );
}
