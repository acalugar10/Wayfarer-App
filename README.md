Website Url: https://wayfarer.linedlarch4.chatgpt.site/#trip/example-amalfi

## Plan a route locally

1. Use Node.js 22 or later. Copy `.env.example` to `.env` and set `MAPY_BROWSER_API_KEY` to your Wayfarer Mapy.com REST key.
2. In Mapy My Account, restrict the key's HTTP referers to `127.0.0.1:8787` for preview and your published domain for deployment. Allow raster tiles, suggestions, and routing under **Service Access**. The map key is browser-visible. [Mapy API key security](https://developer.mapy.com/my-account/api-key-security/)
3. Run `node banking/server.mjs` and open [the local Amalfi trip](http://127.0.0.1:8787/#trip/example-amalfi). Scroll below the itinerary to **Plan a route**. For bank sync setup, see [the banking guide](banking/README.md).

Static deployments read `dist/mapy-config.json`. Set its `key` field to the restricted browser key in the deployment copy. Keep private credentials in server configuration. The application stores each trip’s selected endpoints in the browser wallet.

Run `node --test` to check the local map configuration and asset serving.

## Fast EV car chargers

After planning a driving route, select **Find fast chargers**. Results include only publicly accessible car chargers with a recorded DC connector rated at least 150 kW, within 2 km of the route. Results are ordered by the highest power on the selected connector. Optional filters raise the minimum to 250 or 350 kW. Bicycle, scooter, AC, slower and unrated chargers are excluded.

The bundled European catalogue is a filtered snapshot of Open Charge Map contributor records, licensed CC BY 4.0. It records the export date, original source revision and last verification date where available. It includes contributor-owned records only (DataProviderID 1) to retain a single clear licence. Coverage may be incomplete and the snapshot is not live availability. Rated output is not a guarantee of charging speed in a particular car. Station details link to the original Open Charge Map record.

The map and driving routes still use Mapy. Rated charging lookup uses the bundled catalogue and works without a separate charging API key or live Overpass service. The route stays in the browser for this lookup.

To rebuild the catalogue from a current `openchargemap/ocm-export` checkout containing the European country directories, run `node scripts/build-fast-chargers.mjs /path/to/ocm-export`. Review the generated `dist/assets/fast-chargers.json` metadata and publish the app again. Attribution and export date are displayed beside the results.
