import { t, type Locale } from "@orca-board/i18n";
import type { ReactElement } from "react";

type SidebarTabId = "conversations" | "issues" | "ci";

interface SidebarTabSpec {
  readonly id: SidebarTabId;
  readonly labelKey: "board.sidebar_tab_conversations";
}

const SIDEBAR_TABS: readonly SidebarTabSpec[] = [
  { id: "conversations", labelKey: "board.sidebar_tab_conversations" },
];

export function SidebarTabStrip(props: {
  readonly locale: Locale;
  readonly activeTab?: SidebarTabId;
  readonly onSelectTab?: (tabId: SidebarTabId) => void;
}): ReactElement {
  const activeTab: SidebarTabId = props.activeTab ?? "conversations";
  return (
    <div
      className="sidebar-tabs"
      role="tablist"
      aria-label={t(props.locale, "board.sidebar_tabs_aria")}
    >
      {SIDEBAR_TABS.map((tab) => {
        const isSelected = tab.id === activeTab;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={isSelected}
            className={`sidebar-tab${isSelected ? " sidebar-tab--active" : ""}`}
            data-sidebar-tab={tab.id}
            onClick={() => { props.onSelectTab?.(tab.id); }}
          >
            {t(props.locale, tab.labelKey)}
          </button>
        );
      })}
    </div>
  );
}
