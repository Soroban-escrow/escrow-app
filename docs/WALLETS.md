# Wallet adapters

The web app signs through a small wallet adapter registry (`apps/web/src/lib/wallet.ts`). Each adapter exposes `connect`, `signMessage`, and `signTransaction` and maps user-facing failures to `WalletUxError`.

## Built-in adapters

### Freighter
- Uses `@stellar/freighter-api`.
- Supports connect, SEP-53 message signing, and transaction signing.
- Requires the Freighter extension and the selected network to match the app passphrase.

### xBull
- Uses the browser `window.xBullSDK` bridge when the xBull extension is installed.
- Supports connect and transaction signing.
- `signMessage` is supported when the installed xBull bridge exposes `signMessage`; otherwise the app returns a clear "not supported in this version" error.
- Network selection is enforced by the passphrase attached to signing requests; if the wallet/network is mismatched the wallet rejects the request.
- Declined access/signing is reported as a normal wallet UX error (no raw exception leak).

## Adding another wallet

Register an adapter with `registerWalletAdapter` at startup:

```ts
registerWalletAdapter({
  id: 'mywallet',
  name: 'My Wallet',
  connect,
  signMessage,
  signTransaction,
});
```

Keep adapter errors user-safe by throwing `WalletUxError` for declines/missing extension cases.
