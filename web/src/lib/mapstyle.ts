// Imported, so their addresses change with their content: from public/ a phone kept an old map.
import dark from "../assets/mapstyle-dark.json?url";
import light from "../assets/mapstyle-light.json?url";
import type { Theme } from "./theme";

/** Resolves the MapLibre style URL for the current theme (both forked local files). */
export function styleUrl(theme: Theme): string {
  return theme === "dark" ? dark : light;
}
