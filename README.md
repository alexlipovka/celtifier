# bun-react-template

To install dependencies:

```bash
bun install
```

To start a development server:

```bash
bun dev
```

To run for production:

```bash
bun start
```

This project was created using `bun init` in bun v1.3.11. [Bun](https://bun.com) is a fast all-in-one JavaScript runtime.

## Deploy

Pushes to `main` run `.github/workflows/deploy.yml`: typecheck, test, `bun run build`, then publish `dist/` to GitHub Pages. Pages must be set to deploy from GitHub Actions (Settings → Pages → Source).
