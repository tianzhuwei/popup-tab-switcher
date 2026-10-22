import type { ThemeMode } from "../../modules/settings/contracts";

interface IThemeClassNames {
  dark: string;
  enhanced?: string;
}

/** Pure theme resolution shared by every rendering root. */
export function resolveThemeMode(
  mode: ThemeMode,
  systemDark: boolean
): boolean {
  return mode === "auto" ? systemDark : mode === "dark";
}

/** Preserve each host's existing class names, including CSS module names. */
export function getThemeClasses(
  dark: boolean,
  names: IThemeClassNames,
  enhanced = false
): Record<string, boolean> {
  const classes = { [names.dark]: dark };
  if (names.enhanced) classes[names.enhanced] = enhanced;
  return classes;
}

export function applyTheme(
  root: HTMLElement,
  dark: boolean,
  names: IThemeClassNames,
  enhanced = false
): void {
  for (const [name, enabled] of Object.entries(
    getThemeClasses(dark, names, enhanced)
  )) {
    root.classList.toggle(name, enabled);
  }
}
