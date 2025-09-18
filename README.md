# BOSS 直聘 信息采集 Crawl脚本

本仓库包含一个基于 Playwright MCP 的 BOSS 直聘招聘信息采集脚本 `src/crawl-bosszhipin.js`。脚本会驱动 Chromium 浏览器模拟真实用户行为（含滚动与停顿），抓取职位卡片信息并输出到 `data/` 目录下的 CSV 文件。

## 环境准备

1. **Node.js / pnpm**：建议 Node.js ≥ 18，使用 pnpm 作为包管理器。
2. **依赖安装**：
   ```bash
   pnpm install
   pnpm exec playwright install chromium
   ```
3. **浏览器缓存路径（可选）**：脚本会自动把 `PLAYWRIGHT_BROWSERS_PATH` 设置到 `~/Library/Caches/ms-playwright`（macOS）。如需自定义，可提前设置该环境变量。
4. **登录态（可选但强烈推荐）**：
   - 执行 `pnpm run save-state`（内部等价于下方命令）启动带存储导出的浏览器并完成手动登录：
     ```bash
     pnpm exec playwright open --browser=chromium --save-storage=storage-state.json https://www.zhipin.com/
     ```
   - 成功登录后请先退出/关闭 Playwright 打开的浏览器窗口，随后命令行会写出 `storage-state.json`。
   - 将生成的 `storage-state.json` 放到仓库根目录，或通过 `STORAGE_STATE_PATH` 指定路径复用。
   - 若缺少登录态，BOSS 直聘通常会跳转滑块验证，需要人工配合或者重新导出 cookies。

## 运行流程

1. 确保依赖和浏览器内核已安装。
2. 如提供登录态，先将 `storage-state.json` 准备好。
3. 在仓库根目录执行脚本（命令示例见下节）。
4. 运行过程中脚本会：
   - 打开主页 → 跳转到搜索列表；
   - 循环滚动并解析 `.job-card-wrapper` 等职位卡元素；
   - 达到设定的采集目标或检测到底部后停止；
   - 将结果写入 `data/boss-YYYYMMDD-HHmmss.csv`。
5. 若脚本提示“需要手动操作”，请在打开的浏览器完成验证后回车继续。设置 `AUTO_CONTINUE=true` 可在非交互环境中跳过手动阻塞。

## 命令行参数

脚本支持通过 CLI 指定搜索条件：

| 参数 | 说明 | 示例 |
| --- | --- | --- |
| `--query` | 关键词（默认 `前端开发`） | `--query="Java"` |
| `--city` | 城市，可填中文名、拼音别名或 6 位城市编码；`全国` 表示不限 | `--city=shanghai`、`--city=杭州` |
| `--salary` | 薪资筛选，可填 BOSS 直聘薪资代码（如 `405` 表示 `10-20K`）或常见别名（`不限`/`0k` 等） | `--salary=405` |
| `--max` | 最多采集的职位数量；达到后立即停止 | `--max=120` |

> 说明：CLI 参数均可写成 `--key=value` 或 `--key value`。

## 环境变量

| 变量 | 作用 |
| --- | --- |
| `QUERY`, `CITY`, `SALARY` | 等价于相应 CLI 参数，二者同时存在时以 CLI 为准 |
| `MAX` | 设定采集上限，与 CLI 参数互通 |
| `STORAGE_STATE_PATH` | 指定 Playwright storage state 路径，用于复用登录态 |
| `HEADLESS` | 设为 `true` 则使用无头模式，默认 `false`（有头） |
| `VIEWPORT` | 设置视窗尺寸，例如 `VIEWPORT=1365,768` |
| `USER_AGENT` | 自定义 UA；默认模拟 Chrome 120 |
| `AUTO_CONTINUE` | 设为 `true` 时遇到手动确认提示会自动继续 |
| `DEBUG_JOB_FIELDS` 等调试开关 | 设为 `true` 可输出附加调试信息（窗口键、接口、内嵌状态等） |

## 常用命令示例

```bash
# 0. 直接运行脚本抓取“前端开发”岗位
pnpm run crawl:frontend

# 1. 默认采集：关键词“前端开发”，全国范围
node src/crawl-bosszhipin.js

# 2. 指定关键词 + 城市（拼音别名）+ 采集上限
node src/crawl-bosszhipin.js --query="后端开发" --city=beijing --max=150

# 3. 指定中文城市名与薪资档位，限制 80 条
node src/crawl-bosszhipin.js --query="数据分析" --city=上海 --salary=405 --max=80

# 4. 通过环境变量控制（便于脚本/CI 调用）
CITY=shenzhen SALARY=403 MAX=60 node src/crawl-bosszhipin.js

# 5. 无头模式下运行，并指定自定义 storage state 路径
HEADLESS=true STORAGE_STATE_PATH=/path/to/state.json node src/crawl-bosszhipin.js --query="测试开发"
```

## 输出结果

- CSV 文件保存在 `data/` 目录，命名格式为 `boss-YYYYMMDD-HHmmss.csv`。
- 字段包含：职位名称、薪资（原始及解析后）、地点、经验、学历、公司、标签、职位链接、公司链接等。
- 同时会维护 `fixtures/salary-glyph-map.json`（用于薪资字体映射），首次运行后自动生成。

## 调试与排障

- 若命令行长时间停留在验证页面，请检查是否提供有效登录态，或手动滑动验证后按提示继续。
- 可以设置 `DEBUG_JOB_FIELDS=true` 或 `DEBUG_JOB_API=true` 观察页面结构与接口请求，便于调整选择器。
- `MAX` 可以用来做快速抽样，验证脚本正常后再去掉限制以抓取更多数据。
- 若 Playwright 报浏览器缺失，请重新执行 `pnpm exec playwright install chromium`。

## 免责声明

请遵守目标网站的使用条款及相关法律法规。该脚本仅用于技术研究与学习，请勿用于任何未经授权的采集活动。
