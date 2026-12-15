/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Stay in Space: moving tabs or a folder you aren't viewing to another space
// keeps you in the current one. Moving the tab you're viewing still takes
// you along, and it stays the tab in view.
//
// The mod wraps two of Zen's own functions in each browser window:
// gZenWorkspaces.changeTabWorkspace (the tab menu's "Move Tab") and
// gZenFolders.changeFolderToSpace, only when called from the folder menu's
// "Change Space". Anything it doesn't recognise is passed to Zen unchanged.
//
// It also lets you select tabs without viewing them ("picks", see
// installPicks below): Ctrl+click (Cmd+click on macOS), Shift+click or the
// tab menu's "Select Tab". Right-clicking a selected tab opens a menu that
// acts on all of them, such as moving them to another space.

const STATE = Symbol.for("zen-stay-in-space");
const NATIVE_PREF = "zen.workspaces.stay-when-moving-background-tabs";
// Tests check this to be sure they run the code they were written for.
const BUILD = "2.0.0-picks.34";

/**
 * Whether moving these tabs to another space should switch to it too: only
 * when they take the viewed tab with them. The viewed tab goes with them when
 * one of them is the selected tab or the tab its Glance belongs to, or shares
 * a split view with it. Essentials never move, so they never count.
 */
export function shouldFollow(win, tabs) {
  const { gBrowser, gZenGlanceManager } = win;
  const parentOf = tab => gZenGlanceManager.getTabOrGlanceParent(tab);
  const selected = parentOf(gBrowser.selectedTab);
  return tabs.some(
    tab =>
      !tab.hasAttribute("zen-essential") &&
      (parentOf(tab) === selected ||
        (tab.group?.hasAttribute("split-view-group") &&
          tab.group.tabs.includes(selected)))
  );
}

/**
 * Moves the tabs to the space and switches to it, as Zen's own "Move Tab"
 * does, except that the tab in view stays in view. Zen shows the last of the
 * moved tabs instead, which is another tab when several move together.
 */
async function moveAndFollow(win, tabs, workspaceID, onMoved = () => {}) {
  const { gBrowser, gZenWorkspaces, gZenGlanceManager } = win;
  const parentOf = tab => gZenGlanceManager.getTabOrGlanceParent(tab);
  const viewed = parentOf(gBrowser.selectedTab);
  // Zen's own move ends the selection by showing another tab. Staying on
  // the same tab would leave the moved tabs selected, so end it here too.
  if (gBrowser.multiSelectedTabsCount > 0) {
    gBrowser.clearMultiSelectedTabs();
  }
  // Zen reverses this list in place for some layouts, so give it a copy.
  gZenWorkspaces.moveTabsToWorkspace([...tabs], workspaceID);
  onMoved();
  gZenWorkspaces.lastSelectedWorkspaceTabs[workspaceID] =
    viewed.getAttribute("zen-workspace-id") === workspaceID
      ? viewed
      : parentOf(tabs[tabs.length - 1]);
  await gZenWorkspaces.changeWorkspace(
    gZenWorkspaces.getWorkspaces().find(space => space.uuid === workspaceID)
  );
}

/**
 * Firefox marks one tab for the keyboard. With the tab in view in another
 * space, as after a move that stays in this space, nothing in this space is
 * selected, and while a tab is still marked Firefox then fails on every
 * click on a tab, which no longer views it. The mark is taken off then, and
 * also when it's left on a tab of another space.
 */
function clearStrayKeyboardFocus(tabContainer) {
  const marked = tabContainer.ariaFocusedItem;
  if (
    marked &&
    (!tabContainer.selectedItem ||
      !tabContainer.ariaFocusableItems?.includes(marked))
  ) {
    marked.classList.remove("tablist-keyboard-focus");
    marked.removeAttribute("id");
  }
}

/**
 * Zen renames a tab or folder with an editor in place of its name. In the
 * Library, which shows them as copies, two things go wrong:
 * - Renaming a folder there (Rename Folder, or New Folder) edits it in the
 *   sidebar, behind the Library, so nothing seems to happen. The editor is
 *   moved to the folder's copy, and the name goes to the folder itself.
 * - A card is rebuilt when a tab in its space changes, and an editor in it
 *   goes too, without the Enter, Esc or click elsewhere that ends it. Zen
 *   then waits on it, and no rename works again until a restart. So any
 *   editor that goes is ended; on a folder's copy it opens again on the new
 *   copy, with what was typed.
 * A copy has its original's id with "-copy" added.
 */
function installRenames(win) {
  const { document } = win;
  const library = () => document.querySelector("zen-library");
  const libraryOpen = () => !!library()?.hasAttribute("open");
  const isCopy = element => !!element?.closest("[zen-library-copy]");
  const copyOf = folder => {
    const copy = document.getElementById(`${folder.id}-copy`);
    return library()?.contains(copy) ? copy : null;
  };
  const originalOf = copy =>
    copy.id.endsWith("-copy")
      ? document.getElementById(copy.id.slice(0, -"-copy".length))
      : null;
  // Zen's editor ends without renaming when it loses focus, as on a click
  // elsewhere (an Esc would reach the Library too, which closes on it).
  const end = input => {
    if (document.activeElement === input) {
      input.blur();
    } else {
      input.dispatchEvent(new win.FocusEvent("blur"));
    }
  };
  const editCopy = (folder, typed) => {
    const label = copyOf(folder)?.labelElement;
    if (!label || !libraryOpen()) {
      return;
    }
    win.gZenTabRenamer?.start({ target: label, explicit: true });
    const input = document.getElementById("tab-label-input");
    if (input?.previousSibling === label && typed !== null) {
      input.value = typed;
    }
  };

  let observer = null;
  const watch = (input, folder) => {
    observer?.disconnect();
    observer = new win.MutationObserver(() => {
      if (input.isConnected) {
        return;
      }
      observer.disconnect();
      observer = null;
      // Enter, Esc and a click elsewhere end the editing before it goes.
      if (
        !document.documentElement.hasAttribute("zen-renaming-tab") ||
        document.getElementById("tab-label-input")
      ) {
        return;
      }
      end(input);
      if (folder?.isConnected) {
        editCopy(folder, input.value);
      }
    });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
  };

  // Every rename starts here: a double-click, Rename Folder, New Folder.
  const renamer = win.gZenTabRenamer;
  if (!renamer || Object.hasOwn(renamer, "start")) {
    return () => {};
  }
  const zenStart = renamer.start;
  const start = function (...args) {
    const result = zenStart.apply(this, args);
    const input = document.getElementById("tab-label-input");
    if (input && document.documentElement.hasAttribute("zen-renaming-tab")) {
      started(input);
    }
    return result;
  };
  const started = input => {
    const label = input.previousSibling;
    const folder = label?.classList?.contains("tab-group-label")
      ? label.closest("zen-folder")
      : null;
    if (folder && !isCopy(folder) && libraryOpen()) {
      // Once the Library shows the folder (a new one, after this).
      win.setTimeout(() => {
        if (input.isConnected && copyOf(folder)) {
          const typed =
            input.value === input._originalValue ? null : input.value;
          end(input);
          editCopy(folder, typed);
        }
      }, 0);
    }
    const original = folder && isCopy(folder) ? originalOf(folder) : null;
    if (original?.isZenFolder) {
      label.onRenameFinished = name =>
        original.labelElement.onRenameFinished(name);
    }
    watch(input, original);
  };
  renamer.start = start;
  return () => {
    if (renamer.start === start) {
      delete renamer.start;
    }
    observer?.disconnect();
  };
}

/** Zen's own version of this feature, if this Zen has it. */
function hasNativeSupport(win) {
  return (
    typeof win.gZenWorkspaces.shouldFollowMovedTabs === "function" &&
    win.Services.prefs.getPrefType(NATIVE_PREF) === win.Services.prefs.PREF_BOOL
  );
}

function canWrap(win) {
  const { gZenWorkspaces, gZenFolders, gZenGlanceManager, gBrowser } = win;
  return (
    typeof gZenWorkspaces?.changeTabWorkspace === "function" &&
    typeof gZenWorkspaces.moveTabsToWorkspace === "function" &&
    typeof gZenWorkspaces.updateTabsContainers === "function" &&
    typeof gZenWorkspaces.workspaceElement === "function" &&
    typeof gZenWorkspaces.getWorkspaces === "function" &&
    typeof gZenWorkspaces.changeWorkspace === "function" &&
    typeof gZenWorkspaces.lastSelectedWorkspaceTabs === "object" &&
    typeof gZenFolders?.changeFolderToSpace === "function" &&
    typeof gZenGlanceManager?.getTabOrGlanceParent === "function" &&
    typeof gBrowser?.zenHandleTabMove === "function" &&
    typeof gBrowser.clearMultiSelectedTabs === "function" &&
    typeof gBrowser.isTab === "function" &&
    typeof gBrowser.isTabGroup === "function" &&
    typeof gBrowser.TabStateFlusher?.flush === "function" &&
    !!win.TabContextMenu &&
    !!win.document.getElementById("context_zenChangeFolderSpace")
  );
}

/**
 * Installs the mod in a browser window and returns a function that removes
 * it again. Installing twice is harmless.
 */
