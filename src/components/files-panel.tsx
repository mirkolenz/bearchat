import { mergeProps } from "@base-ui/react/merge-props";
import {
  AssistiveDndState,
  type DndState,
  dragAndDropFeature,
  expandAllFeature,
  hotkeysCoreFeature,
  type ItemInstance,
  keyboardDragAndDropFeature,
  renamingFeature,
  searchFeature,
  selectionFeature,
  syncDataLoaderFeature,
} from "@headless-tree/core";
import { AssistiveTreeDescription, useTree } from "@headless-tree/react";
import {
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  DownloadIcon,
  FileTextIcon,
  FolderIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  FolderUpIcon,
  ImageIcon,
  MoveIcon,
  PencilIcon,
  UploadIcon,
} from "lucide-react";
import { type MouseEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";

import { convertUploads } from "@/components/convert-files";
import { DeleteMenuItem } from "@/components/delete-menu-item";
import { DialogBody, DialogPanel } from "@/components/dialog-panel";
import { Hint } from "@/components/hint";
import { SelectableGroupLabel, type Selection } from "@/components/selection";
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

// Items are identified by their paths, except the root, whose empty path headless-tree takes for no parent.
const rootId = "/";

interface FileTree {
  entries: ReadonlyMap<string, StoredPath>;
  children: ReadonlyMap<string, string[]>;
}

/** Arranges the entries, which are sorted by path, by folder with folders first. */
function fileTree(list: readonly StoredPath[]): FileTree {
  const isFile = (entry: StoredPath) => Number(entry.kind === "file");
  const sorted = list.toSorted((a, b) => isFile(a) - isFile(b)).map((entry) => entry.path);
  return {
    entries: new Map(list.map((entry) => [entry.path, entry])),
    children: Map.groupBy(sorted, (id) => parentPath(id) || rootId),
  };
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

/** Announces moving with the keyboard to screen readers, see AssistiveTreeDescription. */
function moveAnnouncement<T>(
  dnd: DndState<T> | null | undefined,
  state: AssistiveDndState,
): string {
  const names = dnd?.draggedItems?.map((item) => item.getItemName()).join(", ") ?? "";
  // the root has no name
  const target = dnd?.dragTarget?.item.getItemName() || t(($) => $.common.files);

  switch (state) {
    case AssistiveDndState.Started:
      return t(($) => $.files.moveStarted, { names, target });
    case AssistiveDndState.Dragging:
      return t(($) => $.files.moveTarget, { names, target });
    case AssistiveDndState.Completed:
      return t(($) => $.files.moveCompleted);
    case AssistiveDndState.Aborted:
      return t(($) => $.files.moveAborted);
    default:
      return "";
  }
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
  // whether a tap toggles the selection, since touch screens have no modifier keys
  const [selectMode, setSelectMode] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const tree = useTree<StoredPath>({
    rootItemId: rootId,
    getItemName: (item) => baseName(item.getId()),
    isItemFolder: (item) => item.getItemData().kind !== "file",
    dataLoader: {
      getItem: (id) =>
        data?.entries.get(id) ?? { path: id === rootId ? "" : id, kind: "directory" },
      getChildren: (id) => data?.children.get(id) ?? [],
    },
    // Files keep their sorting, so dropping between items moves into their folder,
    // which is also how moving with the keyboard reaches the root.
    // A folder takes its content along, so the items inside other dragged folders stay where they are
    onDrop: (items, { item }) => {
      const folder = item.getItemData().path;
      const moved = outermostPaths(items.map((item) => item.getId())).filter(
        (id) => parentPath(id) !== folder,
      );
      report(Promise.all(moved.map((id) => renameFile(id, joinPath(folder, baseName(id))))));
    },
    canDragForeignDragObjectOver: carriesFiles,
    canDropForeignDragObject: (transfer, { item }) => carriesFiles(transfer) && item.isFolder(),
    // the dropped entries are only readable while the drop event runs
    onDropForeignDragObject: (transfer, { item }) =>
      upload(item.getItemData().path, droppedEntries(transfer)),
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
      keyboardDragAndDropFeature,
      renamingFeature,
      searchFeature,
      expandAllFeature,
    ],
  });

  // the tree reads the new data in the render after it changed
  useEffect(() => {
    tree.rebuildTree();
    // entries that were renamed, moved or deleted leave the selection
    const { selectedItems } = tree.getState();
    const kept = selectedItems.filter((id) => data?.entries.has(id) === true);

    if (kept.length < selectedItems.length) {
      tree.setSelectedItems(kept);
    }

    if (created.current !== undefined && data?.entries.has(created.current) === true) {
      tree.getItemInstance(created.current).startRenaming();
      created.current = undefined;
    }
  }, [tree, data]);

  const expanded = tree.getItems().some((item) => item.isExpanded());
  const { selectedItems } = tree.getState();
  const total = data?.entries.size ?? 0;
  const selection: Selection<string> = {
    // a selected folder takes its content along
    selected: outermostPaths(selectedItems),
    // a click selects a single entry, so the bulk actions appear for more or in the select mode
    selecting: selectMode || selectedItems.length > 1,
    total,
    allSelected: total > 0 && selectedItems.length === total,
    start: () => setSelectMode(true),
    stop: () => {
      tree.setSelectedItems([]);
      setSelectMode(false);
    },
    setAll: (all) => tree.setSelectedItems(all ? [...(data?.entries.keys() ?? [])] : []),
  };

  const choose = (folders: boolean) => {
    if (input.current !== null) {
      input.current.webkitdirectory = folders;
      input.current.click();
    }
  };

  const newFolder = (folder: ItemInstance<StoredPath>) =>
    report(
      addFolder(
        folder.getItemData().path,
        t(($) => $.files.newFolder),
      ).then((path) => {
        folder.expand();
        created.current = path;
      }),
    );

  const downloadSelected = (selected: string[]) => {
    for (const [id, { kind }] of data?.entries ?? []) {
      if (kind === "file" && selected.some((path) => id === path || isInside(id, path))) {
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
            <Button variant="outline" size="icon" onClick={() => newFolder(tree.getRootItem())}>
              <FolderPlusIcon />
            </Button>
          </Hint>
          <Hint label={expanded ? t(($) => $.files.collapseAll) : t(($) => $.files.expandAll)}>
            <Button
              variant="outline"
              size="icon"
              onClick={() => (expanded ? tree.collapseAll() : void tree.expandAll())}
            >
              {expanded ? <ChevronsDownUpIcon /> : <ChevronsUpDownIcon />}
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
          <SelectableGroupLabel
            label={t(($) => $.common.files)}
            selection={selection}
            action={{
              label: t(($) => $.common.download),
              icon: <DownloadIcon />,
              run: downloadSelected,
            }}
            onDelete={(selected) => report(deleteFiles(selected))}
          />
          <AssistiveTreeDescription tree={tree} getLabel={moveAnnouncement} />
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
                      selectMode={selectMode}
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
  // whether a click toggles the selection of the item
  selectMode: boolean;
  preview: (path: string) => void;
  newFolder: (folder: ItemInstance<StoredPath>) => void;
}

function FileItem({ item, selectMode, preview, newFolder }: FileItemProps) {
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
  const click = (event: MouseEvent) => {
    if (selectMode) {
      item.toggleSelect();
      item.setFocused();
    } else if (isFile && !(event.ctrlKey || event.metaKey || event.shiftKey)) {
      preview(path);
    }
  };
  // moves the selected entries if the item is one of them, like dragging does
  const move = () => {
    const tree = item.getTree();
    tree.startKeyboardDrag(item.isSelected() ? tree.getSelectedItems() : [item]);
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
        <DropdownMenuItem onClick={() => newFolder(item)}>
          <FolderPlusIcon />
          {t(($) => $.files.newFolder)}
        </DropdownMenuItem>
      )}
      <DropdownMenuItem onClick={() => item.startRenaming()}>
        <PencilIcon />
        {t(($) => $.sidebar.rename)}
      </DropdownMenuItem>
      <DropdownMenuItem onClick={move}>
        <MoveIcon />
        {t(($) => $.files.move)}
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
              {...(selectMode
                ? { ...item.getProps(), onClick: click }
                : mergeProps(item.getProps(), { onClick: click }))}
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
