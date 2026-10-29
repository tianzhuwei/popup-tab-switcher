import { Command } from "./constants";

export default async function areShortcutsSet() {
  const shortcuts = await chrome.commands.getAll();
  // The toolbar action is the sole entry point for both click and shortcut.
  return shortcuts.some(
    ({ name, shortcut }) => name === Command.NEXT && Boolean(shortcut?.trim())
  );
}
