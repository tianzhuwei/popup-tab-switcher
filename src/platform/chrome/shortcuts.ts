import { Command } from "./constants";

export default async function areShortcutsSet() {
  const shortcuts = await chrome.commands.getAll();
  // The browser toolbar action opens settings, not the tab switcher.
  return shortcuts.some(
    ({ name, shortcut }) => name === Command.NEXT && Boolean(shortcut?.trim())
  );
}
