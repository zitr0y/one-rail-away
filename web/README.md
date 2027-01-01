# onestopeurope — web

The MapLibre client for [onestopeurope](https://onestopeurope.eu): pick a station, see
how far you can get by train — nonstopeurope with onestopeurope.

It shows every reachable station as a dot coloured by travel time, draws the lines, plans trips with several stops and
links to the ticket seller. Journeys come from the API in `../server`. How the map works:
[`../docs/architecture.md`](../docs/architecture.md).

## Dev commands

From this directory:

```sh
npm run dev     # start the Vite dev server
npm test        # run the vitest suite once
npm run build   # typecheck (tsc -b) and produce a production build
npm run lint    # oxlint
```

Or, from the repo root, `just dev` starts both the API (port 8000) and this dev
server together and stops both on Ctrl-C.
