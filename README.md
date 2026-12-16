# Stay in Space

A [Sine](https://github.com/CosmoCreeper/Sine) mod for [Zen Browser](https://zen-browser.app).

> **New in 2.0:** Ctrl+click and Shift+click now select tabs without opening them, and the right-click menu of a selected tab acts on all of them. To keep Zen's own Ctrl+click, turn it off in the [settings](#settings).

![Two tabs are Ctrl+clicked while Coral reef stays in view, then moved to the Cooking space from their right-click menu. Coral reef is still in view afterwards.](images/select-and-move.webp)

When you move tabs or a folder to another space, Zen switches you to that space. That gets in the way when you're tidying up a messy space and sending tabs off one by one.

With Stay in Space, moving tabs you aren't viewing keeps you where you are. Moving the tab you're viewing still takes you along, as before, and you land on that tab.

## Move one tab

Right-click a tab or a folder, and pick a space under **Move Tab** or **Change Space**. A folder you move without switching goes to the top of the other space's pinned tabs.

"The tab you're viewing" includes the tab an open Glance belongs to and both halves of a split view. Essentials stay in every space, so they don't count. Dragging tabs onto space icons isn't changed.

![The Move Tab menu open on a tab you aren't viewing.](images/preview.png)

## Select several tabs

**Ctrl+click** (Cmd+click on macOS) selects a tab without opening it, and **Shift+click** selects a range. The tab you're reading stays in view. A plain click still just opens a tab, and keeps the selection.

Right-click a selected tab to act on all of them: move them to a space or a folder, split them, pin, unload, copy their links or close them. Dragging a selected tab moves all of them.

![Ctrl+click and Shift+click select three tabs while Coral reef stays in view. Their right-click menu moves all three into the folder Reef reading.](images/to-folder.webp)

**Esc** (when nothing else is using it), **Clear** on the selection bar, or a click on the empty space below the tabs ends the selection. In the Library, the first Esc clears the selection and the second closes the Library.

## In the Library

In the Library's Spaces, select tabs from several spaces at once and move them anywhere, without leaving the space you're in. Folders move too: drag one onto another space, or right-click it and pick **Change Space**.

![In the Library, Lisbon in Research and Cuisine of Portugal in Cooking are selected and moved to Travel with Move to. Then Pancake in Research and Miso Soup in Travel are selected and dragged onto Cooking.](images/library.webp)

## Settings

In **Settings → Sine Mods**, Stay in Space has three settings, all on by default:

![The three settings of Stay in Space in Sine, all on.](images/settings.png)

- **Select several tabs without viewing them.** Turn it off for Zen's own Ctrl+click and Shift+click. Moving tabs and folders still keeps you where you are.
- **Ctrl+click and Shift+click select tabs without opening them.** Turn it off to start a selection from the right-click menu with **Select Tab** instead.
- **Show a hint when one tab is selected.**

## Install

1. Install [Sine](https://github.com/CosmoCreeper/Sine#installation), if you don't have it.
2. In Zen, open **Settings → Sine Mods**.
3. Scroll down past the list of mods to **or, add your own locally from a GitHub repo**. Click the gear icon to the right of the box there (**Open settings**), and turn on **Enable installing JS from unofficial sources**. Stay in Space is a script, and Sine only runs scripts from mods in its marketplace unless this is on. Read the code first if you like: it's one file, [`stay-in-space.uc.mjs`](stay-in-space.uc.mjs).
4. Close the settings, paste `https://github.com/LOLCATATONIA/zen-stay-in-space` into that box, and click **Install**. The mod starts right away, without a restart.

If you installed it before turning on the setting in step 3, Sine lists it as enabled but doesn't run it. Restart Zen and it starts.

To turn it off, use its switch in the list of installed mods.

## Compatibility

Tested with Zen 1.25.1b, 1.26b and Twilight 1.28t, and Sine 2.3.4.

Stay in Space hooks into Zen's own code. When it starts, each part checks that what it relies on is there, and switches itself off if a Zen update has changed that, so Zen behaves as usual. The extras in the Library may simply stop working after a Zen update. Check here for an update if something stops working.

Staying in your space when moving tabs has also been proposed for Zen itself in [zen-browser/desktop#17135](https://github.com/zen-browser/desktop/pull/17135). If Zen ever includes it, the mod switches Zen's own option on for that, and keeps the rest.

## Made with AI

Stay in Space was made with AI: the code was written by AI, then reviewed and tested on Zen and Sine before release. Its `theme.json` says so too.

## License

[MPL-2.0](LICENSE), like Zen, as part of the code comes from Zen.

## Buy me a coffee?

No ads, no tracking, no subscription. Just a guy, a mod, and a worrying amount of coffee. Donations go straight into coffee, which goes straight into bug fixes. It's basically an investment.

[![Buy me a coffee with PayPal](https://img.shields.io/badge/Buy_me_a_coffee-PayPal-0070BA?style=for-the-badge&logo=paypal&logoColor=white)](https://www.paypal.me/AlexanderMangaard)
