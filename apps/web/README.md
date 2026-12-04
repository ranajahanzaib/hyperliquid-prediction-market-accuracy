# Research web application

This Next.js application provides the browser interface for HIP-4 Settlement Research. It reads analytical results from the local Rust API; it does not access exchange accounts or place trades.

For requirements, data setup, and the full development workflow, see the [repository README](../../README.md) and [development guide](../../docs/development.md).

## Run the web app

Start the API with a built local warehouse, then run:

```sh
cd apps/web
API_PROXY_URL=http://127.0.0.1:8080 corepack pnpm dev
```

The application is available at `http://localhost:3000`.
