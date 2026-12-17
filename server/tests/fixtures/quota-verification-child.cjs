// Offline process fixture: no Google connection, credentials or live continuation token.
if (JSON.stringify(process.argv.slice(2)) !== JSON.stringify(['-p', '/usage', '--output-format', 'json'])) {
  process.exitCode = 2;
} else {
  process.stderr.write([
    'error: Eligibility check failed: Your current account is not eligible for Antigravity.',
    'Verify your account to continue. Alternatively, try signing in with another personal Google account.',
    'Please verify your account in your browser to continue:',
    'https://accounts.google.com/v3/signin/continue?plt=fixture-process-only&continue=',
    '     https://developers.google.com/gemini-code-assist/auth/auth_success_gemini&sarp=1&scc=1&flowName=GlifWebSignIn&authuser',
  ].join('\n'));
  process.exitCode = 1;
}
