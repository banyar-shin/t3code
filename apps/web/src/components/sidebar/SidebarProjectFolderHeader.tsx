import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import type { ContextMenuSource } from "@t3tools/contracts";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ChevronDownIcon, FolderIcon, PinIcon, PlusIcon, SquarePenIcon } from "lucide-react";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  memo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";

import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { customFolderRowId, type SidebarCustomFolder } from "../../sidebarCustomFolders";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { useUiStateStore } from "../../uiStateStore";
import {
  animateSidebarLayoutChanges,
  resolveSidebarFolderDot,
  resolveThreadLastVisitedAt,
} from "../Sidebar.logic";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

const PROJECT_DRAG_TYPE = "application/x-t3-project-folder";

const FOLDER_DOT_CLASS_NAME = {
  attention: "bg-warning",
  failed: "bg-error",
  unread: "bg-success",
  working: "bg-info",
} as const;

const FOLDER_DOT_LABEL = {
  attention: msg({ context: "project folder status, read after its name" })`, needs you`,
  failed: msg({ context: "project folder status, read after its name" })`, failed`,
  unread: msg({ context: "project folder status, read after its name" })`, done`,
  working: msg({ context: "project folder status, read after its name" })`, working`,
} as const;

function folderSection(group: SidebarProjectSnapshot) {
  return group.archived ? "archived" : group.pinned ? "pinned" : "open";
}

/** The folder's sidebar tree row; its thread rows name it as their parent. */
export function sidebarFolderRowId(projectKey: string) {
  return `folder:${projectKey}`;
}

const CUSTOM_FOLDER_ROW_PREFIX = "custom-folder:";

export { customFolderRowId };

export function customFolderIdFromRowId(rowId: string): string | null {
  return rowId.startsWith(CUSTOM_FOLDER_ROW_PREFIX)
    ? rowId.slice(CUSTOM_FOLDER_ROW_PREFIX.length)
    : null;
}

const CUSTOM_FOLDER_DRAG_ENABLED = { draggable: false } as const;
const CUSTOM_FOLDER_DRAG_DISABLED = { draggable: true } as const;

type CustomFolderDrag = Pick<
  ReturnType<typeof useSortable>,
  "listeners" | "setActivatorNodeRef" | "setNodeRef" | "transform" | "transition" | "isDragging"
>;

function FolderRenameInput(props: {
  name: string;
  onNameChange: (name: string) => void;
  onCommit: () => void;
  onCancel: () => void;
}) {
  const gt = useGT();
  const settledRef = useRef(false);
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      settledRef.current = true;
      props.onCommit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      settledRef.current = true;
      props.onCancel();
    }
  };
  return (
    <input
      autoFocus
      value={props.name}
      dir="auto"
      aria-label={gt`Folder name`}
      onChange={(event) => props.onNameChange(event.target.value)}
      onFocus={(event) => event.currentTarget.select()}
      onKeyDown={handleKeyDown}
      onBlur={() => {
        if (!settledRef.current) props.onCommit();
      }}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      className="min-w-0 flex-1 rounded-sm border border-input bg-card px-1 text-sm font-medium text-card-foreground outline-none focus:border-foreground"
    />
  );
}

