/**
 * macOS native menu bridge.
 *
 * The renderer owns the command menu model. On macOS the in-window menu bar is
 * not drawn; this hook mirrors the current tree into the native application
 * menu and forwards selected native commands into the same action dispatcher
 * the in-window bar uses. Other platforms keep the in-window menu bar and do
 * not touch the native menu.
 */
import { useEffect, useRef } from "react";
import type { MenuActionId, MenuDefinition } from "./menu-model";
import { nativeMenusFromModel } from "./native-menus";

export function useNativeMacMenu(
  menus: readonly MenuDefinition[],
  handleMenuAction: (action: MenuActionId) => void,
): boolean {
  const isMacOS = window.slapgene?.platform === "darwin";
  const handlerRef = useRef(handleMenuAction);
  useEffect(() => {
    handlerRef.current = handleMenuAction;
  }, [handleMenuAction]);
  useEffect(() => {
    if (!isMacOS) return undefined;
    const bridge = window.slapgene;
    if (bridge === undefined) return undefined;
    return bridge.onNativeMenuAction((action) => {
      handlerRef.current(action as MenuActionId);
    });
  }, [isMacOS]);
  useEffect(() => {
    if (!isMacOS) return;
    const bridge = window.slapgene;
    if (bridge === undefined) return;
    void bridge.updateNativeMenu(nativeMenusFromModel(menus)).then(
      (response) => {
        if (!response.ok) {
          console.error(`slapgene: native menu update refused: ${response.message}`);
        }
      },
      (error: unknown) => {
        console.error("slapgene: native menu update failed", error);
      },
    );
  }, [isMacOS, menus]);
  return isMacOS;
}
