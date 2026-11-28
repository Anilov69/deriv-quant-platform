# Project Constitution: Deriv Quant Suite (`deriv-quant`)

## 1. Architecture & Strict Page Isolation
This is a React + TypeScript + Vite quantitative trading dashboard deployed on GitHub Pages via hash routing:
- Page 1: Main Terminal
- Page 2: Gap Engine
- Page 3: Mesh Hedge
- Page 4: Paroli Sniper (`#/paroli-sniper`)
- Page 5: Time Collar
- Page 6: Quant Desk (`#/quant-desk`)
- Page 7: Phoenix Engine (`#/phoenix-engine`)
- Page 8: Chrono-Vault (`#/chrono-vault`)

**Rule:** Never modify `src/App.tsx` or unrelated pages when fixing or upgrading a specific page. Run `git diff --stat` before every commit to confirm strict file isolation.

## 2. Non-Negotiable Deriv WebSocket Invariants
1. **Clean `contracts_for` Calls:** Always send `{ contracts_for: symbol, req_id: ++reqIdCounter }` ONLY. Never include `currency` or `product_type`.
2. **Staggered Feed Initialization:** Never burst simultaneous `ticks_history` calls across symbols. Stagger subscriptions by `350ms–400ms`, cache arrays in `useRef`, send `{ forget: subId }` on cleanup, and fall back to `{ ticks: symbol, subscribe: 1 }` on `RateLimit`.
3. **Barrier Hygiene:**
   - Standard `CALL` / `PUT` contracts: explicitly `delete payload.barrier` and `delete payload.barrier2`.
   - `ONETOUCH` / `NOTOUCH` contracts: sanitize offsets via `Math.abs(parseFloat(String(raw)))` before prefixing `+` or `-` (never `"-+0.42"`), enforce `offset >= pipSize * 20` (never `0.0005` Forex defaults), and `delete payload.barrier2`.
   - `ACCU` contracts: include `growth_rate` and `limit_order: { take_profit }`; omit `duration`, `duration_unit`, `barrier`, and `barrier2`.
4. **Live Ref Mirrors & Atomic Settlement Locks:** Mirror all UI controls (`isArmed`, symbols, stakes, modes) into `useRef` so `ws.onmessage` never reads stale React closures. Lock round/burst concurrency until all open contract IDs report `is_sold === 1`, and sum settled payouts from final contract responses rather than hardcoded estimates.

## 3. Pre-Push Gate
Always run `npx tsc --noEmit` and `npm run build` (0 errors required) before committing and pushing to `main`.
