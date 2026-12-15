import { closestCenter, type CollisionDetection, type Modifier } from "@dnd-kit/core";
import type { SortingStrategy } from "@dnd-kit/sortable";
import {
  resolveSidebarDropTarget,
  sidebarListItemId,
  sidebarMarkerId,
  type SidebarListItem,
  type SidebarListMarker,
  type SidebarSection,
} from "./Sidebar.logic";

const stationary = { x: 0, y: 0, scaleX: 1, scaleY: 1 };
const hidden = { ...stationary, scaleY: 0 };
// A row re-renders when its transform is a new object. Most rows keep their offset when the drop
// slot changes, so each offset has one object.
const offsets = new Map<number, typeof stationary>([[0, stationary]]);
function offsetBy(y: number) {
  let offset = offsets.get(y);
  if (!offset) {
    if (offsets.size > 2000) offsets.clear();
    offsets.set(y, (offset = { ...stationary, y }));
  }
  return offset;
}
type Row = Exclude<SidebarListItem, { kind: "marker" }>;
type Layout = Parameters<SortingStrategy>[0];
const isShelfHeader = (item: SidebarListItem | undefined) =>
  item?.kind === "marker" &&
  (item.marker === "working-header" ||
    item.marker === "snoozed-header" ||
    item.marker === "settled-header");
const isBottomShelfHeader = (item: SidebarListItem | undefined) =>
  item?.kind === "marker" && (item.marker === "snoozed-header" || item.marker === "settled-header");

const endsSection = (item: SidebarListItem) =>
  item.kind === "marker" && (item.marker === "pinned-divider" || isShelfHeader(item));

/**
 * The row a dragged group is over. A heading and its member rows move as one block, which can be
 * taller than the room it has to travel. So its leading edge picks the slot: the top edge on the
 * way up, the bottom edge on the way down. Crossing the middle of a row moves the block past it.
 * The block stays in its section, and its own members are not targets.
 */
function groupDragOver(
  items: readonly SidebarListItem[],
  heading: Extract<Row, { kind: "group" }>,
  { droppableRects: rects, collisionRect }: Parameters<CollisionDetection>[0],
  valid: (id: string) => boolean,
) {
  const home = rects.get(heading.key);
  if (!home) return heading.key;
  const start = items.indexOf(heading);
  let end = start + 1;
  let height = home.height;
  for (let item = items[end]; item?.kind === "thread" && item.group === heading.group;) {
    height = Math.max(height, (rects.get(item.key)?.bottom ?? home.bottom) - home.top);
    item = items[++end];
  }
  const up = collisionRect.top < home.top;
  const edge = collisionRect.top + (up ? 0 : height);
  // The rows whose middle the edge crossed, nearest first.
  const crossed: string[] = [];
  for (let index = up ? start - 1 : end; index >= 0 && index < items.length; index += up ? -1 : 1) {
    const item = items[index]!;
    if (endsSection(item)) break;
    const id = sidebarListItemId(item);
    const rect = rects.get(id);
    if (!rect) continue;
    const middle = rect.top + rect.height / 2;
    if (up ? middle < edge : middle > edge) break;
    crossed.push(id);
  }
  return crossed.findLast(valid) ?? heading.key;
}

export function restrictBelowSidebarLabel(
  { transform, draggingNodeRect }: Parameters<Modifier>[0],
  ceilingTop: number,
) {
  if (!draggingNodeRect) return transform;
  // The ceiling is a point on the list. A folder row's parent is the folder, so the
  // container rect cannot stand in for the list.
  const minimumY = ceilingTop - draggingNodeRect.top;
  return transform.y < minimumY ? { ...transform, y: minimumY } : transform;
}

/** How far a dragged row may travel up. Folders sit above Pins, so the clamp stops at Working or the first folder. */
export function sidebarDragCeilingOffset(input: {
  readonly listTop: number;
  readonly scale: number;
  readonly workingTop: number | null;
  readonly folderTop: number | null;
  readonly pinnedTop: number | null;
  readonly labelHeight: number;
}): number {
  if (input.workingTop !== null) return input.workingTop - input.listTop;
  if (input.folderTop !== null) return input.folderTop - input.listTop;
  if (input.pinnedTop !== null) {
    return input.pinnedTop - input.listTop + input.labelHeight * input.scale;
  }
  return 0;
}

/**
 * Keeps the rows a lifted group heading carries above the end of the scroll content, measured at
 * pickup. Carried rows past it grow the scroll range, and autoscroll then chases them without end.
 */