function SidebarFolderHeader(props: {
  testId?: string | undefined;
  rowId: string;
  collapsed: boolean;
  label: string;
  icon: ReactNode;
  hiddenThreads: readonly EnvironmentThreadShell[];
  onToggle: () => void;
  onContextMenu: (position: { x: number; y: number }, source: ContextMenuSource) => void;
  newThreadLabel?: string | undefined;
  newThreadPopup?: ReactNode | undefined;
  onNewThread?: (() => void) | undefined;
  rename?:
    | {
        readonly name: string;
        readonly onNameChange: (name: string) => void;
        readonly onCommit: () => void;
        readonly onCancel: () => void;
      }
    | undefined;
  drag?: CustomFolderDrag | undefined;
  children?: ReactNode;
}) {
  const m = useMessages();
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const dot = props.collapsed
    ? resolveSidebarFolderDot(
        props.hiddenThreads.map((thread) => ({
          ...thread,
          lastVisitedAt: resolveThreadLastVisitedAt(
            thread.lastVisitedAt,
            localLastVisitedAtById[
              scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))
            ],
          ),
        })),
      )
    : null;
  const rowClassName =
    "flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
  const trailing = (
    <>
      {dot ? (
        <span className={cn("size-1.5 shrink-0 rounded-full", FOLDER_DOT_CLASS_NAME[dot])}>
          <span className="sr-only">{m(FOLDER_DOT_LABEL[dot])}</span>
        </span>
      ) : null}
      {props.collapsed && props.hiddenThreads.length > 0 ? (
        <span
          className={cn(
            "shrink-0 text-xs tabular-nums text-sidebar-muted-foreground",
            props.onNewThread &&
              "group-hover/project-folder:invisible group-has-[[data-sidebar-action-for]:focus]/project-folder:invisible pointer-coarse:invisible",
          )}
        >
          {props.hiddenThreads.length}
        </span>
      ) : null}
      <ChevronDownIcon
        aria-hidden
        className={cn(
          "size-3 shrink-0 text-sidebar-muted-foreground transition-transform",
          props.collapsed && "-rotate-90",
        )}
      />
    </>
  );
  const drag = props.drag;
  return (
    <li
      data-testid={props.testId}
      className={cn(
        "group/project-folder relative mt-2 list-none first:mt-0",
        props.children != null && "flex flex-col gap-px",
        drag?.isDragging && "z-20 bg-sidebar shadow-md",
      )}
      style={
        drag
          ? {
              transform: CSS.Translate.toString(drag.transform),
              transition: drag.transition,
            }
          : undefined
      }
    >
      {props.rename ? (
        <div
          data-sidebar-row={props.rowId}
          tabIndex={0}
          aria-expanded={!props.collapsed}
          className={rowClassName}
        >
          {props.icon}
          <FolderRenameInput
            name={props.rename.name}
            onNameChange={props.rename.onNameChange}
            onCommit={props.rename.onCommit}
            onCancel={props.rename.onCancel}
          />
          {trailing}
        </div>
      ) : (
        <button
          ref={drag?.setNodeRef}
          type="button"
          {...(drag?.listeners ?? {})}
          data-sidebar-row={props.rowId}
          aria-expanded={!props.collapsed}
          onClick={props.onToggle}
          onContextMenu={(event) => {
            event.preventDefault();
            props.onContextMenu({ x: event.clientX, y: event.clientY }, contextMenuSourceOf(event));
          }}
          className={rowClassName}
        >
          {props.icon}
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-sidebar-foreground/90">
            {props.label}
          </span>
          {trailing}
        </button>
      )}
      {props.children != null ? (
        <ul role="presentation" className="m-0 flex list-none flex-col gap-px p-0">
          {props.children}
        </ul>
      ) : null}
      {props.onNewThread ? (
        // The count hides while this button is hovered or focused, so it can sit over the count.
        <span className="absolute inset-y-0 right-6 flex items-center opacity-0 focus-within:opacity-100 group-hover/project-folder:opacity-100 pointer-coarse:opacity-100">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  data-sidebar-action-for={props.rowId}
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={props.newThreadLabel}
                  onClick={props.onNewThread}
                />
              }
            >
              <SquarePenIcon aria-hidden />
            </TooltipTrigger>
            <TooltipPopup>{props.newThreadPopup ?? props.newThreadLabel}</TooltipPopup>
          </Tooltip>
        </span>
      ) : null}
    </li>
  );
}

/**
 * A project folder in the boring sidebar. It reads like a shelf header: a trailing
 * count and chevron, with the count only while closed and a status dot whenever hidden
 * threads need you.
 */
