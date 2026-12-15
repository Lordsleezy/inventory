# Agent eyes login

Staff account for Cursor agents to open Floor UI when asked.

- **Username:** `cursor-agent`
- **Email:** `cursor-agent@employees.floor.local`
- **Role:** manager (not owner)
- **Password:** `credentials.local.json` on the agent VM (gitignored)

## Cloud Agent secrets (so any future VM can sign in)
Add on the Cloud Agents Secrets page (not in chat):

| Name | Value |
|------|-------|
| FLOOR_AGENT_USERNAME | cursor-agent |
| FLOOR_AGENT_EMAIL | cursor-agent@employees.floor.local |
| FLOOR_AGENT_PASSWORD | (copy from credentials.local.json) |

## Usage
When Paul asks for UI eyes / fake receive walkthrough, sign into https://inventoryobi.netlify.app with those creds, screenshot, then sign out if done.
