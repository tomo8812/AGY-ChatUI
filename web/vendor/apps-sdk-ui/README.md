# AGY Apps SDK UI source package

Local source dependency derived from OpenAI Apps SDK UI v0.2.2 (MIT), official tag commit `5a30ccba75283dd826ee99dfc506d87fde420a9f`. Runtime TypeScript/TSX is from that source tag. CSS is the readable published v0.2.2 stylesheet source, with explicit body (original SDK layer) and answer surface (unlayered) scopes matching the v87 rendering contract; types are the published declarations. No upstream files are rewritten during application builds or installs. The app uses this one workspace package for all SDK imports.

The two CSS contexts are deliberate: normal host chrome keeps the official low-priority component layer so the application layout owns its buttons; the independent answer surface uses the same SDK rules at its original v87 answer precedence. These are source styles for one set of rendered component nodes, not a second rendered/overlay layer.

See LICENSE. Keep portals and interaction/accessibility fixes in source; do not patch installed modules.
