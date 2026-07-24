declare module "@earendil-works/pi-coding-agent" {
  export type ExtensionAPI = any;
}

declare module "typebox" {
  export const Type: any;
}

declare module "@earendil-works/pi-tui" {
  export function visibleWidth(text: string): number;
  export function wrapTextWithAnsi(text: string, width: number): string[];
}
