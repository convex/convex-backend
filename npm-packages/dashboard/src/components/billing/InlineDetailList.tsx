import { Tooltip } from "@ui/Tooltip";
import { QuantityType } from "./lib/formatQuantity";
import { UsageLegend, UsageLegendRow } from "./UsageLegend";

export interface InlineDetailItem {
  name: string;
  value: number;
  /** Used for sort order when provided (e.g. total-range value). Falls back to value. */
  sortValue?: number;
  color: string;
  /** When set, the label gets a dotted underline and this tooltip on hover. */
  tip?: string;
}

export function InlineDetailList({
  items,
  quantityType,
  showZeroValues = false,
  nameHeader,
  valueHeader,
  striped,
}: {
  items: InlineDetailItem[];
  quantityType: QuantityType;
  /**
   * Keep entries whose value is zero. Off by default so charts don't list
   * categories a team never uses; on for fixed category sets (e.g. deployment
   * status) where every category should always appear in the legend.
   */
  showZeroValues?: boolean;
  nameHeader: string;
  valueHeader: string;
  striped: boolean;
}) {
  const total = items.reduce((sum, item) => sum + item.value, 0);
  // sortValue only governs ordering (kept stable across day selection); an item
  // is visible when either its shown value or its sort value is nonzero, so a
  // category present on the selected day still shows even if its range/gauge
  // total is zero.
  const sortedItems = items
    .filter(
      (item) => showZeroValues || item.value > 0 || (item.sortValue ?? 0) > 0,
    )
    .sort((a, b) => (b.sortValue ?? b.value) - (a.sortValue ?? a.value));
  const showShare = sortedItems.length > 1;

  return (
    <UsageLegend
      nameHeader={nameHeader}
      valueHeader={valueHeader}
      showShare={showShare}
      rowCount={sortedItems.length}
    >
      {sortedItems.map((item, index) => (
        <UsageLegendRow
          key={index}
          color={item.color}
          label={
            item.tip ? (
              <Tooltip
                tip={item.tip}
                className="truncate underline decoration-dotted"
              >
                {item.name}
              </Tooltip>
            ) : (
              item.name
            )
          }
          value={item.value}
          quantityType={quantityType}
          striped={striped}
          percentage={
            showShare ? (total > 0 ? (item.value / total) * 100 : 0) : undefined
          }
        />
      ))}
    </UsageLegend>
  );
}
