export interface AssociationFormat {
  readonly id: string;
  readonly name: string;
  readonly extensions: readonly string[];
  readonly linuxMimeTypes: readonly string[];
  readonly macosUti?: string;
}

export interface MacosDocumentType {
  readonly CFBundleTypeName: string;
  readonly CFBundleTypeRole: string;
  readonly LSHandlerRank: string;
  readonly LSItemContentTypes?: readonly string[];
  readonly CFBundleTypeExtensions: readonly string[];
}

export interface MacosExtendInfo {
  readonly CFBundleDocumentTypes: readonly MacosDocumentType[];
  readonly UTExportedTypeDeclarations: readonly Record<string, unknown>[];
}

export const APP_ID: string;
export const MACOS_BUNDLE_ID: string;
export const EXECUTABLE_NAME: string;
export const WINDOWS_PROG_ID: string;
export const NATIVE_ASSOCIATION: AssociationFormat;
export const OPEN_WITH_ASSOCIATIONS: readonly AssociationFormat[];
export const ALL_ASSOCIATIONS: readonly AssociationFormat[];
export function allExtensions(): string[];
export function openWithExtensions(): string[];
export function linuxMimeTypes(): string[];
export function linuxMimeTypeLine(): string;
export function linuxMimeTypesXml(): string;
export function macosExtendInfo(): MacosExtendInfo;
