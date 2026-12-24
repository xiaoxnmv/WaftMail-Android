// Android WebView also reports navigator.platform as Linux. Check the user agent first.
export const isAndroid = typeof navigator !== "undefined" && /\bAndroid\b/i.test(navigator.userAgent);
export const isMobile = isAndroid || (typeof navigator !== "undefined" &&
  (/iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && /Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)));
