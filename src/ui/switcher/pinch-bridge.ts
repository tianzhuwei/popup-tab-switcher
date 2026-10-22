export interface IPinchWindow extends Window {
  __popupTabSwitcherPinchCleanup?: () => void;
  __popupTabSwitcherPinchReady?: Promise<boolean>;
  __popupTabSwitcherPinchRequest?: string;
  __popupTabSwitcherPinchClosing?: (time: number) => boolean;
  __popupTabSwitcherPinchPopup?: {
    isOpen: () => boolean;
    cancel: () => void;
  };
}
