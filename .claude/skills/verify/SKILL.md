---
name: verify
description: Build/launch/drive recipe for verifying onestopeurope web and server changes in real browsers
---

# Verifying onestopeurope changes

## Launch

A fresh clone has no data. Two ways:

- **Web change only:** dev server against the live API. Save as `vite.live.mjs` outside the repo, then `npx vite --config <path>` in `web/`:

  ```js
  import react from "<repo>/web/node_modules/@vitejs/plugin-react/dist/index.js";
  export default { root: "<repo>/web", plugins: [react()], server: { port: 5199,
    proxy: { "/api": { target: "https://onestopeurope.eu", changeOrigin: true } } } };
  ```

- **Server change:** fill `data/out` (`just pipeline`, or copy a data set), then `just dev` (API 8000, web 5173).

## Drive (Python Playwright)

- Chrome: `uv run --no-project --with playwright python script.py`, launched with the installed Chrome as `executable_path`.
- Firefox and WebKit (Safari's engine): container `mcr.microsoft.com/playwright/python:v1.66.0-noble`,
  `pip install playwright==1.66.0`, run with `xvfb-run`. Headless Firefox on the PC has no WebGL.
- Check phone size (390 x 760, touch) and PC size, light and dark, zoomed out and close.
- `window.__map` exists only in dev builds. Ask it with `queryRenderedFeatures`, not through source internals.
- `evaluate()` must not return the map object: end with `; null`, otherwise it hangs while copying it.
- Collect `pageerror` and console errors. Don't wait for network idle, the pet train never stops moving.

Journey to walk: From "vienna", To "Salzburg", Book link, "Plan a trip with several stops", another stop, theme switch.

## Look at it

Pictures are fine and were needed: white strips and crowded lines only showed there. For a change in look, send Aaron
before and after pictures of the same place. For logic, state queries and API answers are enough.

## Gotchas

- Kill the server by process number. `pkill -f "uvicorn server.app"` also matches the shell it runs in.
- Measure search speed on the server, not on the PC.
- Load tests against the live site: short, and never while a refresh runs.
