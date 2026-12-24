export function usesCombinedPicker({
  userAgent = '',
}: {
  userAgent?: string;
}): boolean {
  return /iPhone|iPod/i.test(userAgent);
}

export const combinedPicker = usesCombinedPicker(
  typeof globalThis.navigator !== 'undefined' ? globalThis.navigator : {}
);
