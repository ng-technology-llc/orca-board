import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { BoardApp, type BoardAppProps } from "./components/BoardApp.tsx";

export const BOARD_ROOT_ELEMENT_ID = "orca-board-root";

export function mountBoardApp(
  container: HTMLElement,
  props: BoardAppProps = {},
): Root {
  const root = createRoot(container);
  root.render(
    <StrictMode>
      <BoardApp {...props} />
    </StrictMode>,
  );
  return root;
}
