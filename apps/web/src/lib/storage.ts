// The browser can refuse storage (private windows, blocked cookies). The app works without it.
export function readStored(key: string): string {
  try {
    return localStorage.getItem(key) || "";
  } catch {
    return "";
  }
}
export function writeStored(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Kept for this page only.
  }
}