export const SidebarProjectFolderHeader = memo(function SidebarProjectFolderHeader(props: {
  group: SidebarProjectSnapshot;
  collapsed: boolean;
  hiddenThreads: readonly EnvironmentThreadShell[];
  onDragProject: ((key: string | null) => void) | undefined;
  draggedProject: SidebarProjectSnapshot | undefined;
  onDropProject: (group: SidebarProjectSnapshot) => void;
  onToggle: (group: SidebarProjectSnapshot) => void;
  onNewThread: (group: SidebarProjectSnapshot) => void;
  onContextMenu: (
    group: SidebarProjectSnapshot,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { group, collapsed, hiddenThreads } = props;
  const [dragOver, setDragOver] = useState(false);
  const [cutOffName, setCutOffName] = useState<string | null>(null);
  const canDrop =
    props.onDragProject &&
    props.draggedProject &&
    props.draggedProject !== group &&
    folderSection(props.draggedProject) === folderSection(group);
  if (dragOver && !canDrop) setDragOver(false);
  const rowId = sidebarFolderRowId(group.projectKey);
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const hasHiddenThreads = hiddenThreads.length > 0;
  const dot = hasHiddenThreads
    ? resolveSidebarFolderDot(
        hiddenThreads.map((thread) => ({
          ...thread,
          lastVisitedAt: resolveThreadLastVisitedAt(
            thread.lastVisitedAt,
            localLastVisitedAtById[
              scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))
            ],
          ),
        })),
      )
    : null;
  const hasCount = collapsed && hiddenThreads.length > 0;
  return (
    <li
      data-testid="sidebar-project-folder"
      className="group/project-folder relative mt-2 list-none first:mt-0"
    >
      <button
        type="button"
        data-sidebar-row={rowId}
        data-project-folder={group.projectKey}
        aria-expanded={!collapsed}
        draggable={!!props.onDragProject}
        onDragStart={(event) => {
          event.dataTransfer.setData(PROJECT_DRAG_TYPE, "");
          event.dataTransfer.effectAllowed = "move";
          props.onDragProject?.(group.projectKey);
        }}
        onDragEnd={() => props.onDragProject?.(null)}
        onDragOver={(event) => {
          if (!canDrop || !event.dataTransfer.types.includes(PROJECT_DRAG_TYPE)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          setDragOver(true);
        }}
        onDragLeave={(event) => {
          if (
            event.relatedTarget instanceof Node &&
            event.currentTarget.contains(event.relatedTarget)
          )
            return;
          setDragOver(false);
        }}
        onDrop={(event) => {
          if (!canDrop || !event.dataTransfer.types.includes(PROJECT_DRAG_TYPE)) return;
          event.preventDefault();
          setDragOver(false);
          props.onDropProject(group);
        }}
        data-thread-move-over={dragOver ? "" : undefined}
        onClick={() => props.onToggle(group)}
        onContextMenu={(event) => {
          event.preventDefault();
          props.onContextMenu(
            group,
            { x: event.clientX, y: event.clientY },
            contextMenuSourceOf(event),
          );
        }}
        className="flex h-8 w-full cursor-pointer [&[draggable=true]]:cursor-grab items-center gap-2.5 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-thread-move-over:bg-sidebar-row-hover data-thread-move-over:ring-1 data-thread-move-over:ring-inset data-thread-move-over:ring-primary/70"
      >
        <ProjectFavicon
          project={group}
          fallbackProjects={groupIconFallbacks(group.memberProjects, group)}
          className="pointer-events-none size-4 shrink-0"
        />
        <SharedTooltipTrigger
          render={
            <span
              ref={(name) => {
                if (name === null) return;
                return observeResize(name, () =>
                  setCutOffName(name.scrollWidth > name.clientWidth ? group.displayName : null),
                );
              }}
              className="min-w-0 flex-1 truncate text-sm font-medium text-sidebar-foreground/90"
              dir={textDirection(group.displayName)}
            />
          }
          label={group.displayName}
          align="start"
          disabled={cutOffName !== group.displayName}
        >
          {group.displayName}
        </SharedTooltipTrigger>
        {group.pinned ? (
          <PinIcon
            aria-label={gt`Pinned`}
            role="img"
            className="size-3 shrink-0 text-sidebar-muted-foreground"
          />
        ) : null}
        {dot ? (
          <span className={cn("size-1.5 shrink-0 rounded-full", FOLDER_DOT_CLASS_NAME[dot])}>
            <span className="sr-only">{m(FOLDER_DOT_LABEL[dot])}</span>
          </span>
        ) : null}
        {/* Widens to the new-thread button while it shows; empty, it also gives back its flex gap. */}
        <span
          className={cn(
            "flex min-w-0 shrink-0 justify-end group-hover/project-folder:min-w-4 group-has-[[data-sidebar-action-for]:focus]/project-folder:min-w-4 pointer-coarse:min-w-4",
            !hasCount &&
              "-ml-2.5 group-hover/project-folder:ml-0 group-has-[[data-sidebar-action-for]:focus]/project-folder:ml-0 pointer-coarse:ml-0",
          )}
        >
          {hasCount ? (
            <span className="text-xs tabular-nums text-sidebar-muted-foreground group-hover/project-folder:invisible group-has-[[data-sidebar-action-for]:focus]/project-folder:invisible pointer-coarse:invisible">
              {hiddenThreads.length}
            </span>
          ) : null}
        </span>
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-3 shrink-0 text-sidebar-muted-foreground transition-transform",
            collapsed && "-rotate-90",
          )}
        />
      </button>
      {/* Sits over the count, which hides on hover or focus, and left of the chevron. */}
      <span className="absolute inset-y-0 right-6 flex items-center opacity-0 focus-within:opacity-100 group-hover/project-folder:opacity-100 pointer-coarse:opacity-100">
        <SharedTooltipTrigger
          render={
            <Button
              data-sidebar-action-for={rowId}
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`New thread in ${{ project: group.displayName }}`}
              onClick={() => props.onNewThread(group)}
            />
          }
          label={
            <>
              <T>
                New thread in <Var>{group.displayName}</Var>
              </T>
            </>
          }
        >
          <PlusIcon aria-hidden />
        </SharedTooltipTrigger>
      </span>
    </li>
  );
});

