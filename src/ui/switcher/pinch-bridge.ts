export interface IPinchWindow extends Window {
  __popupTabSwitcherPinchCleanup?: () => void;
  __popupTabSwitcherGestureVersion?: string;
  __popupTabSwitcherPinchReady?: Promise<boolean>;
  __popupTabSwitcherPinchRequest?: string;
  __popupTabSwitcherHoldRelease?: () => boolean;
  __popupTabSwitcherPinchClosing?: (time: number) => boolean;
  __popupTabSwitcherPinchPopup?: {
    isOpen: () => boolean;
    cancel: () => void;
  };
}
