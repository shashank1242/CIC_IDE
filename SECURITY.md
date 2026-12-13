# Security

CIC runs AI agents and terminals on your machine, so a security bug here can mean someone else gets a shell. Please report problems privately.

## Reporting a problem

Use **Security → Report a vulnerability** on the GitHub repository. Please don't open a public issue. Say what an attacker needs to have, what they get, and how to reproduce it.

Only the latest version on `main` gets fixes.

## What CIC protects against

- Other websites, other users of the same machine, and the network: they can't reach CIC without signing in.
- Repositories you open: nothing in them runs until you trust the project, and code shown in the page can't run scripts in it.
- Careless or mistaken agents: they can't approve their own work, weaken the tests unnoticed, or ship anything other than the code that was checked.

## What it does not protect against

- **An agent that sets out to attack you.** Agents run as your own user, so they can read and change whatever you can, CIC's files included. Use a separate user account or a container for agents you don't trust.
- **People you invite.** A member can type into terminals, which is a shell on the owner's machine.

## Known advisories that don't apply

`npm audit` reports DOMPurify through `monaco-editor` ([GHSA-qm7q-q8h9-jg8q](https://github.com/advisories/GHSA-qm7q-q8h9-jg8q), [GHSA-hrxw-jjj6-2g2j](https://github.com/advisories/GHSA-hrxw-jjj6-2g2j)). Both need the `SAFE_FOR_TEMPLATES` option, which the editor doesn't use. It also ships its own copy, so overriding the package would only hide the report.
