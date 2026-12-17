/** Validate only the official account challenge and return the original bytes unchanged. */
export const VERIFY_RETURN_URL = 'https://developers.google.com/gemini-code-assist/auth/auth_success_gemini';

export function googleVerificationLink(raw: unknown): string | null {
  if (typeof raw !== 'string' || !/^https:\/\/accounts\.google\.com\/(?:v3\/)?signin\/continue\?/.test(raw) ||
      /[\u0000-\u0020\u007f]/.test(raw)) return null;
  try {
    const url = new URL(raw);
    if (url.origin !== 'https://accounts.google.com' || url.username || url.password || url.hash ||
        !['/v3/signin/continue', '/signin/continue'].includes(url.pathname)) return null;
    const visited = new Set<string>();
    for (const [key, value] of url.searchParams) {
      if (visited.has(key)) return null;
      visited.add(key);
      if (key === 'plt' && value.trim() && value.length <= 4096) continue;
      if (key === 'continue' && value === VERIFY_RETURN_URL) continue;
      if ((key === 'sarp' || key === 'scc') && /^[01]$/.test(value)) continue;
      if (key === 'flowName' && value === 'GlifWebSignIn') continue;
      // Real CLI links may end with a bare &authuser, with no index selected.
      if (key === 'authuser' && (value === '' || /^\d{1,2}$/.test(value))) continue;
      if (key === 'hl' && /^[a-z]{2,3}(?:-[a-z0-9]{2,8}){0,4}$/i.test(value)) continue;
      return null;
    }
    if (!visited.has('plt') || !visited.has('continue')) return null;
    return raw;
  } catch {
    return null;
  }
}
