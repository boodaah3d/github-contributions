# Contribution stack

One page that shows every year of a GitHub profile's contributions, newest on top.
`public/index.html` is the page. `src/index.js` is the Worker that asks GitHub's GraphQL API for the data and caches each profile for an hour.

## Deploy

1. Create a GitHub personal access token at https://github.com/settings/personal-access-tokens.
   Choose public repositories (read-only) and add no other permissions.
2. From this folder:

   ```sh
   npx wrangler login
   npx wrangler deploy
   npx wrangler secret put GITHUB_TOKEN   # paste the token when asked
   ```

Add a custom domain under the Worker's Settings in the Cloudflare dashboard.
When the token expires, create a new one and run the `secret put` command again.

## Run locally

Put `GITHUB_TOKEN=your_token` in a file named `.dev.vars` (git ignores it), then run `npx wrangler dev`.

Link straight to a profile with `/?user=username`.
