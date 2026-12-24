# For coding agents

- Install with `npm ci` (Node >= 22.12), then `npm run typecheck && npm test`.
- `npm run demo` and `npm run test:network` need internet access to Horizon testnet and Friendbot. They create throwaway accounts and need no keys.
- `npm run demo` exits with code 1 if any network answer differs from the README table.
- Core code is in `src/core` and has no Node-only imports. Command-line entry points are in `src/cli`.
- Never point the demo or the network tests at mainnet. Only `npm run report` reads mainnet, and it sends no transactions.
