# Tavily 官方文档与项目实现核对报告

- 核对日期：2026-12-30
- 项目版本：tavily-cloud-mcp 0.1.0（master @ 879e5a4，源码最后修改 2026-08-02）
- 依据：Tavily 官方文档站点 docs.tavily.com 的当前版本（含 changelog、各端点 API 参考、限流、请求头与 MCP 文档）
- 说明：本报告只记录核对结果与待决建议，不是已确认的开发需求；文中“建议”均为供决策的选项。
- 后续状态（2026-12-30）：已按结论完成官方 `/usage` 迁移、432 轮询恢复、`/usage` 429 退避、手动邮箱，完成 P1 三项更新与 P2 中已确认的参数补齐（Extract/Crawl/Research）；剩余事项见第四节。当前行为以 README 为准。

## 一、结论

1. **现有调用不会被破坏**：项目使用的 `/search`、`/extract`、`/crawl`、`/map`、`/research`、`/research/{request_id}` 端点、请求方法、鉴权方式（Bearer）与已用字段都仍在官方文档中，默认行为未变。项目不更新也能继续运行。
2. **有一批 2026 年 8 月之后的增量能力未覆盖**，主要是 Search 的新过滤/排序参数、Extract 的发布日期字段、Research 的附件与流式能力。属于“可选增强”，不是“必须先修”。
3. **有一处会削弱项目核心卖点的语义变化**：2026 年 11 月起限流按“组织/用户”维度共享，同一账户下的多个 API Key 共用一份 RPM 限额。项目的多密钥轮询在同账户多 Key 场景下无法再绕开 429，需要在 README 与面板提示中如实说明；跨账户的 Key 轮换仍然有效。
4. **一个可直接修的小问题**：`/research/{request_id}` 官方支持 `include_usage` 查询参数，项目查询状态时没有传，研究任务完成后的 credits 在调用记录里会显示未知。
5. **一个长期风险没有消失**：项目的实时额度查询依赖官网内部接口 `https://app.tavily.com/api/account` 和用户手动复制的 `appSession` Cookie，这不在官方公开 API 文档内；现在官方已有 `GET /usage`，但没有邮箱与重置周期字段。是否迁移属于产品取舍。

## 二、兼容性核对：现有实现仍然有效

