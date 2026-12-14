Website Url: https://wayfarer.linedlarch4.chatgpt.site/#trip/example-amalfi

## Plan a route locally

1. Use Node.js 22 or later. Copy `.env.example` to `.env` and set `MAPY_BROWSER_API_KEY` to your Wayfarer Mapy.com REST key.
2. In Mapy My Account, restrict the key's HTTP referers to `127.0.0.1:8787` for preview and your published domain for deployment. Allow raster tiles, suggestions, and routing under **Service Access**. The map key is browser-visible. [Mapy API key security](https://developer.mapy.com/my-account/api-key-security/)
3. Run `node banking/server.mjs` and open [the local Amalfi trip](http://127.0.0.1:8787/#trip/example-amalfi). Scroll below the itinerary to **Plan a route**. For bank sync setup, see [the banking guide](banking/README.md).

Static deployments read `dist/mapy-config.json`. Set its `key` field to the restricted browser key in the deployment copy. Keep private credentials in server configuration. The application stores each trip’s selected endpoints in the browser wallet.

Run `node --test` to check the local map configuration and asset serving.
