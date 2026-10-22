export type PermissionCallback = (
  granted: boolean,
  error?: { message?: string }
) => void;

// Invoke Chrome synchronously so callers retain their native click gesture.
export function requestPermissions(
  permissions: chrome.permissions.Permissions,
  callback: PermissionCallback
): void {
  chrome.permissions.request(permissions, (granted) => {
    const error = chrome.runtime.lastError;
    callback(granted, error);
  });
}
