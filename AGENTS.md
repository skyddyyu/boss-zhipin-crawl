# Session Notes

## Goal
- 通过 Playwright 和 @playwright/mcp 模拟浏览器行为爬取 https://www.zhipin.com/ 招聘信息。

## Context
- Initialized pnpm project (`package.json`) with `@playwright/mcp@0.0.37` and `playwright@1.55.0` using pnpm.
- Downloaded Chromium binaries via `pnpm exec playwright install chromium`.
- Attempted to crawl https://www.zhipin.com via Playwright; site consistently returned security-check or loading pages (no `.job-card-wrapper` present).
- Investigated `@playwright/mcp` package internals and MCP SDK to understand available tools and connection patterns.

## Progress This Session
- Verified direct HTTP access (`curl`) returns only shell pages; Playwright sessions redirected to security check even with modified UA and anti-bot evasions.
- Tried sequential navigation (home → listings) and waiting strategies; still blocked and captured failure screenshot (later deleted).
- Downloaded and inspected front-end JS/CSS bundles to understand selectors; cleaned up temporary files afterward.
- Explored MCP server internals, attempted to instantiate InProcess transport; encountered version export issues due to Playwright 1.55 vs 1.56-alpha mismatch.
- Upgraded root dependency to `playwright@1.56.0-alpha-2025-09-06` so MCP internals match bundled tooling; pnpm reinstall completed successfully.
- Added `src/crawl-bosszhipin.js` to run an in-process MCP transport, connect a client, enumerate available Playwright browser tools, and execute a scripted homepage→listings flow.
- Forced Chromium-only execution with local browser assets/caches (`PLAYWRIGHT_BROWSERS_PATH`) and wrapped tool calls to capture structured diagnostics (page state JSON, network logs, snapshots).
- Script now checks for a local storage-state file (or `STORAGE_STATE_PATH`) and feeds it to MCP via isolated contexts when present; supplying a logged-in `storage-state.json` bypasses the slider and loads authenticated pages.
- Added `AUTO_CONTINUE` safeguard so scripted pauses only wait for input when a TTY is available; remote runs complete automatically.
- Implemented job list inspection helpers (scroll + evaluate `JOB_LIST_FUNCTION`) to log sample job cards once listings render.
- Optimized scrolling cadence: enlarged container/window scroll strides, shortened waits, and added "near-bottom" detection to stop promptly once the feed dries up (≈170s to capture ~300 jobs).
- 精简职位上限为单一 `--max` CLI 参数与 `MAX` 环境变量，在达到设定数量后可自动退出。
- 在 `package.json` 中提供 `pnpm run login` 与 `pnpm run crawl:frontend` 脚本，便于导出登录态和快速抓取前端岗位。

## Key Findings
- Direct `page.goto` requests trigger BOSS直聘 anti-bot protections redirecting to security checkpoints (now `/web/user/safe/verify-slider?callbackUrl=...`).
- `@playwright/mcp` depends on `playwright@1.56.0-alpha-2025-09-06` internally; aligning the root dependency to the same version unlocks access to `lib/mcp/sdk/*` helpers (e.g., `InProcessTransport`).
- In-process MCP client can now list and invoke Playwright browser tools without launching an external server, providing a reusable control surface for experiments.
- Without valid session cookies the site still redirects to the slider (`安全验证`), but with exported login storage state we can land directly on listings.
- Initial listing loads require scroll/idle time before `.job-card-wrapper` nodes appear; extraction helpers now capture up to 5 sample cards for debugging.
- Headless vs headful modes behave differently; current defaults favor headful (viewport=null) to mimic real browser profile.
- 调整后的滚动步长与接近底部检测在内容枯竭时可在 1~2 轮内退出；配合职位上限参数可精准控制采集规模。

## Pending Tasks
1. Harden authenticated session handling (detect login state, refresh storage state when expired, fall back to manual verification if sliders reappear mid-run).
2. Expand extraction logic to gather all job fields, persist results (e.g., JSON/CSV), and handle pagination (`next` button or infinite scroll).
3. Add resilience: configurable search keywords/cities, scroll heuristics, retry/backoff when network blocks occur.
4. Design long-running workflow (session refresh, storage, rate limiting) for production-scale crawling within anti-bot constraints.
5. 可选：在达到职位上限后自动执行清理（关闭浏览器、整理输出）并对采集量做校验告警。

## Misc
- Temporary downloaded assets (`job.css`, `job.js`, screenshots) were cleaned up; current repo has dependencies, `src/crawl-bosszhipin.js`, lockfile, packages, and this notes file.
