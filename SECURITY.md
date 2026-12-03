# Security policy

Chess Guru is a learning application with invitation-code rooms. It is not an authenticated competitive chess service.

Please use this repository's **Security → Report a vulnerability** feature when it is enabled. Do not post credentials, private games, personal data or exploit details in public issues. If private reporting is not available, open a minimal issue asking for a private reporting channel without describing the vulnerability.

Use Node.js 24 or later, install from the lockfile, keep dependencies current and run the test suite after updates. Report the affected version/commit, a minimal local reproduction and the security impact. Only test systems you own or have permission to test.

Production deployments require HTTPS at a trusted reverse proxy and explicit APP_ORIGINS. Keep the backend behind that proxy, set network-level resource limits and monitoring, and use your normal private-network/firewall controls. Do not expose development instances through port forwarding.

Rooms use cryptographically random invitation codes and live socket membership. Canonical moves, clocks and game results are validated on the server; in-game analysis is private. Connections, payloads, rooms, analysis queues and caches have limits. Room data is in memory and is not a persistent personal account system. A disconnected participant's socket privileges are removed; reconnection is not account-based match recovery.

Completed-review and practice endpoints enforce ownership and recheck game state before returning information. This cannot prevent someone from using an unrelated external engine or another identity. Do not advertise the application as an anti-cheating or rated tournament platform.

The repository excludes local environment files, credentials, browser profiles, raw QA evidence and binaries. A clean dependency audit does not prove that all application vulnerabilities have been eliminated.