export function restrictCarriedRowsToScrollContent(
  {
    transform,
    draggingNodeRect,
    scrollableAncestors,
    scrollableAncestorRects,
  }: Parameters<Modifier>[0],
  carried: { height: number; contentHeight: number } | null,
) {
  const scroller = scrollableAncestors[0];
  const bounds = scrollableAncestorRects[0];
  if (!carried || !scroller || !bounds || !draggingNodeRect) return transform;
  // Modifiers see the on-screen offset; dnd-kit adds the scroll delta afterwards.
  const contentBottom = bounds.top + carried.contentHeight - scroller.scrollTop;
  const maximumY = contentBottom - carried.height - draggingNodeRect.bottom;
  return transform.y > maximumY ? { ...transform, y: maximumY } : transform;
}

export function createSidebarCollisionDetection(
  isValidTarget: (id: string) => boolean,
  options: {
    items?: readonly SidebarListItem[];
    activationY?: number | null;
  } = {},
): CollisionDetection {
  const validity = new Map<string, boolean>();
  const { items, activationY } = options;
  const dividerId = sidebarMarkerId("pinned-divider");
  const divider = items?.findIndex((item) => sidebarListItemId(item) === dividerId) ?? -1;
  const workingAt =
    items?.findIndex((item) => item.kind === "marker" && item.marker === "working-header") ?? -1;
  const pinsAt =
    items?.findIndex((item) => item.kind === "marker" && item.marker === "pinned-header") ?? -1;
  // Working sits above Pins, so the inbox window ends at Snoozed or Settled.
  const shelf =
    items?.findIndex(
      workingAt !== -1 && pinsAt !== -1 && workingAt < pinsAt ? isBottomShelfHeader : isShelfHeader,
    ) ?? -1;
  const shelfId = items && shelf >= 0 ? sidebarListItemId(items[shelf]!) : null;
  let previousY = activationY;
  let previousTop: number | undefined;
  let section: "pinned" | "active" | undefined;
  return (args) => {
    const { active, pointerCoordinates: pointer, droppableRects: rects, collisionRect } = args;
    const source = items?.find(
      (
        item,
      ): item is Exclude<
        SidebarListItem,
        { kind: "marker" | "custom-folder" | "custom-folder-thread" }
      > => (item.kind === "thread" || item.kind === "group") && item.key === active.id,
    );
    const boundary = args.droppableContainers
      .find((container) => container.id === dividerId)
      ?.node.current?.querySelector(".sidebar-drag-boundary-label")
      ?.getBoundingClientRect();
    let nearest: string | number | undefined;
    const valid = (id: string) => {
      const known = validity.get(id) ?? isValidTarget(id);
      validity.set(id, known);
      return known;
    };
    const closestId = closestCenter(args)[0]?.id;
    const closestItem =
      closestId === undefined
        ? undefined
        : items?.find((item) => sidebarListItemId(item) === closestId);
    if (
      closestId !== undefined &&
      source?.kind !== "group" &&
      closestItem &&
      (closestItem.kind === "custom-folder" || closestItem.kind === "custom-folder-thread") &&
      closestId !== active.id &&
      valid(String(closestId))
    ) {
      return [{ id: closestId }];
    }
    if (items && source?.kind === "group")
      return [{ id: groupDragOver(items, source, args, valid) }];
    if (items && pointer && boundary && source && divider >= 0) {
      section ??= source.section === "pinned" ? "pinned" : "active";
      // Scroll moves the pointer through the list too. Opening a gap moves only the label.
      const top = rects.get(sidebarMarkerId("pinned-header"))?.top ?? 0;
      const delta = pointer.y - (previousY ?? pointer.y) - (top - (previousTop ?? top));
      previousY = pointer.y;
      previousTop = top;
      if (delta < 0 && pointer.y <= boundary.bottom) section = "pinned";
      else if (delta > 0 && pointer.y >= boundary.top) section = "active";

      const shelfTop =
        shelfId === null
          ? undefined
          : args.droppableContainers
              .find((container) => container.id === shelfId)
              ?.node.current?.getBoundingClientRect().top;
      // The divider itself is a slot on the far side of the source.
      const firstActive = divider + (source.section === "pinned" ? 0 : 1);
      const from = section === "pinned" ? 0 : firstActive;
      const fromShelf = source.section === "settled" || source.section === "snoozed";
      const to = section === "pinned" ? firstActive : shelf + (fromShelf ? 1 : 0);
      if (section === "pinned" || (shelfTop !== undefined && pointer.y < shelfTop)) {
        const y = collisionRect.top + collisionRect.height / 2;
        let distance = Infinity;
        for (let i = from; i < to; i++) {
          const id = sidebarListItemId(items[i]!);
          const rect = rects.get(id);
          if (!rect) continue;
          const next = Math.abs(rect.top + rect.height / 2 - y);
          if (next > distance) break;
          nearest = id;
          distance = next;
        }
      }
    }
    nearest ??= closestCenter(args)[0]?.id;
    if (nearest === undefined) return [];
    if (nearest === active.id || valid(String(nearest))) return [{ id: nearest }];
    // A Working row is not a drop. Staying on the dragged row beats jumping to a far one.
    return [{ id: active.id }];
  };
}

