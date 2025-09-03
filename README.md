# Nose Touch Detection (Web)

A static, client-side web app that replicates the notebook's functionality in the browser using MediaPipe Holistic JS.

## Local preview

1. Serve the `web/` directory with any static server.
2. Open the served URL and click Start; allow camera access.

Examples:
- Python 3: `python -m http.server 8080` then open http://localhost:8080/web/
- Node: `npx http-server -p 8080` then open http://localhost:8080

## Deploy to Cloudflare Pages

Option A — CLI (Wrangler):
1. Install Node 18+ and Wrangler: `npm i -g wrangler`
2. Login once: `wrangler login`
3. Deploy the folder: `wrangler pages deploy web --project-name nose-touch`

Option B — Connect a repo:
1. Push this project to a Git repository.
2. In Cloudflare Pages, create a project and connect the repo.
3. Build command: none
4. Build output directory: `web`

Notes:
- The app runs fully in-browser; no server compute required.
- Camera requires HTTPS (Pages provides HTTPS) or `http://localhost` when testing locally.
