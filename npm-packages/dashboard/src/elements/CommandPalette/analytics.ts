import { createGlobalState } from "react-use";
import { PostHogEventMap, usePostHog } from "hooks/usePostHog";

type PaletteOpenedVia = PostHogEventMap["command_palette_opened"]["via"];

// How the palette was last opened, attached to selection events so each
// selection can be attributed to the trigger that opened the palette.
const usePaletteOpenedVia = createGlobalState<PaletteOpenedVia | null>(null);

// Product analytics for the command palette. Centralizes the PostHog event
// names so the many call sites (open triggers, item selections) stay in sync.
export function usePaletteAnalytics() {
  const { capture } = usePostHog();
  const [openedVia, setOpenedVia] = usePaletteOpenedVia();
  return {
    trackOpened: (via: PaletteOpenedVia) => {
      setOpenedVia(via);
      capture("command_palette_opened", { via });
    },
    trackSelected: (kind: string) =>
      capture("command_palette_item_selected", { kind, via: openedVia }),
  };
}
