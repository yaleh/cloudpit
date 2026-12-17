/**
 * The transcript's row family: one message row (`MessageComponent`), the tool-group row, the lazy
 * row wrapper and its message-count reader.
 *
 * Rows may point at sibling leaves (`content/`, `selection/`, `history/`) but never back at their
 * parent `chat/transcript` directory, so the directory graph stays one-way.
 */
export {
  default as LazyMessageRow,
  ROW_LAYOUT_STATE_ATTRIBUTE,
  ROW_MEASURED_ATTRIBUTE,
  rowMeasurementIsTrusted,
} from '@/modules/chat/transcript/rows/LazyMessageRow';
export type { RowLayoutState } from '@/modules/chat/transcript/rows/LazyMessageRow';
export { default as MessageComponent } from '@/modules/chat/transcript/rows/MessageComponent';
export { default as ToolGroupContainer } from '@/modules/chat/transcript/rows/ToolGroupContainer';
export { rowMessageCount } from '@/modules/chat/transcript/rows/rowMessageCount';