export function sidebarDropTargetId(
  activeId: string,
  collisionId: string | null,
  pointerId: string | null,
  pointerIsFolder: boolean,
): string | null {
  if (
    pointerId !== null &&
    pointerId !== activeId &&
    (collisionId === null || collisionId === activeId || pointerIsFolder)
  ) {
    return pointerId;
  }
  return collisionId === null || collisionId === activeId ? null : collisionId;
}

export function sidebarDropIdUnderPointer(
  point: { x: number; y: number },
  activeId: string,
  accept: (id: string) => boolean,
): string | null {
  const elements = document.elementsFromPoint(point.x, point.y);
  const seen = new Set<Element>();
  for (const element of elements) {
    const row = element.closest<HTMLElement>("[data-thread-item], [data-sidebar-row]");
    if (row === null || seen.has(row)) continue;
    seen.add(row);
    const id = row.dataset.threadItem ?? row.dataset.sidebarRow ?? null;
    if (id === null || id === activeId || !accept(id)) continue;
    return id;
  }
  return null;
}

function isCustomFolderDragItem(item: SidebarListItem): boolean {
  return item.kind === "custom-folder" || item.kind === "custom-folder-thread";
}

export function createSidebarSortingStrategy(
  input: Parameters<typeof createSectionSortingStrategy>[0],
): SortingStrategy {
  if (input.enabled === false) return () => stationary;
  if (input.items.some(isCustomFolderDragItem)) return createFolderAwareSortingStrategy(input);
  return createSectionSortingStrategy(input);
}

function createFolderAwareSortingStrategy(
  input: Parameters<typeof createSectionSortingStrategy>[0],
): SortingStrategy {
  const sectionItems = input.items.filter((item) => !isCustomFolderDragItem(item));
  const sectionStrategy = createSectionSortingStrategy({ ...input, items: sectionItems });
  const sectionIndexByFullIndex: number[] = [];
  let sectionIndex = 0;
  for (const item of input.items) {
    sectionIndexByFullIndex.push(isCustomFolderDragItem(item) ? -1 : sectionIndex++);
  }
  return (args) => {
    const over = input.items[args.overIndex];
    const active = input.items[args.activeIndex];
    if (active?.kind === "custom-folder") {
      const activeRect = args.rects[args.activeIndex];
      const item = input.items[args.index];
      if (
        over?.kind !== "custom-folder" ||
        item?.kind !== "custom-folder" ||
        args.index === args.activeIndex ||
        activeRect === undefined
      ) {
        return stationary;
      }
      const shift = activeRect.height + 1;
      const movingDown = args.activeIndex < args.overIndex;
      if (movingDown && args.index > args.activeIndex && args.index <= args.overIndex) {
        return { ...stationary, y: -shift };
      }
      if (!movingDown && args.index >= args.overIndex && args.index < args.activeIndex) {
        return { ...stationary, y: shift };
      }
      return stationary;
    }
    if (active?.kind === "custom-folder-thread") {
      const activeRect = args.rects[args.activeIndex];
      const item = input.items[args.index];
      const sameFolder =
        (over?.kind === "custom-folder-thread" || over?.kind === "custom-folder") &&
        over.folderId === active.folderId;
      if (
        !sameFolder ||
        item?.kind !== "custom-folder-thread" ||
        item.folderId !== active.folderId ||
        args.index === args.activeIndex ||
        activeRect === undefined
      ) {
        return stationary;
      }
      const shift = activeRect.height + 1;
      const movingDown = args.activeIndex < args.overIndex;
      if (movingDown && args.index > args.activeIndex && args.index <= args.overIndex) {
        return { ...stationary, y: -shift };
      }
      if (!movingDown && args.index >= args.overIndex && args.index < args.activeIndex) {
        return { ...stationary, y: shift };
      }
      return stationary;
    }
    if (over === undefined || isCustomFolderDragItem(over) || active?.kind !== "thread") {
      return stationary;
    }
    const index = sectionIndexByFullIndex[args.index] ?? -1;
    const activeIndex = sectionIndexByFullIndex[args.activeIndex] ?? -1;
    const overIndex = sectionIndexByFullIndex[args.overIndex] ?? -1;
    if (index === -1 || activeIndex === -1 || overIndex === -1) return stationary;
    const rects = [];
    for (let cursor = 0; cursor < sectionIndexByFullIndex.length; cursor += 1) {
      if (sectionIndexByFullIndex[cursor] !== -1) rects.push(args.rects[cursor]!);
    }
    return sectionStrategy({ ...args, rects, activeIndex, overIndex, index });
  };
}

