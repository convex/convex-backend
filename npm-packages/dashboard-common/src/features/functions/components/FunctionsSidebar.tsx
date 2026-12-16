import { VirtualizedDirectorySidebar } from "@common/features/functions/components/VirtualizedDirectorySidebar";

export function FunctionsSidebar(props: { onChangeFunction: () => void }) {
  return <VirtualizedDirectorySidebar {...props} />;
}
