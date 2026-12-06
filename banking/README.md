# Wayfarer bank sync

Use Node.js 22 or later. This single-user server listens only on this computer. Enable Banking authorizes users at their bank and returns a read-only account information session. Wayfarer never asks for bank passwords or card details.

1. Register a **Sandbox** application in the [Enable Banking Control Panel](https://enablebanking.com/sign-in/). Use `http://127.0.0.1:8787/api/bank/callback` as the exact redirect URL. Keep the application's signing key outside the project. Test the consent flow with the [Mock ASPSP](https://enablebanking.com/docs/api/sandbox/).
2. In the `wayfarer` source folder, create `banking.local.env` with these settings. Generate your own strong local access code, for example with `openssl rand -hex 24`.

   ```dotenv
   ENABLE_BANKING_APP_ID=your-app-id
   ENABLE_BANKING_PRIVATE_KEY_FILE="/absolute/path/to/your-key.pem"
   WAYFARER_ACCESS_CODE=your-generated-local-code
   ```

3. Run `node --env-file=banking.local.env banking/server.mjs` and open [Wayfarer on this computer](http://127.0.0.1:8787/). Existing trips can be moved from the standalone HTML using **My trips → Export wallet** and **Import wallet**. The backup contains tickets and expenses. Keep it private.
4. In a trip, open **Budget → Unlock bank sync** and enter the local code. Select **Connect bank**, authorize at your bank, then **Set import rules**. Choose an account and the inclusive dates to check. Enter approved merchants as printed on your bank statement. Booking references match automatically when the bank provides the reference in the payment details.
5. Keep the local server running for automatic checks every six hours. Wayfarer imports settled outgoing charges with a stable bank reference, ignores known recurring/direct debit markers, and skips ambiguous or unmatched charges. You can exclude an imported charge from its trip. Disconnect revokes further access while keeping imported expenses.

After sandbox consent Wayfarer opens **Budget** for the selected trip and shows test transactions under **Sandbox charges**. If several accounts were shared, choose one to see its charges. Check the purchases you want and select **Add selected expenses** to update the budget. Add sample transactions through Mock ASPSP in the Enable Banking Control Panel if the sandbox account is empty. Restart an already running Wayfarer server to load this update.

The browser provides trips and booking references to the local server for matching. Bank sessions and matched expenses are saved locally in the ignored `.banking-data/` folder. Server restart requires unlocking bank controls again. Imported spending is grouped by its original currency (EUR, RON, USD, GBP, or DKK).

For your own real bank account, register a separate **Production** application and follow Enable Banking's [linked-account activation process](https://enablebanking.com/docs/api/linked-accounts). Use the exact callback accepted by the Control Panel. If your bank performs the final callback on another device or refuses a loopback callback, this local version requires a reachable, registered HTTPS backend before that bank can be used. Keep the signing key and local access code out of source control and chat.
