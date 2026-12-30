import { useGlobalLocalStorage } from "@common/lib/useGlobalLocalStorage";

export function healthSectionElementId(id: string) {
  return `health-section-${id}`;
}

export function useHealthSectionOpen(id: string, defaultOpen: boolean) {
  return useGlobalLocalStorage(`health-disclosure-${id}`, defaultOpen);
}

/** Opens a Health page section and scrolls the element with `targetId` into view. */
export function useScrollToHealthSection(sectionId: string, targetId: string) {
  const [, setIsOpen] = useHealthSectionOpen(sectionId, true);
  return () => {
    setIsOpen(true);
    // The target of a closed section only exists once React has rendered it.
    requestAnimationFrame(() => {
      document.getElementById(targetId)?.scrollIntoView({
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "auto"
          : "smooth",
        block: "start",
        inline: "nearest",
      });
    });
  };
}
