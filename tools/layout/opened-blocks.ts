/**
 * 已按 ADR 0012「程序内部」打开目录与命名检查的块清单。
 * 以后每搬完一块，把块路径按同样格式单独加一行即可同时对 check:layout 与 check:deps 生效。
 */
export const OPENED_LAYOUT_BLOCKS: readonly string[] = [
  "apps/board",
  "apps/cli",
  "packages/charters",
  "packages/contract",
  "packages/host-runtime",
  "packages/i18n",
  "packages/leak-scan",
  "packages/outbound-args",
  "tools",
];
