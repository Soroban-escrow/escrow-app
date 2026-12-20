# Dependency audit exceptions

The CI dependency audit is intentionally fail-closed for production
dependencies with high-severity advisories. If an upstream advisory needs a
temporary exception, add an entry to `pnpm-audit-allowlist.json` containing:

- `package`: the exact package name
- `advisory`: the advisory identifier
- `reason`: why the exception is acceptable temporarily
- `expiresAt`: an ISO-8601 date no later than 30 days away

An exception must include a remediation issue or pull request in its reason.
Remove the entry as soon as the dependency is upgraded or replaced. The weekly
scheduled CI run ensures exceptions do not silently outlive their review window.
The current allowlist is empty.
