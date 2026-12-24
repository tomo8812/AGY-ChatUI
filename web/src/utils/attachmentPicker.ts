// iPadOS can request desktop pages and identify as a Mac.
export function usesCombinedPicker({
  userAgent = '',
  platform = '',
  maxTouchPoints = 0,
}: {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
}): boolean {
  return (
    /iPhone|iPad|iPod/i.test(userAgent) ||
    (maxTouchPoints > 1 &&
      (platform === 'MacIntel' || /Macintosh/.test(userAgent)))
  );
}

export const combinedPicker = usesCombinedPicker(
  typeof globalThis.navigator !== 'undefined' ? globalThis.navigator : {}
);
