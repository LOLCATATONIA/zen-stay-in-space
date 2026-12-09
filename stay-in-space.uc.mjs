/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Stay in Space: moving tabs or a folder you aren't viewing to another space
// keeps you in the current one. Moving the tab you're viewing still takes
// you along.
//
// The mod wraps two of Zen's own functions in each browser window:
// gZenWorkspaces.changeTabWorkspace (the tab menu's "Move to space") and
// gZenFolders.changeFolderToSpace, only when called from the folder menu's
// "Change space". Anything it doesn't recognise is passed to Zen unchanged.

const STATE = Symbol.for("zen-stay-in-space");
const NATIVE_PREF = "zen.workspaces.stay-when-moving-background-tabs";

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
  const { gZenWorkspaces, gZenFolders, gBrowser, document } = win;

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
      delete win[STATE];
      if (!otherWindows().length) {
        defaults.setBoolPref(NATIVE_PREF, nativeDefault);
      }
    };
    win[STATE] = { uninstall, nativeDefault };
    return uninstall;
  }

  if (!canWrap(win)) {
    console.warn(
      "Stay in Space: this version of Zen isn't supported, so the mod is off."
    );
    return () => {};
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
      return originalChangeTabWorkspace.call(this, workspaceID);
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
    .querySelector("menupopup");
  let movingFromMenu = false;
  const onFolderMenuCommand = () => (movingFromMenu = true);
  const afterFolderMenuCommand = () => (movingFromMenu = false);
  folderSpacesPopup.addEventListener("command", onFolderMenuCommand, true);
  folderSpacesPopup.addEventListener("command", afterFolderMenuCommand);

  const originalChangeFolderToSpace = gZenFolders.changeFolderToSpace;
  const changeFolderToSpace = function (folder, workspaceId, options = {}) {
    const fromMenu = movingFromMenu;
    movingFromMenu = false;
    let stay = false;
    try {
      stay =
        fromMenu &&
        !options.hasDndSwitch &&
        folder.getAttribute("zen-workspace-id") != workspaceId &&
        !shouldFollow(win, folder.tabs);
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

    const pinnedTabsContainer =
      gZenWorkspaces.workspaceElement(workspaceId).pinnedTabsContainer;
    // Put the folder first in the target's pinned tabs.
    const firstItem = [...pinnedTabsContainer.children].find(
      item => gBrowser.isTab(item) || gBrowser.isTabGroup(item)
    );
    const start = pinnedTabsContainer.querySelector(
      ":scope > .space-fake-collapsible-start"
    );
    const { lastSelectedWorkspaceTabs } = gZenWorkspaces;
    gBrowser.zenHandleTabMove(folder, () => {
      pinnedTabsContainer.insertBefore(
        folder,
        firstItem ?? start?.nextSibling ?? pinnedTabsContainer.lastChild
      );
      for (const tab of folder.tabs) {
        // This sets the space for the folder and any subfolder in it.
        tab.setAttribute("zen-workspace-id", workspaceId);
        tab.group.setAttribute("zen-workspace-id", workspaceId);
        gBrowser.TabStateFlusher.flush(tab.linkedBrowser);
        if (lastSelectedWorkspaceTabs[workspaceId] === tab) {
          delete lastSelectedWorkspaceTabs[workspaceId];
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
    return undefined;
  };

  // Zen's own methods live on the classes' prototypes, so deleting ours
  // restores them. Don't install if that ever stops being true.
  if (
    Object.hasOwn(gZenWorkspaces, "changeTabWorkspace") ||
    Object.hasOwn(gZenFolders, "changeFolderToSpace")
  ) {
    folderSpacesPopup.removeEventListener("command", onFolderMenuCommand, true);
    folderSpacesPopup.removeEventListener("command", afterFolderMenuCommand);
    console.warn(
      "Stay in Space: this version of Zen isn't supported, so the mod is off."
    );
    return () => {};
  }
  gZenWorkspaces.changeTabWorkspace = changeTabWorkspace;
  gZenFolders.changeFolderToSpace = changeFolderToSpace;

  const uninstall = () => {
    folderSpacesPopup.removeEventListener("command", onFolderMenuCommand, true);
    folderSpacesPopup.removeEventListener("command", afterFolderMenuCommand);
    if (gZenWorkspaces.changeTabWorkspace === changeTabWorkspace) {
      delete gZenWorkspaces.changeTabWorkspace;
    }
    if (gZenFolders.changeFolderToSpace === changeFolderToSpace) {
      delete gZenFolders.changeFolderToSpace;
    }
    delete win[STATE];
  };
  win[STATE] = { uninstall };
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
