# Repository Agent Instructions (`tomo8812/AGY-ChatUI`)

This file applies **only** to the `tomo8812/AGY-ChatUI` repository.

## Core Design Principle

**AGY-ChatUI is a transparent ChatUI that never overrides or independently controls Antigravity's native behavior**（「Antigravity本来の挙動を一切独自制御しない透過的ChatUI」）.

- **Pass through native `agy` / ACP behavior faithfully**: Preserve Antigravity's native agent-turn semantics, Reactive Wakeup, background notifications, tool states, subagent lifecycles, and authentication without ChatUI-side state overrides, synthetic timers, or custom control logic; ChatUI may still queue outer user requests (`ExecutionScheduler`), manage external ACP process lifecycles (`IDLE_WORKER_MS`) for isolation and resource limits, and relay the exact native approval option selected by the user or the native cancellation. Never synthesize an approval choice, auto-grant a built-in tool, or rewrite permission rules on the chat path.
- **Temporary exception: PR #41**: Until the installed `agy` is upgraded and native MCP permission handling is verified, retain the isolated MCP compatibility shim. It may select an option already supplied by ACP only from a recognized MCP rule in the native `settings.json`; it neither writes policy nor supplies new choices. Otherwise relay the native request. Do not extend this exception to other judgment or execution.
- **Require all built-ins**: A ready chat has all packaged Skills, managed Rules and the fixed built-in MCP. They have no on/off switches. If creation, restoration, project refresh or dispatch cannot reach readiness, report a specific error with the next action. Keep recoverable native sessions and unsent input. Never infer turn ownership of a file from a shared workspace diff during native overlap.
- **Keep ChatUI strictly as a thin, transparent presentation and isolation layer**: Only handle multi-user workspace/process isolation, resource-bounded request queuing, user-configured ACP permission responses, UI rendering, persistence/replay, and transport — never alter, intercept, or re-interpret how Antigravity itself thinks, schedules internally, or executes.
- **Forward the saved agent mode at session creation**: When Antigravity advertises the saved profile `agentMode` as a supported choice, ChatUI may forward it once through native ACP `session/set_config_option` for a newly created session. Antigravity owns mode behavior and approval decisions. Restored sessions retain the mode Antigravity returns.
- **Disable telemetry for ChatUI-managed ACP processes**: Pass Antigravity's native `--disable-telemetry` flag whenever ChatUI starts `agy acp`. This launch policy is scoped to the ACP process. Google manages the account preference separately.

## Supported Display Targets

Optimize layout, typography, viewers, and controls strictly for the following standard screens. **Do not expand the target matrix** or spend effort adding workarounds for unsupported devices (such as Android phones/browsers, iPads/tablets, or unusual/foldable aspect ratios).

- **PC (Desktop / Laptop)**: Standard horizontal screens with common aspect ratios (**16:9**, **16:10**) and typical viewport resolutions (**1280×720**, **1366×768**, **1440×900**, **1920×1080**, **2560×1440**).
- **iPhone**: Modern iPhone portrait viewports (**~19.5:9** aspect ratio, **375×812** to **430×932** CSS px, e.g., iPhone SE/mini/Standard/Pro/Pro Max) in iOS Safari and standalone PWA mode.
- **UI Quality Standard**: Across all supported PC and iPhone screens, buttons, tabs, badges, and interactive controls must not awkwardly wrap text due to insufficient width, and content viewers (including landscape PDFs) must display cleanly without horizontal clipping.

## Pull Request Review Workflow

Whenever you create a Pull Request in this repository, follow these steps automatically without waiting for additional user instructions:

1. **Request review immediately after creating the PR**:
   ```bash
   gh pr comment <PR_NUMBER> --body "@pr-lens draw"
   ```
2. **Wait for the review and iterate until 0 findings**:
   - Monitor the PR's CI checks and PR Lens review comments.
   - If any findings or review comments are reported, fix them, push the updated commits to the PR branch, and re-run:
     ```bash
     gh pr comment <PR_NUMBER> --body "@pr-lens draw"
     ```
   - Repeat this cycle until the review completes with **0** findings.
