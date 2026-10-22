export interface IPreviewImage {
  dataUrl: string;
  width: number;
  height: number;
  capturedAt: number;
}

export enum PreviewsMessage {
  OpenTabPreview = "OpenTabPreview",
  GetTabPreview = "GetTabPreview",
  CloseTabPreview = "CloseTabPreview",
}

export function openTabPreview() {
  return { type: PreviewsMessage.OpenTabPreview } as const;
}

export function getTabPreview(token: string, tabId: number) {
  return { type: PreviewsMessage.GetTabPreview, token, tabId } as const;
}

export function closeTabPreview() {
  return { type: PreviewsMessage.CloseTabPreview } as const;
}

export interface IPreviewsMessages {
  [PreviewsMessage.OpenTabPreview]: ReturnType<typeof openTabPreview>;
  [PreviewsMessage.GetTabPreview]: ReturnType<typeof getTabPreview>;
  [PreviewsMessage.CloseTabPreview]: ReturnType<typeof closeTabPreview>;
}

export interface IPreviewsResponses {
  [PreviewsMessage.OpenTabPreview]: string | undefined;
  [PreviewsMessage.GetTabPreview]: IPreviewImage | undefined;
  [PreviewsMessage.CloseTabPreview]: void;
}
