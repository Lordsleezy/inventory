# Floor mobile eyes

Cloud Agents use this to sign into Floor on a phone-sized screen, save screenshots, and sign out. Paul does not run it on his computer.

## Command

From the repo root on the cloud VM:

```bash
npx --yes -p playwright@1.66.0 node scripts/agent-eyes.mjs --path receive
```

Other screens:

```bash
npx --yes -p playwright@1.66.0 node scripts/agent-eyes.mjs --path receive,orders
npx --yes -p playwright@1.66.0 node scripts/agent-eyes.mjs --path item --sku 11123
```

Named paths: `receive`, `orders`, `inventory`, `item`, `locations`, `more`, `settings`. Default is `receive`.

## What the cloud VM already has

- Secrets, injected when the agent **starts**: `FLOOR_AGENT_USERNAME`, `FLOOR_AGENT_EMAIL`, `FLOOR_AGENT_PASSWORD`. An agent that was already running does not see secrets added later.
- Chromium from `.cursor/environment.json` `baseInstall` (`npx --yes playwright@1.66.0 install --with-deps chromium`). If launch says the browser is missing, run that install once, then rerun the command above. Keep the Playwright version the same in both places.

## Where it looks and where shots go

The Floor UI is https://admin.openboxindustries.com at 390×844 with touch, so the phone tab bar is what gets captured. https://inventoryobi.netlify.app is the functions host and has no login screen.

Screenshots and `result.json` are written to `/opt/cursor/artifacts/agent-eyes/`. Do not commit them. Do not print the password. Do not create another Floor user.