function createSectionSortingStrategy(input: {
  items: readonly SidebarListItem[];
  enabled?: boolean;
  settledOrder: readonly string[];
  settledExpanded: boolean;
  settledVisibleCount?: number;
  routeThreadKey?: string | null;
  snoozedThreadCount?: number;
  cardHeight?: number;
  slimHeight?: number;
}): SortingStrategy {
  const { items } = input;
  const indices = new Map(items.map((item, index) => [sidebarListItemId(item), index]));
  let previous: Pick<Layout, "rects" | "activeIndex" | "overIndex"> | undefined;
  let transforms: ReturnType<SortingStrategy>[] = [];

  function project({ rects, activeIndex, overIndex }: Layout) {
    const active = items[activeIndex];
    const over = items[overIndex] ?? active;
    if (
      !active ||
      active.kind === "marker" ||
      active.kind === "custom-folder" ||
      active.kind === "custom-folder-thread" ||
      !over ||
      !rects[0]
    )
      return [];
    const target = resolveSidebarDropTarget(items, active.key, sidebarListItemId(over));
    if (!target) return [];
    // A heading drags its members with it.
    const block: Array<Exclude<Row, { kind: "custom-folder" | "custom-folder-thread" }>> = [active];
    if (active.kind === "group") {
      for (const item of items.slice(activeIndex + 1)) {
        if (item.kind !== "thread" || item.group !== active.group) break;
        block.push(item);
      }
    }
    const groups: Record<
      SidebarSection,
      Array<Exclude<Row, { kind: "custom-folder" | "custom-folder-thread" }>>
    > = {
      pinned: [],
      active: [],
      working: [],
      snoozed: [],
      settled: [],
    };
    let cardHeight = input.cardHeight;
    let slimHeight = input.slimHeight;
    let headerScale: number | undefined;
    for (const [index, item] of items.entries()) {
      if (item.kind === "marker") {
        if (isShelfHeader(item)) {
          const height = rects[index]?.height;
          if (height) headerScale ??= height / 32;
        }
        continue;
      }
      if (item.kind === "custom-folder" || item.kind === "custom-folder-thread") continue;
      if (item.kind === "thread" && item.hidden) continue;
      // Rows under a group heading have their own height.
      if (item.kind === "thread" && item.group === undefined) {
        if (item.section === "pinned" || item.section === "active" || item.section === "working")
          cardHeight ??= rects[index]?.height;
        else slimHeight ??= rects[index]?.height;
      }
      // A heading whose last listed member is leaving has no row after the drop.
      const emptied =
        item.kind === "group" &&
        active.kind === "thread" &&
        active.group === item.group &&
        active.section === item.section &&
        target.group !== item.group &&
        !items.some(
          (other) =>
            other.kind === "thread" &&
            other !== active &&
            other.group === item.group &&
            other.section === item.section,
        );
      if (!block.includes(item) && !emptied) groups[item.section].push(item);
    }
    const scale =
      slimHeight !== undefined ? slimHeight / 36 : (headerScale ?? (cardHeight ?? 82) / 82);
    cardHeight ??= 82 * scale;
    slimHeight ??= 36 * scale;
    const group = groups[target.section];
    const order = target.section === "settled" ? input.settledOrder : target.rows;
    const ranks = new Map(order.map((key, index) => [key, index]));
    const rank = ranks.get(active.key) ?? Number.POSITIVE_INFINITY;
    // The settled order has no headings. There, a thread that sorts first in a group goes above it.
    let index = group.findIndex(
      (item) =>
        (ranks.get(item.key) ?? (item.kind === "group" ? -1 : Number.POSITIVE_INFINITY)) > rank,
    );
    const heading = group[index - 1];
    if (target.section === "settled" && heading?.kind === "group" && heading.group !== target.group)
      index -= 1;
    group.splice(
      index < 0 ? group.length : index,
      0,
      ...block.flatMap((item) =>
        item.kind === "thread" && item.hidden ? [] : [{ ...item, section: target.section }],
      ),
    );
    const settledOrder = (
      input.settledOrder.length > 0 ? input.settledOrder : groups.settled.map((item) => item.key)
    ).filter((key) => key !== active.key || target.section === "settled");
    const visible = input.settledExpanded
      ? settledOrder.slice(0, input.settledVisibleCount ?? settledOrder.length)
      : [];
    const routeKey = input.routeThreadKey;
    if (routeKey && settledOrder.includes(routeKey) && !visible.includes(routeKey)) {
      visible.push(routeKey);
    }
    // The settled order names threads only, so a shelf with group headings keeps its rows as listed.
    if (!groups.settled.some((item) => item.kind === "group")) {
      groups.settled = visible.map((key) => ({ kind: "thread", key, section: "settled" }));
    }
    const projected: SidebarListItem[] = [];
    const marker = (name: SidebarListMarker) => projected.push({ kind: "marker", marker: name });
    const section = (name: "active" | "settled") => {
      if (groups[name].length > 0) projected.push(...groups[name]);
      else marker(`${name}-placeholder`);
    };
    if (items.some((item) => item.kind === "marker" && item.marker === "working-header")) {
      marker("working-header");
      projected.push(...groups.working);
    }
    marker("pinned-header");
    projected.push(...groups.pinned);
    marker("pinned-divider");
    section("active");
    if (
      groups.snoozed.length > 0 ||
      ((active.section !== "snoozed" || (input.snoozedThreadCount ?? 0) > 1) &&
        items.some((item) => item.kind === "marker" && item.marker === "snoozed-header"))
    ) {
      marker("snoozed-header");
      projected.push(...groups.snoozed);
    }
    marker("settled-header");
    section("settled");
    const heights = projected.map((item) => {
      const index = indices.get(sidebarListItemId(item));
      const rect = index === undefined ? undefined : rects[index];
      const fallback =
        item.kind === "thread" &&
        item.group === undefined &&
        (item.section === "pinned" || item.section === "active" || item.section === "working")
          ? cardHeight
          : slimHeight;
      const moved =
        item.kind === "thread" && item.key === active.key && active.section !== item.section;
      if (
        item.kind === "marker" &&
        (item.marker === "pinned-header" || item.marker === "pinned-divider")
      ) {
        // Each boundary cancels the list's 1px gap with a negative margin.
        return (rect?.height ?? 0) - 1;
      }
      // A group drag shows no drop hints, so its placeholders keep their empty height.
      return item.kind === "marker" && item.marker.endsWith("placeholder")
        ? active.kind === "group"
          ? (rect?.height ?? 0)
          : slimHeight
        : moved
          ? fallback
          : (rect?.height ?? fallback);
    });
    const firstShelf = items.findIndex(isBottomShelfHeader);
    const shelfRect = rects[firstShelf];
    // Collapsed group members mount no row, so their rects are holes.
    const beforeShelf = rects.slice(0, firstShelf).findLast(Boolean);
    const lastRect = rects.findLast(Boolean);
    let shelfSpace =
      shelfRect && beforeShelf && lastRect && shelfRect.top > beforeShelf.bottom + 1
        ? Math.max(
            0,
            lastRect.bottom - rects[0].top - heights.reduce((sum, height) => sum + height + 1, -1),
          )
        : 0;
    const result = items.map(() => hidden);
    let top = rects[0].top;
    for (const [projectedIndex, item] of projected.entries()) {
      if (isBottomShelfHeader(item)) {
        top += shelfSpace;
        shelfSpace = 0;
      }
      const index = indices.get(sidebarListItemId(item));
      const rect = index === undefined ? undefined : rects[index];
      if (index !== undefined && rect) result[index] = offsetBy(top - rect.top);
      top += heights[projectedIndex]! + 1;
    }
    result[activeIndex] = stationary;
    return result;
  }

  return (args) => {
    const activeItem = items[args.activeIndex];
    if (activeItem?.kind === "thread" && activeItem.section === "working") return stationary;
    if (
      previous?.rects !== args.rects ||
      previous.activeIndex !== args.activeIndex ||
      previous.overIndex !== args.overIndex
    ) {
      previous = args;
      transforms = project(args);
    }
    return transforms[args.index] ?? stationary;
  };
}
