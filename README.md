# Stay in Space

A [Sine](https://github.com/CosmoCreeper/Sine) mod for [Zen Browser](https://zen-browser.app).

![The Move Tab menu open on a tab you aren't viewing, with the caption: Move tabs you aren't viewing to another space, and stay right where you are.](https://raw.githubusercontent.com/LOLCATATONIA/zen-stay-in-space/main/images/preview.png)

When you move tabs or a folder to another space from their right-click menu, Zen switches you to that space. That gets in the way when you're tidying up a messy space and sending tabs off one by one.

With Stay in Space:

- **Moving tabs you aren't viewing** keeps you where you are.
- **Moving the tab you're viewing** still takes you along, as before.

It covers the spaces under **Move Tab** in the tab menu and **Change Space** in the folder menu, including subfolders. A folder you move without switching goes to the top of the other space's pinned tabs.

"The tab you're viewing" includes the tab an open Glance belongs to and both halves of a split view. Essentials stay in every space, so they don't count.

When you select several tabs, Zen always includes the one you're viewing, so moving them takes you along. You stay only if you're viewing an Essential.

Dragging tabs onto space icons isn't changed.

## Install

1. Install [Sine](https://github.com/CosmoCreeper/Sine#installation), if you don't have it.
2. In Zen, open **Settings → Sine Mods**.
3. Scroll down past the list of mods to **or, add your own locally from a GitHub repo**. Click the gear icon to the right of the box there (**Open settings**), and turn on **Enable installing JS from unofficial sources**. Stay in Space is a script, and Sine only runs scripts from mods in its marketplace unless this is on. Read the code first if you like: it's one file, [`stay-in-space.uc.mjs`](stay-in-space.uc.mjs).
4. Close the settings, paste `https://github.com/LOLCATATONIA/zen-stay-in-space` into that box, and click **Install**. The mod starts right away, without a restart.

If you installed it before turning on the setting in step 3, Sine lists it as enabled but doesn't run it. Restart Zen and it starts.

To turn it off, use its switch in the list of installed mods.

## Compatibility

Tested with Zen 1.25.1b and Sine 2.3.4.

Stay in Space hooks into Zen's own code. When it starts, it checks that everything it relies on is there. If a Zen update has changed that, it stays off and Zen behaves as usual. Check here for an update if it stops working.

This has also been proposed for Zen itself in [zen-browser/desktop#17135](https://github.com/zen-browser/desktop/pull/17135). If Zen ever includes it, the mod switches Zen's own option on instead.

## Made with AI

Stay in Space was made with AI: the code was written by AI, then reviewed and tested on Zen and Sine before release. Its `theme.json` says so too.

## License

[MPL-2.0](LICENSE), like Zen, as part of the code comes from Zen.