export function install(win) {
  if (win[STATE]) {
    return win[STATE].uninstall;
  }
  try {
    const uninstall = installAll(win);
    delete win[PICKS_UNINSTALL];
    delete win[COMMON_UNINSTALL];
    return uninstall;
  } catch (error) {
    // Don't leave half of the mod behind.
    win[STATE]?.uninstall?.();
    delete win[STATE];
    win[COMMON_UNINSTALL]?.();
    delete win[COMMON_UNINSTALL];
    win[PICKS_UNINSTALL]?.();
    delete win[PICKS_UNINSTALL];
    throw error;
  }
}

function installAll(win) {
  const { gZenWorkspaces, gZenFolders, gBrowser, document } = win;

  // Picks work on their own, so they come first and on every path below.
  // Sine keeps one unload function per window, so each path returns one
  // function that removes everything. They're on unless turned off in the
  // mod's settings, which takes effect at once; off, the mod works as its
  // first version did, and Ctrl+click is Firefox's own selection again.
  const noPicks = () => {};
  let uninstallPicks = noPicks;
  const startPicks = () => {
    if (uninstallPicks !== noPicks) {
      return;
    }
    try {
      uninstallPicks = installPicks(win);
    } catch (error) {
      console.error("Stay in Space couldn't add tab selection:", error);
    }
    win[PICKS_UNINSTALL] = uninstallPicks;
  };
  const stopPicks = () => {
    const stop = uninstallPicks;
    uninstallPicks = noPicks;
    stop();
    delete win[PICKS_UNINSTALL];
  };
  const picksWanted = () =>
    win.Services.prefs.getBoolPref(MULTISELECT_PREF, true);
  const picksPrefObserver = {
    observe() {
      if (picksWanted()) {
        startPicks();
      } else {
        stopPicks();
      }
    },
  };
  if (picksWanted()) {
    startPicks();
  }
  win.Services.prefs.addObserver(MULTISELECT_PREF, picksPrefObserver);
  // Checked on every press, before Firefox's own handling, as a move can
  // finish after its own events and Zen's moves can do the same.
  const onPressClearStrayFocus = () =>
    clearStrayKeyboardFocus(gBrowser.tabContainer);
  win.addEventListener("mousedown", onPressClearStrayFocus, true);
  const uninstallRenames = installRenames(win);
  // Everything above goes on every path below.
  let commonRemoved = false;
  const removeCommon = () => {
    if (commonRemoved) {
      return;
    }
    commonRemoved = true;
    uninstallRenames();
    win.removeEventListener("mousedown", onPressClearStrayFocus, true);
    win.Services.prefs.removeObserver(MULTISELECT_PREF, picksPrefObserver);
    stopPicks();
  };
  // Until installing has finished: install() removes it all if a step fails.
  win[COMMON_UNINSTALL] = removeCommon;
  const pickedTabs = () => uninstallPicks.pickedTabs?.() ?? [];

  // If Zen has this built in, turn it on for as long as the mod is enabled.
  // Only the default value changes, so nothing is written to the profile.
  // The value is shared by all windows, so the last window to remove the mod
  // puts back the value the first one found.
  if (hasNativeSupport(win)) {
    const defaults = win.Services.prefs.getDefaultBranch("");
    const otherWindows = () =>
      [...win.Services.wm.getEnumerator("navigator:browser")].filter(
        other => other !== win && other[STATE]?.nativeDefault !== undefined
      );
    const nativeDefault =
      otherWindows()[0]?.[STATE].nativeDefault ??
      defaults.getBoolPref(NATIVE_PREF);
    defaults.setBoolPref(NATIVE_PREF, true);
    const uninstall = () => {
      removeCommon();
      delete win[STATE];
      if (!otherWindows().length) {
        defaults.setBoolPref(NATIVE_PREF, nativeDefault);
      }
    };
    win[STATE] = {
      uninstall,
      nativeDefault,
      build: BUILD,
      pickedTabs,
    };
    return uninstall;
  }

  const onlyPicks = () => {
    console.warn(
      "Stay in Space: moving tabs isn't supported in this version of Zen, so it moves as Zen does."
    );
    const uninstall = () => {
      removeCommon();
      delete win[STATE];
    };
    win[STATE] = {
      uninstall,
      build: BUILD,
      pickedTabs,
    };
    return uninstall;
  };

  if (!canWrap(win)) {
    return onlyPicks();
  }

  // Tabs: "Move to space" in the tab context menu.
  const originalChangeTabWorkspace = gZenWorkspaces.changeTabWorkspace;
  const changeTabWorkspace = async function (workspaceID) {
    let tabs;
    let follow = true;
    try {
      const { contextTab } = win.TabContextMenu;
      tabs = contextTab.multiselected ? gBrowser.selectedTabs : [contextTab];
      follow = shouldFollow(win, tabs);
    } catch (error) {
      console.error("Stay in Space:", error);
    }
    if (follow) {
      if (!tabs) {
        return originalChangeTabWorkspace.call(this, workspaceID);
      }
      document.getElementById("tabContextMenu").hidePopup();
      return moveAndFollow(win, tabs, workspaceID);
    }
    document.getElementById("tabContextMenu").hidePopup();
    this.moveTabsToWorkspace(tabs, workspaceID);
    // The moved tabs are out of view now, so drop the multiselection.
    if (workspaceID !== this.activeWorkspace) {
      gBrowser.clearMultiSelectedTabs();
    }
    this.updateTabsContainers();
    return undefined;
  };

  // Folders: "Change space" in the folder context menu. Zen's space sync calls
  // changeFolderToSpace with the same arguments as the menu does, so the menu
  // marks its own moves: the mark is set as the command starts on its way to
  // the menu item, and cleared once it has passed it.
  const folderSpacesPopup = document
    .getElementById("context_zenChangeFolderSpace")
    ?.querySelector("menupopup");
  if (!folderSpacesPopup) {
    return onlyPicks();
  }
  let movingFromMenu = false;
  const onFolderMenuCommand = () => (movingFromMenu = true);
  const afterFolderMenuCommand = () => (movingFromMenu = false);
  folderSpacesPopup.addEventListener("command", onFolderMenuCommand, true);
  folderSpacesPopup.addEventListener("command", afterFolderMenuCommand);

  // The Library shows a card per space, made of copies of the real tabs and
  // folders. Zen rebuilds only the card a moved folder lands in.
  const librarySection = () =>
    document.querySelector("zen-library-spaces-section");
  const libraryOpen = () =>
    !!document.querySelector("zen-library")?.hasAttribute("open");
  const refreshLibrary = () => librarySection()?.refreshStripsNow?.();

  // Moves a folder to another space without going there. `place` is "first"
  // or "end" of the space's pinned tabs, where folders live, or an item
  // there to go before.
  const moveFolderToSpace = (folder, workspaceId, place) => {
    const from = folder.getAttribute("zen-workspace-id");
    const pinnedTabsContainer =
      gZenWorkspaces.workspaceElement(workspaceId).pinnedTabsContainer;
    const firstItem = [...pinnedTabsContainer.children].find(
      item => gBrowser.isTab(item) || gBrowser.isTabGroup(item)
    );
    const start = pinnedTabsContainer.querySelector(
      ":scope > .space-fake-collapsible-start"
    );
    const anchor =
      place === "first"
        ? (firstItem ?? start?.nextSibling ?? pinnedTabsContainer.lastChild)
        : place?.parentNode === pinnedTabsContainer
          ? place
          : pinnedTabsContainer.lastChild;
    const { lastSelectedWorkspaceTabs } = gZenWorkspaces;
    gBrowser.zenHandleTabMove(folder, () => {
      pinnedTabsContainer.insertBefore(folder, anchor);
      for (const tab of folder.tabs) {
        // This sets the space for the folder and any subfolder in it.
        tab.setAttribute("zen-workspace-id", workspaceId);
        tab.group.setAttribute("zen-workspace-id", workspaceId);
        gBrowser.TabStateFlusher.flush(tab.linkedBrowser);
        // The space it left mustn't go back to a tab that isn't there.
        if (lastSelectedWorkspaceTabs[from] === tab) {
          delete lastSelectedWorkspaceTabs[from];
        }
      }
      folder.dispatchEvent(
        new win.CustomEvent("ZenFolderChangedWorkspace", { bubbles: true })
      );
    });
    // The move doesn't change the first tab's index, so Zen doesn't tell
    // other windows about it. Tell them here.
    folder.dispatchEvent(
      new win.CustomEvent("TabGroupMoved", { bubbles: true })
    );
    gBrowser.clearMultiSelectedTabs();
    gZenWorkspaces.updateTabsContainers();
    refreshLibrary();
  };

  const originalChangeFolderToSpace = gZenFolders.changeFolderToSpace;
  const changeFolderToSpace = function (folder, workspaceId, options = {}) {
    const fromMenu = movingFromMenu;
    movingFromMenu = false;
    let stay = false;
    try {
      // From the Library nothing switches space, as with its tab moves.
      stay =
        fromMenu &&
        !options.hasDndSwitch &&
        folder.getAttribute("zen-workspace-id") != workspaceId &&
        (libraryOpen() || !shouldFollow(win, folder.tabs));
    } catch (error) {
      console.error("Stay in Space:", error);
    }
    if (!stay) {
      return originalChangeFolderToSpace.call(
        this,
        folder,
        workspaceId,
        options
      );
    }
    moveFolderToSpace(folder, workspaceId, "first");
    return undefined;
  };

  // "Change Space" offers every space but the folder's own. Zen on Linux
  // always disables the space in view instead, so a folder elsewhere can't
  // come to it. This runs after Zen has filled the menu.
  const folderActions = document.getElementById("zenFolderActions");
  // Also when the submenu opens, in case Zen fills it again then.
  const onFolderActionsShowing = event => {
    const trigger = folderActions.triggerNode ?? event.explicitOriginalTarget;
    const folder = trigger?.closest?.("zen-folder");
    const own = folder?.getAttribute("zen-workspace-id");
    if (!own) {
      return;
    }
    for (const spaceItem of folderSpacesPopup.children) {
      const id = spaceItem.getAttribute("zen-workspace-id");
      if (id) {
        spaceItem.removeAttribute("checked");
        spaceItem.removeAttribute("type");
        spaceItem.toggleAttribute("disabled", id === own);
      }
    }
  };

  // Dragging a folder in the Library to another space's card moves it there,
  // to where it's dropped among the pinned tabs. Zen's Library drags only
  // tabs, so the mod starts and drops these drags itself.
  let draggedFolder = null;
  const tabDrag = () => gBrowser.tabContainer.tabDragAndDrop;
  // The folder this drag carries, if it's the mod's own folder drag: a lost
  // dragend mustn't make a later drag look like one.
  const folderDragOf = event =>
    draggedFolder &&
    event.dataTransfer?.mozGetDataAt("application/x-moz-tabbrowser-tab", 0) ===
      draggedFolder.labelElement
      ? draggedFolder
      : null;
  const folderDropAt = event => {
    const strip = event.target?.closest?.(".zen-library-space-tabs");
    const uuid = strip?.closest(".zen-library-space")?.dataset.uuid;
    if (
      !uuid ||
      uuid === draggedFolder.getAttribute("zen-workspace-id") ||
      gZenWorkspaces.isSpaceLocked?.(uuid)
    ) {
      return null;
    }
    const top = strip.getBoundingClientRect().top - strip.scrollTop;
    const pinned = strip.querySelector(".zen-workspace-pinned-tabs-section");
    const rows = [...(pinned?.children ?? [])].filter(
      row =>
        ["tab", "zen-folder", "tab-group", "tab-split-view-wrapper"].includes(
          row.localName
        ) && row.getBoundingClientRect().height > 0
    );
    for (const row of rows) {
      const box =
        row.localName === "zen-folder"
          ? (row.querySelector(":scope > .tab-group-label-container") ?? row)
          : row;
      const rect = box.getBoundingClientRect();
      if (event.clientY < rect.top + rect.height / 2) {
        return {
          uuid,
          strip,
          before: librarySection()?.realElementFor?.(row) ?? null,
          offset: rect.top - top,
        };
      }
    }
    const last = rows.at(-1)?.getBoundingClientRect();
    return {
      uuid,
      strip,
      before: null,
      offset: last
        ? last.bottom - top
        : (pinned?.getBoundingClientRect().top ?? top) - top,
    };
  };
  const onLibraryDragStart = event => {
    draggedFolder = null;
    const target =
      event.target?.nodeType === win.Node.TEXT_NODE
        ? event.target.parentElement
        : event.target;
    const label = target?.closest?.(
      ".zen-library-space-tabs .tab-group-label-container"
    );
    const copy = label?.parentElement;
    const folder = copy && librarySection()?.realElementFor?.(copy);
    // Only a real folder: not a copy, nor the image of one a drag left.
    if (
      !folder?.isZenFolder ||
      !folder.labelElement ||
      !gBrowser.tabContainer.contains(folder)
    ) {
      return;
    }
    event.stopPropagation();
    tabDrag().startTabDrag(event, folder.labelElement, {
      fromTabList: true,
      dragImageSource: copy,
      armLanding: false,
    });
    draggedFolder = folder;
    // The copy can be rebuilt mid-drag, so the window listens too.
    copy.addEventListener("dragend", onFolderDragEnd, { once: true });
  };
  const onLibraryDragOver = event => {
    if (!folderDragOf(event)) {
      return;
    }
    const at = folderDropAt(event);
    if (!at) {
      tabDrag().clearDragOverVisuals();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    const inset = 14;
    tabDrag()._placeDropIndicator?.({
      parent: at.strip,
      left: inset,
      width: at.strip.getBoundingClientRect().width - 2 * inset,
      top: at.offset,
    });
  };
  const onLibraryDrop = event => {
    if (!folderDragOf(event)) {
      return;
    }
    const at = folderDropAt(event);
    if (!at) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const folder = draggedFolder;
    tabDrag().clearDragOverVisuals();
    try {
      moveFolderToSpace(folder, at.uuid, at.before ?? "end");
    } catch (error) {
      console.error("Stay in Space:", error);
    }
  };
  // A folder dragged from the Library is dropped only on its cards: the
  // sidebar would place it as one of its own drags.
  const onFolderDragElsewhere = event => {
    const target = event.target;
    if (
      folderDragOf(event) &&
      !(target instanceof win.Node && libraryElement?.contains(target))
    ) {
      event.stopPropagation();
    }
  };
  // As Zen's Library does for its own drags: the drag began on a copy, out of
  // the tab strip's sight, so the strip is told it ended. A dragend the strip
  // sees itself, on the folder's real label, it handles itself.
  const onFolderDragEnd = event => {
    if (!draggedFolder) {
      return;
    }
    // Another drag's end (a lost dragend left the folder set) isn't ours.
    const ours = folderDragOf(event);
    draggedFolder = null;
    if (!ours) {
      return;
    }
    const target = event.target;
    if (
      !(target instanceof win.Node) ||
      !gBrowser.tabContainer.contains(target)
    ) {
      try {
        tabDrag().handle_dragend(event);
      } catch (error) {
        console.error("Stay in Space:", error);
      }
    }
    tabDrag().clearDragOverVisuals();
    refreshLibrary();
  };
  const libraryElement = document.querySelector("zen-library");

  // Zen's own methods live on the classes' prototypes, so deleting ours
  // restores them. Don't install if that ever stops being true.
  if (
    Object.hasOwn(gZenWorkspaces, "changeTabWorkspace") ||
    Object.hasOwn(gZenFolders, "changeFolderToSpace")
  ) {
    folderSpacesPopup.removeEventListener("command", onFolderMenuCommand, true);
    folderSpacesPopup.removeEventListener("command", afterFolderMenuCommand);
    return onlyPicks();
  }
  gZenWorkspaces.changeTabWorkspace = changeTabWorkspace;
  gZenFolders.changeFolderToSpace = changeFolderToSpace;
  folderActions?.addEventListener("popupshowing", onFolderActionsShowing);
  libraryElement?.addEventListener("dragstart", onLibraryDragStart, true);
  libraryElement?.addEventListener("dragover", onLibraryDragOver, true);
  libraryElement?.addEventListener("drop", onLibraryDrop, true);
  win.addEventListener("dragend", onFolderDragEnd, true);
  win.addEventListener("dragover", onFolderDragElsewhere, true);
  win.addEventListener("drop", onFolderDragElsewhere, true);

  const uninstall = () => {
    removeCommon();
    folderSpacesPopup.removeEventListener("command", onFolderMenuCommand, true);
    folderSpacesPopup.removeEventListener("command", afterFolderMenuCommand);
    if (gZenWorkspaces.changeTabWorkspace === changeTabWorkspace) {
      delete gZenWorkspaces.changeTabWorkspace;
    }
    if (gZenFolders.changeFolderToSpace === changeFolderToSpace) {
      delete gZenFolders.changeFolderToSpace;
    }
    folderActions?.removeEventListener("popupshowing", onFolderActionsShowing);
    libraryElement?.removeEventListener("dragstart", onLibraryDragStart, true);
    libraryElement?.removeEventListener("dragover", onLibraryDragOver, true);
    libraryElement?.removeEventListener("drop", onLibraryDrop, true);
    win.removeEventListener("dragend", onFolderDragEnd, true);
    win.removeEventListener("dragover", onFolderDragElsewhere, true);
    win.removeEventListener("drop", onFolderDragElsewhere, true);
    delete win[STATE];
  };
  win[STATE] = {
    uninstall,
    build: BUILD,
    pickedTabs,
  };
  return uninstall;
}

// ---------------------------------------------------------------------------
// Picks: selecting tabs without viewing them.
//
// Firefox's own selection (Ctrl+click) always includes the tab in view, so
// moving a selection always takes you along. Picks are the mod's own
// selection instead: the tab in view is only in it if you pick it. Picked
// tabs get the attribute below; Firefox's selection is never changed, and
// the two never exist at the same time.

const PICKED = "stay-picked";
const PICKS_UNINSTALL = Symbol.for("zen-stay-in-space-picks");
const COMMON_UNINSTALL = Symbol.for("zen-stay-in-space-common");
const MULTISELECT_PREF = "stay-in-space.multiselect";
const CTRL_PICKS_PREF = "stay-in-space.ctrl-click-picks";
// A Sine setting: the hint on the bar when one tab is selected.
const HINT_PREF = "stay-in-space.show-hint";
const MENU_ID = "stay-in-space-picks-menu";
const SELECT_ITEM_ID = "stay-in-space-select-tab";
const BAR_ID = "stay-in-space-picks-bar";
// Zen's Library shows copies of the tabs of every space; this marks a copy.
const LIBRARY_COPY = "zen-library-copy";
const MAX_SPLIT_TABS = 4;
const CHANGE_EVENTS = [
  "TabHide",
  "TabMove",
  "TabAttrModified",
  "TabGroupCollapse",
];

const tabCount = n => (n === 1 ? "Tab" : `${n} Tabs`);
const STRINGS = {
  selectTab: "Select Tab",
  moveTo: n => `Move ${tabCount(n)} to`,
  moveAndGoTo: n => `Move ${tabCount(n)} and Go to`,
  splitView: "Split View",
  splitWithCurrent: "Split with Current Tab",
  // Shown after a disabled item's label: why it's off.
  why: (label, reason) => `${label} (${reason})`,
  notAvailable: "not available here",
  selectAnother: "select another tab",
  notWithEssential: "not with an Essential",
  currentTabElsewhere: "current tab is in another space",
  currentSpaceOnly: "current space only",
  upToSplit: n => `up to ${n} tabs`,
  oneSpaceOnly: "one space only",
  notLiveFolder: "not for live folder tabs",
  newFolder: "New Folder",
  moveToFolder: "Move to Folder",
  pin: n => `Pin ${tabCount(n)}`,
  unpin: n => `Unpin ${tabCount(n)}`,
  unload: n => `Unload ${tabCount(n)}`,
  copyLinks: n => (n === 1 ? "Copy Link" : `Copy ${n} Links`),
  close: n => `Close ${tabCount(n)}`,
  deselectTab: "Deselect Tab",
  clearSelection: "Clear Selection",
  selected: n => `${n} selected`,
  moveToButton: "Move to",
  clearButton: "Clear",
  clearTooltip: "Clear selection (Esc)",
  hint: mod => `${mod}+click to add · Shift+click for a range`,
};

function canPick(win) {
  const { gBrowser, gZenWorkspaces, gZenGlanceManager, gZenViewSplitter } = win;
  return (
    typeof gBrowser?.isTab === "function" &&
    typeof gBrowser.removeTabs === "function" &&
    typeof gBrowser.clearMultiSelectedTabs === "function" &&
    typeof gZenWorkspaces?.moveTabsToWorkspace === "function" &&
    typeof gZenWorkspaces.generateMenuItemForWorkspace === "function" &&
    typeof gZenWorkspaces.getWorkspaces === "function" &&
    typeof gZenWorkspaces.changeWorkspace === "function" &&
    typeof gZenWorkspaces.lastSelectedWorkspaceTabs === "object" &&
    typeof gZenWorkspaces.addChangeListeners === "function" &&
    typeof gZenWorkspaces.removeChangeListeners === "function" &&
    typeof gZenGlanceManager?.getTabOrGlanceParent === "function" &&
    typeof gZenViewSplitter?.splitTabs === "function" &&
    !!win.document.getElementById("tabContextMenu") &&
    !!win.document.getElementById("mainPopupSet")
  );
}

/**
 * Adds picks to a browser window and returns a function that removes them
 * again, leaving nothing behind.
 */
export function installPicks(win) {
  // A Zen that has this built in doesn't need the mod's version.
  if (win.gZenTabPicks) {
    return () => {};
  }
  if (!canPick(win)) {
    console.warn(
      "Stay in Space: selecting tabs isn't supported in this version of Zen."
    );
    return () => {};
  }
  const { gBrowser, gZenWorkspaces, gZenGlanceManager, document, Services } =
    win;
  const parentOf = tab => gZenGlanceManager.getTabOrGlanceParent(tab);
  const viewedTab = () => parentOf(gBrowser.selectedTab);
  const ctrlClickPicks = () =>
    Services.prefs.getBoolPref(CTRL_PICKS_PREF, true);

  /** In pick order; the anchor is where a Shift+click range starts. */
  const picks = new Set();
  let anchor = null;
  // The Esc whose reply from a web page is awaited (see onKeyDown).
  let pendingEsc = null;

  const inThisSpace = tab =>
    tab.getAttribute("zen-workspace-id") === gZenWorkspaces.activeWorkspace;
  // Tabs in a split view move together, so they're picked together.
  const withPartners = tab =>
    tab.group?.hasAttribute("split-view-group") ? [...tab.group.tabs] : [tab];
  // A collapsed folder or pinned section still shows the whole split of the
  // tab in view, but Zen counts only that tab as visible.
  const isShown = tab =>
    !tab.hidden &&
    withPartners(tab).some(each => !each.hidden && each.visible !== false);
  // The Library's Spaces section shows every space as a card of copies of
  // its tabs. A copy stands for its real tab: picks are always real tabs.
  const library = () => document.querySelector("zen-library");
  const librarySection = () =>
    document.querySelector("zen-library-spaces-section");
  const libraryOpen = () => !!library()?.hasAttribute("open");
  // An open menu or panel takes Esc for itself. Gecko marks an open menu's
  // button, not the menu, so the popup's own state is checked.
  const popupOpen = () =>
    [...document.querySelectorAll("menupopup, panel")].some(
      popup => popup.state === "open" || popup.state === "showing"
    );
  const isCopy = element => !!element?.hasAttribute?.(LIBRARY_COPY);
  const copyOf = tab => librarySection()?.copyForTab?.(tab) ?? null;
  // Zen rebuilds only the card of the space a tab moved to, so the card it
  // left would still show it, even one built while the Library was closed.
  // After a move every card is rebuilt; with the Library closed that only
  // empties them, and they're built fresh when it opens.
  const refreshLibrary = () => librarySection()?.refreshStripsNow?.();
  const isPickable = tab =>
    gBrowser.isTab(tab) &&
    !isCopy(tab) &&
    tab.ownerDocument === document &&
    !tab.closing &&
    isShown(tab) &&
    !tab.hasAttribute("zen-essential") &&
    !tab.hasAttribute("zen-empty-tab") &&
    !tab.hasAttribute("zen-glance-tab") &&
    inThisSpace(tab);
  // In the Library, tabs of every space can be picked, except in a locked
  // space, whose card takes no clicks. Picks outside the space in view end
  // when the Library closes.
  const isLibraryPickable = tab => {
    const space = tab?.getAttribute?.("zen-workspace-id");
    return (
      libraryOpen() &&
      !!librarySection() &&
      gBrowser.isTab(tab) &&
      !isCopy(tab) &&
      tab.ownerDocument === document &&
      !tab.closing &&
      !tab.hidden &&
      !tab.hasAttribute("zen-essential") &&
      !tab.hasAttribute("zen-empty-tab") &&
      !tab.hasAttribute("zen-glance-tab") &&
      !!space &&
      !gZenWorkspaces.isSpaceLocked?.(space)
    );
  };
  // The space the sidebar's picks were made in. Zen tells of a space switch
  // only once its animation is over, after a pick in the new space may have
  // been made already.
  let picksSpace = null;
  const canKeep = tab => isPickable(tab) || isLibraryPickable(tab);

  const setPicked = (tab, picked) => {
    pendingEsc = null;
    if (picked && !libraryOpen()) {
      picksSpace = gZenWorkspaces.activeWorkspace;
    }
    if (picked) {
      picks.add(tab);
      tab.setAttribute(PICKED, "true");
    } else {
      picks.delete(tab);
      tab.removeAttribute(PICKED);
    }
    // A copy takes the mark when it's built; this keeps a built one in step.
    copyOf(tab)?.toggleAttribute(PICKED, picked);
  };

  /** Drops picks that closed, left this space or were hidden. */
  const prune = () => {
    for (const tab of [...picks]) {
      if (!tab.isConnected || !canKeep(tab)) {
        setPicked(tab, false);
      }
    }
    if (anchor && (!anchor.isConnected || !canKeep(anchor))) {
      anchor = null;
    }
  };

  /**
   * The picks in the order they appear in the sidebar; from the Library,
   * space by space. Zen's gBrowser.tabs holds only the space in view.
   */
  const pickedTabs = () => {
    prune();
    const all = gZenWorkspaces.allStoredTabs ?? gBrowser.tabs;
    const order = new Map(all.map((tab, index) => [tab, index]));
    const spaces = new Map(
      gZenWorkspaces.getWorkspaces().map((space, index) => [space.uuid, index])
    );
    const spaceOf = tab =>
      spaces.get(tab.getAttribute("zen-workspace-id")) ?? -1;
    const placeOf = tab => order.get(tab) ?? Infinity;
    return [...picks].sort(
      (a, b) => spaceOf(a) - spaceOf(b) || placeOf(a) - placeOf(b)
    );
  };

  const clearPicks = () => {
    pendingEsc = null;
    for (const tab of picks) {
      tab.removeAttribute(PICKED);
    }
    for (const copy of librarySection()?.querySelectorAll(`tab[${PICKED}]`) ??
      []) {
      copy.removeAttribute(PICKED);
    }
    picks.clear();
    anchor = null;
    picksSpace = null;
    updateBar();
  };

  // Picks and Firefox's selection never exist at the same time, except
  // while picks are dragged in the sidebar (see lendPicksToFirefox).
  let draggingInSidebar = false;
  const startPicking = () => {
    if (gBrowser.multiSelectedTabsCount > 0) {
      gBrowser.clearMultiSelectedTabs();
    }
  };
  const onNativeSelection = () => {
    if (
      picks.size &&
      gBrowser.multiSelectedTabsCount > 0 &&
      !draggingInSidebar
    ) {
      clearPicks();
    }
  };

  const togglePick = tab => {
    startPicking();
    const picked = !picks.has(tab);
    for (const each of withPartners(tab)) {
      setPicked(each, picked);
    }
    anchor = picks.size ? tab : null;
    updateBar();
  };

  /** The tabs as shown in the sidebar, for a Shift+click range. */
  const sidebarOrder = () =>
    // Zen's visibleTabs leaves out tabs in collapsed folders and in a
    // collapsed pinned section, except the ones it still shows there, such
    // as the tab in view.
    gBrowser.visibleTabs.filter(
      tab => isPickable(tab) && (tab.checkVisibility?.() ?? true)
    );
  /** The tabs as shown in a Library card: a range stays in one space. */
  const cardOrder = copy => {
    const strip = copy.closest(".zen-library-space-tabs");
    const order = [];
    for (const each of strip?.querySelectorAll("tab") ?? []) {
      const tab = librarySection()?.realElementFor?.(each);
      if (
        tab &&
        parentOf(tab) === tab &&
        !order.includes(tab) &&
        // Zen collapses a folder by squeezing its rows, not hiding them.
        each.getBoundingClientRect().height > 0 &&
        isLibraryPickable(tab)
      ) {
        order.push(tab);
      }
    }
    return order;
  };

  /** Picks every tab from the anchor to this one, as shown. */
  const pickRange = (tab, order) => {
    startPicking();
    prune();
    // A shown split partner may be missing from the order, so a tab is found
    // through its split.
    const indexOf = target =>
      order.findIndex(each => withPartners(target).includes(each));
    const from = anchor ? indexOf(anchor) : -1;
    const to = indexOf(tab);
    if (from < 0 || to < 0) {
      for (const each of withPartners(tab)) {
        setPicked(each, true);
      }
      anchor = tab;
    } else {
      for (const each of order.slice(
        Math.min(from, to),
        Math.max(from, to) + 1
      )) {
        for (const partner of withPartners(each)) {
          setPicked(partner, true);
        }
      }
    }
    updateBar();
  };

  // Clicks. Ctrl/Cmd+click and Shift+click on a tab pick it instead of
  // reaching Firefox, which would view it or select it with the tab in view.
  // Only mousedown and click are stopped: mouseup and drags work as before.
  const tabOf = event => {
    const tab = event.target?.closest?.("tab");
    if (!tab || !gBrowser.isTab(tab)) {
      return null;
    }
    if (isCopy(tab)) {
      const real = librarySection()?.realElementFor?.(tab);
      return real ? parentOf(real) : null;
    }
    return parentOf(tab);
  };
  /** The Library copy an event happened on, if any. */
  const eventCopy = event => {
    const tab = event.target?.closest?.("tab");
    return isCopy(tab) && librarySection()?.contains(tab) ? tab : null;
  };
  const gestureTab = event => {
    if (event.button !== 0 || event.altKey) {
      return null;
    }
    const accel = event.getModifierState("Accel");
    if (!accel && !event.shiftKey) {
      return null;
    }
    // Clicks in a text field, such as renaming a tab, belong to the field,
    // and Ctrl+click on a pinned tab's reset button is Zen's own.
    if (
      event.target.closest?.(
        "input, textarea, [contenteditable], .tab-reset-pin-button"
      )
    ) {
      return null;
    }
    const tab = tabOf(event);
    if (
      !tab ||
      !(eventCopy(event) ? isLibraryPickable(tab) : isPickable(tab))
    ) {
      return null;
    }
    // With the setting off, Ctrl+click is Firefox's until a tab is picked.
    if (!ctrlClickPicks() && !picks.size) {
      return null;
    }
    return tab;
  };
  let pressedTab = null;
  // While there are picks, a Ctrl/Shift+click on a tab that can't be picked
  // (an Essential) does nothing: Firefox would start its own selection on
  // the press, which ends the picks. Its click does nothing with Ctrl or
  // Shift held, so only the press is kept from it.
  const blocksPress = event =>
    picks.size > 0 &&
    event.button === 0 &&
    !event.altKey &&
    (event.getModifierState("Accel") || event.shiftKey) &&
    !event.target.closest?.(
      "input, textarea, [contenteditable], .tab-reset-pin-button"
    ) &&
    gBrowser.isTab(event.target.closest?.("tab"));
  // Firefox keeps the tab in view from taking keyboard focus when it's
  // pressed, so the page keeps it; a press kept from Firefox does the same.
  // Firefox lets go again on mouseup, which isn't stopped.
  const stopPress = event => {
    event.stopPropagation();
    const tab = event.target.closest?.("tab");
    if (tab?.selected) {
      tab.style.MozUserFocus = "ignore";
    }
  };
  const onMouseDown = event => {
    // A sidebar drag whose dragend never came (a drop in another window, say)
    // still lends the picks to Firefox: end it.
    if (draggingInSidebar) {
      endSidebarDrag();
    }
    pressedTab = gestureTab(event);
    if (pressedTab || blocksPress(event)) {
      stopPress(event);
    } else if (
      picks.size &&
      event.button === 0 &&
      (event.getModifierState("Accel") || event.shiftKey) &&
      event.target.closest?.(".tab-reset-pin-button")
    ) {
      // Zen's own Ctrl/Shift+click on this button runs as usual; only
      // Firefox's selection, which would end the picks, is kept out.
      stopPress(event);
    }
  };
  const onClick = event => {
    const tab = pressedTab;
    pressedTab = null;
    if (!tab || gestureTab(event) !== tab) {
      return;
    }
    event.stopPropagation();
    event.preventDefault();
    if (event.shiftKey) {
      const copy = eventCopy(event);
      pickRange(tab, copy ? cardOrder(copy) : sidebarOrder());
    } else {
      togglePick(tab);
    }
  };
  const onDoubleClick = event => {
    if (gestureTab(event)) {
      event.stopPropagation();
      event.preventDefault();
    }
  };

  // Esc clears the picks, unless something else wanted it. With focus in a
  // web page, the page gets Esc first: Firefox sends it back afterwards, and
  // the picks are cleared only if the page didn't cancel it. A page that
  // closes a dialog on Esc without cancelling it gets both. Esc doesn't clear
  // while a page loads or is in fullscreen, where it has a job of its own.
  // A reply only counts for the Esc it answers: same page, same tab in view,
  // and no change to the picks since.
  const onKeyDown = event => {
    const reply = event.isReplyEventFromRemoteContent;
    const pending = pendingEsc;
    if (!reply) {
      pendingEsc = null;
    }
    // The real target, also inside shadow DOM such as the URL bar's.
    const target = event.composedPath?.()[0] ?? event.target;
    const glanceOpen =
      parentOf(gBrowser.selectedTab) !== gBrowser.selectedTab ||
      gZenGlanceManager._animating;
    if (
      event.key !== "Escape" ||
      !picks.size ||
      event.defaultPrevented ||
      event.isComposing ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey ||
      event.metaKey ||
      target?.closest?.("input, textarea, [contenteditable]") ||
      glanceOpen ||
      document.fullscreenElement ||
      gBrowser.selectedTab.hasAttribute("busy") ||
      popupOpen()
    ) {
      return;
    }
    if (target?.localName === "browser") {
      if (!reply) {
        // Firefox may already have asked for the reply for its own use.
        if (target.isRemoteBrowser) {
          if (
            !event.isWaitingReplyFromRemoteContent &&
            typeof event.requestReplyFromRemoteContent === "function"
          ) {
            event.requestReplyFromRemoteContent();
          }
          pendingEsc = { browser: target, tab: gBrowser.selectedTab };
        }
        return;
      }
      pendingEsc = null;
      if (pending?.browser !== target || pending.tab !== gBrowser.selectedTab) {
        return;
      }
    }
    clearPicks();
  };

  // A plain click on the empty space below the tabs clears the picks, as in
  // a file manager. Double-clicking there still opens a new tab.
  const onEmptySpaceClick = event => {
    if (
      picks.size &&
      event.button === 0 &&
      event.detail === 1 &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      !event.altKey &&
      event.target.classList?.contains("zen-workspace-empty-space")
    ) {
      clearPicks();
    }
  };

  // The tab menu. On a picked tab, the mod's own menu replaces Firefox's, so
  // that every item acts on all the picks.
  const menu = document.createXULElement("menupopup");
  menu.id = MENU_ID;
  document.getElementById("mainPopupSet").append(menu);
  let menuTab = null;

  const onContextMenu = event => {
    const tab = tabOf(event);
    if (!tab || !picks.has(tab)) {
      return;
    }
    prune();
    if (!picks.has(tab)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    menuTab = tab;
    fillMenu();
    const source = event.inputSource ?? event.mozInputSource;
    if (
      source === win.MouseEvent.MOZ_SOURCE_KEYBOARD ||
      (!event.screenX && !event.screenY)
    ) {
      // Opened from the keyboard.
      menu.openPopup(eventCopy(event) ?? tab, "after_start");
    } else {
      menu.openPopupAtScreen(event.screenX, event.screenY, true, event);
    }
  };

  const item = (label, command, { disabled = false, action = null } = {}) => {
    const element = document.createXULElement("menuitem");
    element.setAttribute("label", label);
    if (action) {
      element.dataset.action = action;
    }
    if (disabled) {
      element.setAttribute("disabled", "true");
    }
    element.addEventListener("command", () => {
      Promise.resolve()
        .then(command)
        .catch(error => console.error("Stay in Space:", error));
    });
    return element;
  };
  const separator = () => document.createXULElement("menuseparator");

  // The folder a tab is in, also when the tab is in a split view there.
  const folderOf = tab =>
    tab.group?.hasAttribute("split-view-group") ? tab.group.group : tab.group;

  const splitList = tabs => {
    const viewed = viewedTab();
    return tabs.length === 1 && tabs[0] !== viewed ? [viewed, tabs[0]] : tabs;
  };

  /** Fills a popup with the spaces to move the picks to. */
  const fillSpaces = (popup, withHeader) => {
    const tabs = pickedTabs();
    // From the Library nothing switches space, as with its own drag.
    const inLibrary = libraryOpen();
    const follow = !inLibrary && shouldFollow(win, tabs);
    if (withHeader) {
      const header = item(
        (follow ? STRINGS.moveAndGoTo : STRINGS.moveTo)(tabs.length),
        null,
        { disabled: true }
      );
      header.classList.add("stay-in-space-header");
      popup.append(header);
    }
    for (const space of gZenWorkspaces.getWorkspaces()) {
      const spaceItem = gZenWorkspaces.generateMenuItemForWorkspace(
        space,
        /* disableCurrent = */ !inLibrary
      );
      // In the Library the picks may come from several spaces: only a space
      // that already holds them all is left out. Zen on Linux always
      // disables the space in view, so its marks are undone first.
      if (inLibrary) {
        for (const name of ["disabled", "checked", "type"]) {
          spaceItem.removeAttribute(name);
        }
      }
      if (
        inLibrary &&
        tabs.every(tab => tab.getAttribute("zen-workspace-id") === space.uuid)
      ) {
        spaceItem.setAttribute("disabled", "true");
      }
      spaceItem.addEventListener("command", () => {
        movePicks(space.uuid).catch(error =>
          console.error("Stay in Space:", error)
        );
      });
      popup.append(spaceItem);
    }
  };

  const fillMenu = () => {
    menu.replaceChildren();
    const tabs = pickedTabs();
    const n = tabs.length;
    if (gZenWorkspaces.getWorkspaces().length > 1) {
      fillSpaces(menu, true);
      menu.append(separator());
    }

    // A split view is shown, so it's made in the space in view, and so is a
    // pinned tab (Zen pins into that space): both need every tab in it. A
    // folder can be made in any space that holds all the picks.
    const allHere = tabs.every(inThisSpace);
    const folderSpace = spaceOfAll(tabs);
    const split = splitList(tabs);
    const viewed = viewedTab();
    const withViewed = split.length === 2 && split[0] === viewed && n === 1;
    // Why Split View is off, if it is: the first reason that applies.
    const splitOff = !win.gZenViewSplitter.canSplit
      ? STRINGS.notAvailable
      : split.length < 2 || (withViewed && viewed.hasAttribute("zen-empty-tab"))
        ? STRINGS.selectAnother
        : withViewed && viewed.hasAttribute("zen-essential")
          ? STRINGS.notWithEssential
          : withViewed && !inThisSpace(viewed)
            ? STRINGS.currentTabElsewhere
            : !split.every(inThisSpace)
              ? STRINGS.currentSpaceOnly
              : split.length > MAX_SPLIT_TABS
                ? STRINGS.upToSplit(MAX_SPLIT_TABS)
                : null;
    menu.append(
      item(
        splitOff
          ? STRINGS.why(STRINGS.splitView, splitOff)
          : withViewed
            ? STRINGS.splitWithCurrent
            : STRINGS.splitView,
        () => {
          // The picks can change while the menu is open: check again.
          const tabs = splitList(pickedTabs());
          if (
            tabs.length >= 2 &&
            tabs.length <= MAX_SPLIT_TABS &&
            tabs.every(inThisSpace) &&
            !tabs.some(tab => tab.hasAttribute("zen-empty-tab"))
          ) {
            splitPicks(tabs);
          }
        },
        { disabled: !!splitOff, action: "split" }
      )
    );
    if (typeof win.gZenFolders?.createFolder === "function") {
      // As Zen's own: the folders, then New Folder. A folder that already
      // holds every pick isn't offered; one holding some takes the rest.
      // Folders hold tabs of one space, and none takes live folder items.
      const folders = folderSpace
        ? (gBrowser.tabGroups ?? []).filter(
            group =>
              group?.isZenFolder &&
              !group.isLiveFolder &&
              group.getAttribute("zen-workspace-id") === folderSpace &&
              !tabs.every(tab => folderOf(tab) === group)
          )
        : [];
      const folderMenu = document.createXULElement("menu");
      folderMenu.dataset.action = "folder";
      const folderOff = !folderSpace
        ? STRINGS.oneSpaceOnly
        : tabs.some(tab => tab.hasAttribute("zen-live-folder-item-id"))
          ? STRINGS.notLiveFolder
          : null;
      folderMenu.setAttribute(
        "label",
        folderOff
          ? STRINGS.why(STRINGS.moveToFolder, folderOff)
          : STRINGS.moveToFolder
      );
      if (folderOff) {
        folderMenu.setAttribute("disabled", "true");
      }
      const folderPopup = document.createXULElement("menupopup");
      for (const folder of folders) {
        const folderItem = item(folder.label, () => addPicksToFolder(folder));
        if (folder.iconURL) {
          folderItem.setAttribute("image", folder.iconURL);
        }
        folderPopup.append(folderItem);
      }
      if (folders.length) {
        folderPopup.append(separator());
      }
      // A folder can be named "New Folder" too: this item is told apart by its
      // action.
      folderPopup.append(
        item(STRINGS.newFolder, () => folderPicks(), { action: "newfolder" })
      );
      folderMenu.append(folderPopup);
      menu.append(folderMenu);
    }
    menu.append(separator());

    const allPinned = tabs.every(tab => tab.pinned);
    const pinLabel = allPinned ? STRINGS.unpin(n) : STRINGS.pin(n);
    menu.append(
      item(
        allHere ? pinLabel : STRINGS.why(pinLabel, STRINGS.currentSpaceOnly),
        () => pinPicks(!allPinned),
        { disabled: !allHere, action: "pin" }
      )
    );
    if (typeof gBrowser.explicitUnloadTabs === "function") {
      menu.append(
        item(STRINGS.unload(n), () => unloadPicks(), { action: "unload" })
      );
    }
    const copyable = shareableLinks(tabs).links.length;
    menu.append(
      item(STRINGS.copyLinks(copyable || n), () => copyPicks(), {
        disabled: !copyable,
        action: "copy",
      })
    );
    menu.append(
      item(STRINGS.close(n), () => closePicks(), { action: "close" })
    );
    menu.append(separator());
    menu.append(
      item(STRINGS.deselectTab, () => {
        if (menuTab) {
          togglePick(menuTab);
        }
      })
    );
    menu.append(item(STRINGS.clearSelection, clearPicks));
  };

  // "Select Tab" in Firefox's tab menu, for tabs that aren't picked. It's
  // added once Firefox has arranged the menu and removed when it closes:
  // Firefox's arranging fails on items it doesn't know about.
  let selectItem = null;
  const tabContextMenu = document.getElementById("tabContextMenu");
  const onPopupShowing = event => {
    if (event.target !== tabContextMenu) {
      return;
    }
    selectItem?.remove();
    const triggerTab = tabContextMenu.triggerNode?.closest?.("tab");
    const tab =
      triggerTab && gBrowser.isTab(triggerTab) ? parentOf(triggerTab) : null;
    if (!tab || !canKeep(tab)) {
      selectItem = null;
      return;
    }
    selectItem = item(STRINGS.selectTab, () => togglePick(tab));
    selectItem.id = SELECT_ITEM_ID;
    // Next to Firefox's Select All Tabs, which can be in a submenu instead.
    const neighbour = [
      document.getElementById("context_selectAllTabs"),
      document.getElementById("context_tabToolsSeparator"),
    ].find(each => each?.parentNode === tabContextMenu && !each.hidden);
    if (neighbour) {
      neighbour.before(selectItem);
    } else {
      tabContextMenu.prepend(selectItem);
    }
  };
  const onPopupHidden = event => {
    if (event.target === tabContextMenu) {
      selectItem?.remove();
      selectItem = null;
    }
  };

  // Actions. Each acts on the picks still open and pickable (in this space,
  // or in any space from the Library), then clears them, except Copy Links,
  // which changes no tab.
  const movePicks = async workspaceID => {
    const tabs = pickedTabs();
    const inLibrary = libraryOpen();
    if (
      !tabs.length ||
      (!inLibrary && workspaceID === gZenWorkspaces.activeWorkspace)
    ) {
      return;
    }
    // From the Library nothing switches space, as with its own drag.
    const follow = !inLibrary && shouldFollow(win, tabs);
    if (follow) {
      await moveAndFollow(win, tabs, workspaceID, clearPicks);
    } else {
      gZenWorkspaces.moveTabsToWorkspace([...tabs], workspaceID);
      gZenWorkspaces.updateTabsContainers?.();
    }
    clearPicks();
    refreshLibrary();
  };

  // Zen may split copies of some tabs (pinned ones next to unpinned ones), so
  // count split views rather than look at the picks.
  const splitViewCount = () =>
    document.querySelectorAll("tab-group[split-view-group]").length;
  const splitPicks = tabs => {
    const before = splitViewCount();
    // Zen returns nothing when it can't split.
    const result = win.gZenViewSplitter.splitTabs(tabs, "grid");
    if (result || splitViewCount() > before) {
      clearPicks();
    }
  };

  /** The space all these tabs are in, or null if they're in several. */
  const spaceOfAll = tabs => {
    const spaces = new Set(
      tabs.map(tab => tab.getAttribute("zen-workspace-id"))
    );
    return spaces.size === 1 ? [...spaces][0] : null;
  };

  // Like Zen's own New Folder: the folder takes the place of the tab that
  // was right-clicked, in the picks' space, and is named right away. From
  // the Library, which closes when a tab opens (a folder starts with an
  // empty tab), it stays open, and the folder is named in its card (see
  // installRenames).
  const folderPicks = () => {
    const { gZenFolders } = win;
    const tabs = pickedTabs();
    // As Zen's own New Folder: no folders made of live folder items.
    if (
      !tabs.length ||
      tabs.some(tab => tab.hasAttribute("zen-live-folder-item-id"))
    ) {
      return;
    }
    const trigger = tabs.includes(menuTab) ? menuTab : tabs[0];
    const canInsertBefore =
      !trigger.group?.hasAttribute("split-view-group") &&
      (typeof gZenFolders.canDropElement !== "function" ||
        gZenFolders.canDropElement({ isZenFolder: true }, trigger));
    const workspaceId = spaceOfAll(tabs);
    if (!workspaceId) {
      return;
    }
    const inLibrary = libraryOpen();
    // Zen pins the tabs first, which moves them to the pinned section of the
    // space in view. For a folder in another space, a neighbour would then be
    // in the wrong space, so Zen places it in that space's pinned section.
    const here = workspaceId === gZenWorkspaces.activeWorkspace;
    clearPicks();
    const create = () =>
      gZenFolders.createFolder(tabs, {
        insertAfter: !here || canInsertBefore ? null : trigger.group,
        insertBefore: here && canInsertBefore ? trigger : null,
        renameFolder: true,
        workspaceId,
      });
    const lib = library();
    if (inLibrary && typeof lib?.keepOpenWhile === "function") {
      lib.keepOpenWhile(create);
    } else {
      create();
    }
    refreshLibrary();
  };

  const addPicksToFolder = folder => {
    const tabs = pickedTabs().filter(tab => folderOf(tab) !== folder);
    clearPicks();
    folder.addTabs(tabs);
  };

  const pinPicks = pin => {
    const tabs = pickedTabs();
    clearPicks();
    for (const tab of tabs) {
      if (pin && !tab.pinned) {
        gBrowser.pinTab(tab);
      } else if (!pin && tab.pinned) {
        gBrowser.unpinTab(tab);
      }
    }
  };

  const unloadPicks = () => {
    const tabs = pickedTabs();
    clearPicks();
    return gBrowser.explicitUnloadTabs(tabs);
  };

  /** The picks' addresses, as Firefox's own Copy Link would copy them. */
  const shareableLinks = tabs => {
    const { BrowserUtils } = win.ChromeUtils.importESModule(
      "resource://gre/modules/BrowserUtils.sys.mjs"
    );
    const links = [];
    for (const tab of tabs) {
      const browser = tab.linkedBrowser;
      const shareable = BrowserUtils.getShareableURL(browser.currentURI);
      if (!shareable) {
        continue;
      }
      const uri = BrowserUtils.getExposableURI(shareable, {
        stripTracking: true,
      });
      links.push({
        url: uri.displaySpec,
        title: browser.contentTitle || tab.label,
      });
    }
    return { BrowserUtils, links };
  };

  const copyPicks = () => {
    const { BrowserUtils, links } = shareableLinks(pickedTabs());
    if (!links.length) {
      return;
    }
    BrowserUtils.copyLinks(links);
    win.gZenUIManager?.showToast?.("zen-copy-urls-confirmation", {
      l10nArgs: { count: links.length },
      timeout: 3000,
    });
  };

  const closePicks = () => {
    const tabs = pickedTabs();
    const inLibrary = libraryOpen();
    clearPicks();
    // From the Library the picks can be as many as the tabs in view without
    // being those tabs: Firefox would take that as closing the window.
    gBrowser.removeTabs(
      tabs,
      inLibrary ? { closeWindowWithLastTab: false } : {}
    );
  };

  // The bar above the sidebar's footer: "3 selected · Move to · Clear". With
  // one tab selected, a hint below says how to add more, unless turned off.
  // While the Library is open it covers the sidebar, so the bar moves to the
  // bottom of the Library's cards.
  let bar = null;
  const barAnchor = () =>
    document.getElementById("zen-sidebar-foot-buttons") ??
    document.getElementById("zen-sidebar-bottom-buttons");
  const placeBar = () => {
    if (!bar) {
      return;
    }
    const lib = library();
    const content = lib?.querySelector("#zen-library-content");
    if (libraryOpen() && content) {
      if (bar.parentElement !== lib) {
        lib.append(bar);
      }
      bar.setAttribute("in-library", "true");
      const offset =
        content.getBoundingClientRect().left - lib.getBoundingClientRect().left;
      bar.style.left = `${Math.round(offset) + 24}px`;
    } else if (bar.hasAttribute("in-library") || !bar.isConnected) {
      bar.removeAttribute("in-library");
      bar.style.removeProperty("left");
      barAnchor()?.before(bar);
    }
  };
  const updateBar = () => {
    prune();
    if (!picks.size) {
      bar?.remove();
      bar = null;
      return;
    }
    if (!bar) {
      bar = createBar();
    }
    placeBar();
    if (bar) {
      bar.querySelector(".stay-in-space-count").textContent = STRINGS.selected(
        picks.size
      );
      bar.querySelector(".stay-in-space-move").hidden =
        gZenWorkspaces.getWorkspaces().length < 2;
      bar.querySelector(".stay-in-space-hint").hidden =
        picks.size !== 1 || !Services.prefs.getBoolPref(HINT_PREF, true);
    }
  };
  const createBar = () => {
    if (!barAnchor()) {
      return null;
    }
    const element = document.createXULElement("vbox");
    element.id = BAR_ID;
    const row = document.createXULElement("hbox");
    row.className = "stay-in-space-row";
    row.setAttribute("align", "center");
    const count = document.createXULElement("label");
    count.className = "stay-in-space-count";
    const move = document.createXULElement("toolbarbutton");
    move.className = "stay-in-space-move";
    move.setAttribute("label", STRINGS.moveToButton);
    move.setAttribute("type", "menu");
    const spacesPopup = document.createXULElement("menupopup");
    spacesPopup.addEventListener("popupshowing", event => {
      if (event.target === spacesPopup) {
        spacesPopup.replaceChildren();
        fillSpaces(spacesPopup, true);
      }
    });
    move.append(spacesPopup);
    const clear = document.createXULElement("toolbarbutton");
    clear.className = "stay-in-space-clear";
    clear.setAttribute("label", STRINGS.clearButton);
    clear.setAttribute("tooltiptext", STRINGS.clearTooltip);
    clear.addEventListener("command", clearPicks);
    if (gZenWorkspaces.getWorkspaces().length < 2) {
      move.hidden = true;
    }
    const hint = document.createXULElement("label");
    hint.className = "stay-in-space-hint";
    hint.textContent = STRINGS.hint(
      win.AppConstants?.platform === "macosx" ? "⌘" : "Ctrl"
    );
    // The buttons move to a line of their own in a narrow sidebar.
    const actions = document.createXULElement("hbox");
    actions.className = "stay-in-space-actions";
    actions.setAttribute("align", "center");
    actions.append(move, clear);
    row.append(count, actions);
    element.append(row, hint);
    return element;
  };

  // Picks belong to the space they were made in, but in the Library every
  // space is in view, so a space switch there keeps them.
  const onSpaceChange = ({ workspace } = {}) => {
    try {
      if (libraryOpen()) {
        updateBar();
      } else if (picksSpace && picksSpace === workspace?.uuid) {
        // Picked in the new space during the switch: those stay.
        updateBar();
      } else {
        clearPicks();
      }
    } catch (error) {
      console.error("Stay in Space:", error);
    }
  };
  // When the Library opens or closes: the bar moves, and picks outside the
  // space in view end.
  const libraryObserver = new win.MutationObserver(() => {
    try {
      // Picks kept from the Library don't count as made in a space: the
      // next space switch ends them, also one the Library's closing makes.
      if (!libraryOpen()) {
        picksSpace = null;
      }
      updateBar();
    } catch (error) {
      console.error("Stay in Space:", error);
    }
  });
  if (library()) {
    libraryObserver.observe(library(), {
      attributes: true,
      attributeFilter: ["open"],
    });
  }

  // Esc in the Library first clears the picks; the next Esc closes it. The
  // Library listens on the document, so this runs before it.
  const onLibraryKeyDown = event => {
    const target = event.composedPath?.()[0] ?? event.target;
    // Zen closes the Library on Esc from a text field too, the address bar
    // say, which has the focus on a new tab; it leaves only a field of its
    // own other than the search box alone. Esc in the address bar's open
    // results is left to the address bar.
    const field = target?.closest?.("input, textarea, [contenteditable]");
    const fieldKeepsEsc = field?.closest("zen-library")
      ? !field.closest(".zen-library-search-box")
      : !!field && !!win.gURLBar?.view?.isOpen;
    if (
      event.key !== "Escape" ||
      !picks.size ||
      !libraryOpen() ||
      event.defaultPrevented ||
      event.isComposing ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey ||
      event.metaKey ||
      fieldKeepsEsc
    ) {
      return;
    }
    // With a menu open, Esc closes just that menu: the Library would close
    // on the same press and end the picks. Stopping the press keeps it from
    // the menu too, so the innermost open menu is closed here.
    if (popupOpen()) {
      event.preventDefault();
      event.stopPropagation();
      const open = [...document.querySelectorAll("menupopup, panel")].filter(
        popup => popup.state === "open"
      );
      const innermost = open.findLast(
        popup => !open.some(other => other !== popup && popup.contains(other))
      );
      innermost?.hidePopup();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    clearPicks();
  };

  // Dragging a picked tab in the Library takes all the picks along. Zen's
  // Library drop already moves every tab the drag carries; the drag is made
  // to carry the picks, in sidebar order, a split view as one item.
  const tabDragAndDrop = gBrowser.tabContainer.tabDragAndDrop;
  const originalStartTabDrag = tabDragAndDrop?.startTabDrag;
  let draggingPicks = false;
  // Dragging a picked tab in the sidebar takes all the picks along, as
  // Firefox does with its own selection. For the drag the picks become that
  // selection, so Firefox gathers and moves them all, and views the dragged
  // tab, as it does. Dropped, they end; a drag given up keeps them.
  const lendPicksToFirefox = (item, options) => {
    if (
      options?.fromTabList ||
      isCopy(item) ||
      !gBrowser.isTab(item) ||
      !picks.has(item) ||
      picks.size < 2
    ) {
      return false;
    }
    draggingInSidebar = true;
    for (const tab of pickedTabs()) {
      gBrowser.addToMultiSelectedTabs(tab);
    }
    return true;
  };
  const extendLibraryDrag = (strip, event, item, options) => {
    draggingPicks = false;
    // A folder moves as itself, whatever picks are in it.
    if (gBrowser.isTabGroupLabel(item) && item.group?.isZenFolder) {
      return;
    }
    const source = options?.dragImageSource;
    if (!options?.fromTabList || !isCopy(source) || !item?._dragData) {
      return;
    }
    const dragged = gBrowser.isTabGroupLabel(item) ? item.group.tabs : [item];
    if (!dragged.some(tab => picks.has(tab))) {
      return;
    }
    const moving = [];
    for (const tab of pickedTabs()) {
      const element = tab.group?.hasAttribute("split-view-group")
        ? tab.group.labelElement
        : tab;
      if (!moving.includes(element)) {
        moving.push(element);
      }
    }
    if (!moving.includes(item)) {
      moving.unshift(item);
    }
    item._dragData.movingTabs = moving;
    item._dragData.movingTabsSet = new Set(moving);
    draggingPicks = true;
    // The drag image: a stack of the picks with their count, the dragged one
    // on top. On macOS Zen builds it differently; there it stays one tab.
    if (
      moving.length < 2 ||
      win.AppConstants?.platform === "macosx" ||
      typeof strip._createDragImageForTabs !== "function" ||
      !strip.originalDragImageArgs?.length
    ) {
      return;
    }
    const shown = [source];
    for (const element of moving) {
      if (element === item) {
        continue;
      }
      const tab = gBrowser.isTabGroupLabel(element)
        ? element.group.tabs[0]
        : element;
      const copy = copyOf(tab);
      const copyShown = gBrowser.isTabGroupLabel(element) ? copy?.group : copy;
      const real = gBrowser.isTabGroupLabel(element) ? element.group : element;
      shown.push(copyShown?.isConnected ? copyShown : real);
    }
    const [, offsetX, offsetY] = strip.originalDragImageArgs;
    strip._tempDragImageParent?.remove();
    const image = strip._createDragImageForTabs(shown);
    strip.originalDragImageArgs = [image, offsetX, offsetY];
    event.dataTransfer.setDragImage(image, offsetX, offsetY);
  };
  const hadOwnStartTabDrag = Object.hasOwn(
    tabDragAndDrop ?? {},
    "startTabDrag"
  );
  let startTabDragWrapper = null;
  if (typeof originalStartTabDrag === "function") {
    startTabDragWrapper = function (event, item, ...args) {
      draggingInSidebar = false;
      try {
        lendPicksToFirefox(item, args[0]);
      } catch (error) {
        console.error("Stay in Space:", error);
      }
      const result = originalStartTabDrag.call(this, event, item, ...args);
      try {
        extendLibraryDrag(this, event, item, args[0]);
      } catch (error) {
        draggingPicks = false;
        console.error("Stay in Space:", error);
      }
      return result;
    };
    tabDragAndDrop.startTabDrag = startTabDragWrapper;
  }
  // The picks end once they've been dropped in the Library.
  const onDrop = event => {
    if (draggingPicks && librarySection()?.contains(event.target)) {
      draggingPicks = false;
      win.setTimeout(clearPicks, 0);
    }
  };
  const endSidebarDrag = () => {
    draggingInSidebar = false;
    gBrowser.clearMultiSelectedTabs();
  };
  // Firefox's own dragend runs after this one and may still need the lent
  // selection: dropped outside the window, all of it goes to a new window.
  const onDragEnd = event => {
    draggingPicks = false;
    if (draggingInSidebar) {
      const dropped = event.dataTransfer?.dropEffect !== "none";
      win.setTimeout(() => {
        if (draggingInSidebar) {
          endSidebarDrag();
        }
        if (dropped) {
          clearPicks();
        }
      }, 0);
    }
  };
  const onTabClose = event => {
    if (picks.has(event.target)) {
      setPicked(event.target, false);
      updateBar();
    }
  };
  // A picked tab can be hidden, turned into an Essential or moved away.
  const onTabChange = event => {
    if (
      picks.size &&
      (picks.has(event.target) || !gBrowser.isTab(event.target))
    ) {
      updateBar();
    }
  };

  win.addEventListener("mousedown", onMouseDown, true);
  win.addEventListener("click", onClick, true);
  win.addEventListener("dblclick", onDoubleClick, true);
  win.addEventListener("contextmenu", onContextMenu, true);
  win.addEventListener("keydown", onKeyDown);
  win.addEventListener("keydown", onLibraryKeyDown, true);
  win.addEventListener("drop", onDrop, true);
  win.addEventListener("dragend", onDragEnd, true);
  win.addEventListener("click", onEmptySpaceClick);
  win.addEventListener("popupshowing", onPopupShowing);
  win.addEventListener("popuphidden", onPopupHidden);
  gBrowser.tabContainer.addEventListener("TabMultiSelect", onNativeSelection);
  gBrowser.tabContainer.addEventListener("TabClose", onTabClose);
  for (const type of CHANGE_EVENTS) {
    gBrowser.tabContainer.addEventListener(type, onTabChange);
  }
  gZenWorkspaces.addChangeListeners(onSpaceChange);

  const uninstall = () => {
    if (draggingInSidebar) {
      endSidebarDrag();
    }
    win.removeEventListener("mousedown", onMouseDown, true);
    win.removeEventListener("click", onClick, true);
    win.removeEventListener("dblclick", onDoubleClick, true);
    win.removeEventListener("contextmenu", onContextMenu, true);
    win.removeEventListener("keydown", onKeyDown);
    win.removeEventListener("keydown", onLibraryKeyDown, true);
    win.removeEventListener("drop", onDrop, true);
    win.removeEventListener("dragend", onDragEnd, true);
    libraryObserver.disconnect();
    // Undone only if nothing wrapped it again since.
    if (
      startTabDragWrapper &&
      tabDragAndDrop.startTabDrag === startTabDragWrapper
    ) {
      if (hadOwnStartTabDrag) {
        tabDragAndDrop.startTabDrag = originalStartTabDrag;
      } else {
        delete tabDragAndDrop.startTabDrag;
      }
    }
    win.removeEventListener("click", onEmptySpaceClick);
    win.removeEventListener("popupshowing", onPopupShowing);
    win.removeEventListener("popuphidden", onPopupHidden);
    gBrowser.tabContainer.removeEventListener(
      "TabMultiSelect",
      onNativeSelection
    );
    gBrowser.tabContainer.removeEventListener("TabClose", onTabClose);
    for (const type of CHANGE_EVENTS) {
      gBrowser.tabContainer.removeEventListener(type, onTabChange);
    }
    gZenWorkspaces.removeChangeListeners(onSpaceChange);
    clearPicks();
    menu.hidePopup?.();
    menu.remove();
    selectItem?.remove();
  };
  // For the tests: the picks, in sidebar order.
  uninstall.pickedTabs = pickedTabs;
  return uninstall;
}

// Loaded by Sine in a browser window.
if (
  typeof window !== "undefined" &&
  window.location?.href.startsWith("chrome://browser/content/browser.xhtml")
) {
  const start = () => {
    try {
      const uninstall = install(window);
      window.addUnloadListener?.(uninstall);
    } catch (error) {
      console.error("Stay in Space couldn't start:", error);
    }
  };
  if (window.gZenWorkspaces && window.gZenFolders) {
    start();
  } else {
    window.addEventListener("load", start, { once: true });
  }
}
