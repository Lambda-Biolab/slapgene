/**
 * Public menu-model entry point.
 *
 * The definitions live in `./menu/`, one file per menu, so a feature slice owns
 * its menu without editing the others. This module keeps the existing imports
 * (`buildMenus`, `MenuDefinition`, the item guards, ...) stable for the menu bar,
 * the app shell and the tests.
 */
export * from "./menu";