export const SidebarCustomFolderHeader = memo(function SidebarCustomFolderHeader(props: {
  folder: SidebarCustomFolder;
  collapsed: boolean;
  hiddenThreads: readonly EnvironmentThreadShell[];
  onToggle: (folderId: string) => void;
  onContextMenu: (
    folderId: string,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
  children?: ReactNode;
}) {
  const editingName = useUiStateStore((state) =>
    state.editingCustomFolderId === props.folder.id ? state.editingCustomFolderName : null,
  );
  const { isDragging, listeners, setActivatorNodeRef, setNodeRef, transform, transition } =
    useSortable({
      id: customFolderRowId(props.folder.id),
      disabled: editingName === null ? CUSTOM_FOLDER_DRAG_ENABLED : CUSTOM_FOLDER_DRAG_DISABLED,
      animateLayoutChanges: animateSidebarLayoutChanges,
    });
  return (
    <SidebarFolderHeader
      testId="sidebar-custom-folder"
      rowId={customFolderRowId(props.folder.id)}
      collapsed={props.collapsed}
      label={props.folder.name}
      icon={<FolderIcon aria-hidden className="size-4 shrink-0" />}
      hiddenThreads={props.hiddenThreads}
      onToggle={() => props.onToggle(props.folder.id)}
      onContextMenu={(position, source) => props.onContextMenu(props.folder.id, position, source)}
      drag={{ isDragging, listeners, setActivatorNodeRef, setNodeRef, transform, transition }}
      rename={
        editingName === null
          ? undefined
          : {
              name: editingName,
              onNameChange: (name) => useUiStateStore.getState().setEditingCustomFolderName(name),
              onCommit: () => useUiStateStore.getState().commitCustomFolderRename(),
              onCancel: () => useUiStateStore.getState().cancelCustomFolderRename(),
            }
      }
    >
      {props.children}
    </SidebarFolderHeader>
  );
});