| 检查项 | 项目实现 | 官方现状 | 结论 |
| - | - | - | - |
| 基础地址与鉴权 | `https://api.tavily.com` + `Authorization: Bearer <key>` | 相同（[API Headers](https://docs.tavily.com/documentation/api-headers)） | 一致 |
| Search 必填/已用参数 | `query`、`max_results`、`search_depth`、`topic`、`time_range`、`start_date`、`end_date`、`exact_match`、`include_domains`、`exclude_domains`、`include_answer`、`include_raw_content`、`include_images`、`include_image_descriptions`、`include_favicon`、`chunks_per_source`、`country`、`auto_parameters`、`include_usage` | 均仍存在，枚举值一致（[Search](https://docs.tavily.com/documentation/api-reference/endpoint/search)） | 一致 |
| Extract 已用参数 | `urls`、`query`、`chunks_per_source`、`extract_depth`、`include_images`、`include_favicon`、`format`、`timeout`、`include_usage` | 均仍存在，范围一致（[Extract](https://docs.tavily.com/documentation/api-reference/endpoint/extract)） | 一致 |
| Crawl / Map 已用参数 | `max_depth`(1-5)、`max_breadth`(1-500)、`limit`、`select_paths`、`select_domains`、`exclude_paths`、`exclude_domains`、`allow_external`、`timeout`(10-150) 等 | 范围与默认值一致（[Crawl](https://docs.tavily.com/documentation/api-reference/endpoint/crawl)、[Map](https://docs.tavily.com/documentation/api-reference/endpoint/map)） | 一致 |
| Research 已用参数 | `input`、`model`(mini/pro/auto)、`citation_format`、`output_length`、`include_domains`(≤20)、`exclude_domains`(≤20) | 均仍存在，范围一致（[Research](https://docs.tavily.com/documentation/api-reference/endpoint/research)） | 一致 |
| Research 状态查询 | GET `/research/{request_id}`，把 202 视为进行中 | 202 表示 pending/in_progress，200 表示 completed/failed（[Research Status](https://docs.tavily.com/documentation/api-reference/endpoint/research-get)） | 一致 |
| 错误码处理 | 401/429/432/433 触发停用与故障转移；429 读取 `Retry-After` | 429（带 `Retry-After`）、432（Key 或套餐额度超限）、433（PayGo 超限）含义未变 | 一致 |
| 深度研究工具开关 | 面板可关闭 research_create / research_get_status | 官方仍提供 Research 端点 | 不冲突 |

## 三、未覆盖的官方变更与能力

### 1. Search 新增参数（项目未暴露、未传递）

| 参数 | 作用 | 来源 |
| - | - | - |
| `include_domains_mode` | 取 `restrict`（默认，硬过滤）或 `prefer`（优先但不排除其他网站）；需同时提供 `include_domains`，否则 400 | 2026-08 变更日志、Search 参考 |
| `safe_search` | 过滤成人/不安全内容，默认 false；`fast`/`ultra-fast` 不支持 | 2026-08 变更日志、Search 参考 |
| `language` | 按语言加权（ISO 639-1 码或英文语言名） | 2026-08 变更日志、Search 参考 |
| `filter_by_language` | 按 `language` 严格过滤，未提供 `language` 时 400 | 2026-08 变更日志、Search 参考 |
| `max_age_hours` | 结果缓存最大年龄：1-720、0 表示总是实时抓取、-1 表示从不实时抓取；非付费计划高负载时可能返回 434 | 2026-10 变更日志、Search 参考 |
| `include_published_date` | 每条结果返回 `published_date`（beta；`topic=news` 自动开启） | Search 参考（变更日志未单独列出） |
| `filter_by_published_date` | 剔除发布日期超出时间窗或无法识别日期的结果；设为 true 会同时开启 `include_published_date` | Search 参考（变更日志未单独列出） |

另外，项目只把 `results`、`answer`、`images`、`usage` 原样返回；`results` 内的新字段（如 `published_date`、`id`）会随结果自动透传，但顶层新字段 `auto_parameters`、`response_time`、`request_id` 被丢弃（现状无害，是否保留由调用方需要决定）。

### 2. Extract / Crawl / Research 的参数缺口

- Extract：官方新增 `include_published_date`（beta，每条结果返回 `published_date`），项目未暴露（[Extract](https://docs.tavily.com/documentation/api-reference/endpoint/extract)）。
- Crawl：官方 `chunks_per_source`（1-5，需同时提供 `instructions`）在项目的 `TavilyCrawlParams` 与请求体里已有字段，但 MCP 工具 `web_crawl` 没有把它暴露给调用方，面板配置也未设置它（[Crawl](https://docs.tavily.com/documentation/api-reference/endpoint/crawl)）。
- Research：官方新增 `files` 参数（最多 5 个 `.txt`/`.md`/`.json` 文件，base64 内容，单文件与合计最多 80,000 词）让研究任务引用附件，项目未暴露；`stream: true` 的 SSE 流式研究、独立的 Streaming 端点也未接入；`output_schema` 在 `TavilyResearchParams` 类型与客户端请求体里已有，但 MCP 工具未暴露（[Research](https://docs.tavily.com/documentation/api-reference/endpoint/research)、[Research Streaming](https://docs.tavily.com/documentation/api-reference/endpoint/research-streaming)）。
- Extract 的 `urls` 官方限制数组 1-20 条，项目 MCP 工具未对数组长度设上限（小差异）。

### 3. 错误码与限流语义变化

- **新增 434（Flex tier capacity exceeded）**：非付费计划使用 `max_age_hours` 实时抓取且官方高负载时返回，属于临时容量限制，不是密钥问题。项目目前只把 401/429/432/433 视为可转移错误并停用密钥，434 会直接作为普通错误抛出（不会误停用密钥，这是合理的）；一旦项目支持 `max_age_hours`，应给出明确提示（官方建议稍后重试或不带 `max_age_hours`）。
- **限流改为按组织/用户共享（2026-11 生效）**：同一组织（个人账户即同一用户）下的全部 API Key 共用一份 RPM 限额，不再每 Key 一份。各档 RPM：免费 100、PAYG 1000、Project/Bootstrap/Startup 1000、Growth/Scale 1500、Enterprise 定制；端点另有上限：`/crawl` 100、`/map` 100、`/research` 20（[Rate Limits](https://docs.tavily.com/documentation/rate-limits)）。项目 README 中“多密钥轮询负载均衡/429 故障转移”的描述在同账户多 Key 场景下会误导使用者；跨账户 Key 仍可轮换。
- Crawl/Map 的 403 官方定义为“URL is not supported”，与密钥状态无关；项目当前将 403 直接抛出且不停用密钥，行为正确。
- 429 的 `Retry-After` 语义不变（项目已解析）；错误消息匹配不作为官方推荐做法，项目按状态码处理，符合建议。

### 4. 额度查询：官方 `/usage` 与项目内部接口

- 官方 `GET /usage`（Bearer API Key）：返回 `key`（该 Key 的 `usage`、`limit`、按端点分项）与 `account`（`current_plan`、`plan_usage`、`plan_limit`、`paygo_usage`、`paygo_limit` 及按端点分项）。该端点有独立限流：每 10 分钟 10 次（[Usage](https://docs.tavily.com/documentation/api-reference/endpoint/usage)、[Rate Limits](https://docs.tavily.com/documentation/rate-limits)）。响应示例不含邮箱、`last_reset`、`reset_cycle`。
- 项目使用官网内部接口 `https://app.tavily.com/api/account` + `appSession` Cookie，获取邮箱、套餐、`last_reset`、`reset_cycle` 等字段，并用它推算重置时间。该接口不在官方公开 API 参考中，属于未文档化依赖；Cookie 约 6 小时过期需自动续期，且每次官网账户查询的限流情况未知。
- 2026-01/05 的变更日志提到 `/usage` 可用于查询 Key 与账户用量，未承诺返回邮箱/重置周期。是否用官方 `/usage` 替代或作为兜底，需要产品取舍（见“待决定”）。

### 5. 请求头与新端点（可选）

- 可选请求头：`X-Project-ID`（按项目归集用量）、`X-Session-Id`（会话归因）、`X-Human-Id`（最终用户归因），项目均未发送（[API Headers](https://docs.tavily.com/documentation/api-headers)）。官方说明其 MCP 服务器会自动填充 `X-Session-Id`，自建网关可按需转发。
- 官方还提供 Logs API（付费计划，按请求查日志）、Feedback（beta）、Research Streaming、企业级 Key 管理端点。项目已有本地调用记录，不接入也不影响现有功能。
- 官方已提供托管远程 MCP（`https://mcp.tavily.com/mcp/`，支持 OAuth 与免 Key 快速体验）。这不影响本项目的接口兼容性，但会影响“是否需要自建”的定位判断；本项目仍独有的能力是多 Key 池、额度面板与自托管。

## 四、可执行的更新建议（2026-12-30 复核后排序；未确认部分仍为待决事项）

### 已完成

- 2026-12-30（提交 4360190）：额度查询迁移到官方 `/usage`，移除官网 Token/Cookie 与内部 `/api/account` 依赖；432 停用后的恢复改为定时/手动刷新 `/usage` 探测；每 30 分钟自动刷新；`/usage` 429 按 `Retry-After` 退避；README 补充同账户共享 RPM、一号一 Key 与手动邮箱说明；邮箱改为手动填写并迁移旧 `accountInfo.email`。
- 2026-12-30（P1）：Search 新增 7 个参数——`include_domains_mode`、`language`、`filter_by_language`、`max_age_hours`、`include_published_date`、`filter_by_published_date` 作为 `web_search` 工具参数（AI 可传），`safe_search` 作为面板参数（环境变量 `TAVILY_SAFE_SEARCH` 兜底）；`/research/{request_id}` 查询带 `include_usage=true`；Tavily 错误响应体 `detail.error` 透出，434 附加中文提示。
- 2026-12-30（P2 已确认项）：`web_extract` 新增 `include_published_date`；`web_crawl` 暴露 `chunks_per_source`（需配 `instructions`）；`research_create` 新增 `files` 附件（最多 5 个 `.txt`/`.md`/`.json`，base64）与 `output_schema`（工具层暴露）。

### 剩余事项（按重要程度）

| 优先级 | 事项 | 理由 | 来源 |
| - | - | - | - |
| P2 | 面板展示官方 `/usage` 已返回的分端点用量与单 Key 用量 | 数据已解析进快照但未展示 | 本报告三-4；2026-12-30 复核新增建议，**待确认** |
| P3 | 接入 Research Streaming（SSE 流式研究） | 改动量较大，当前调用方式非必需 | 本报告三-2、三-5 |
| P3 | 按需转发 `X-Project-ID` / `X-Session-Id` / `X-Human-Id` | 用量归因与官方 MCP 行为对齐，非功能必需 | 本报告三-5 |
| P3 | 评估 Logs API / Feedback | 官方已有、与现有本地调用记录部分重叠，非必需 | 本报告三-5 |

## 五、待用户决定的取舍（2026-12-30 复核）

1. 是否采纳剩余的复核新增建议：面板展示官方 `/usage` 已返回的分端点用量与单 Key 用量？
2. 已决定并落地：Search 新参数中 6 个按查询传入的参数给 `web_search`（AI），全局过滤策略 `safe_search` 放面板；研究状态查询带 `include_usage=true`；透出 Tavily 错误详情与 434 提示。
3. 已决定并落地：P2 中已确认的参数缺口已补齐（Extract `include_published_date`、Crawl `chunks_per_source`、Research `files` 与 `output_schema`）；面板展示分端点用量未确认、未实施。
4. 已决定并落地（4360190）：额度查询迁移到官方 `/usage`、去掉 Cookie/Token、432 改为 `/usage` 探测恢复、邮箱改为手动填写并迁移旧值、README 写明一号一 Key 与同账户共享 RPM。

## 六、来源

- 变更日志（含 2026-08 至 2026-11 条目）：https://docs.tavily.com/changelog  （Markdown：https://docs.tavily.com/changelog.md）
- Search API 参考：https://docs.tavily.com/documentation/api-reference/endpoint/search
- Extract API 参考：https://docs.tavily.com/documentation/api-reference/endpoint/extract
- Crawl API 参考：https://docs.tavily.com/documentation/api-reference/endpoint/crawl
- Map API 参考：https://docs.tavily.com/documentation/api-reference/endpoint/map
- Create Research Task：https://docs.tavily.com/documentation/api-reference/endpoint/research
- Get Research Task Status：https://docs.tavily.com/documentation/api-reference/endpoint/research-get
- Research Streaming：https://docs.tavily.com/documentation/api-reference/endpoint/research-streaming
- Usage：https://docs.tavily.com/documentation/api-reference/endpoint/usage
- Logs：https://docs.tavily.com/documentation/api-reference/endpoint/logs
- Rate Limits：https://docs.tavily.com/documentation/rate-limits
- Headers & Authentication：https://docs.tavily.com/documentation/api-headers
- Tavily MCP：https://docs.tavily.com/documentation/mcp
- 文档索引：https://docs.tavily.com/llms.txt
