# Tavily Cloud MCP

基于 Tavily API 的云端 MCP 服务器，支持多 API Key 轮询、实时额度查询与 Web 管理面板。

## 功能特性

- **MCP Server（Streamable HTTP）**：提供 `web_search` / `web_extract` / `web_crawl` / `web_map` / `research_create` / `research_get_status` / `get_key_usage` 共 7 个工具（深度研究为异步任务，拆为创建+查询两个工具，可在面板关闭）
- **多密钥轮询池**：round-robin 负载均衡，401/429/432/433 自动故障转移并停用问题密钥（429 按 retry-after 倒计时短期停用；432 额度耗尽停用，等官方 `/usage` 显示额度恢复后自动启用；433/401 永久停用），也可在面板手动操作。停用状态与最近一次官方用量快照持久化到 config.json，容器重启后恢复。按“一号一 Key”设计：Tavily 限流按账户共享，同一账户下增加 Key 不会提高每分钟请求上限
- **实时额度查询**：调用官方 `GET /usage`（按 Key 鉴权）获取该 Key 与所属账户的已用/总额度、PayGo 额度与分端点用量，无需任何 Cookie 或 Token；启动时预热，每 30 分钟自动刷新，面板「刷新额度」可手动触发。官方接口不返回邮箱与重置时间
- **Web 管理面板**：概览（密钥数量/健康状态/账户 Plan 用量进度条）、密钥管理（添加/删除）、参数配置（面板管控参数热修改，无需重启）、工具开关（可关闭高开销的深度研究工具）、修改面板密码
- **面板密码登录**：个人项目仅需密码，浏览器记住密码后自动登录
- **Docker 一键部署**：三阶段构建，config.json 卷挂载持久化

## 快速开始

### 方式一：Docker Compose（推荐）

```bash
git clone https://github.com/hahaha8459812/tavily-cloud-mcp.git
cd tavily-cloud-mcp
cp config.example.json config.json   # 必须手动复制（容器不会自动生成）
vim config.json                      # 必改 1 项：把 admin.password 的 CHANGE_ME 改成你自己的强密码
                                     # 可改：把 apiKeys 里的 tvly-your-real-api-key 换成真实 key（也可启动后在面板添加）
docker compose up -d
```

> **注意**：`config.example.json` 中面板密码为占位符 `CHANGE_ME`。若未修改，服务会**拒绝启动**并提示你补上密码——这是有意设计，避免默认凭据对外服务。容器也不会自动生成 config.json，必须先手动复制。

服务启动后：

- **管理面板**：http://localhost:8080/admin （用你在 config.json 里设置的密码登录）
- **MCP 端点**：http://localhost:8080/mcp
- **健康检查**：http://localhost:8080/health

> 说明：
> - `config.json` 是唯一的持久化配置文件（密钥、参数、账号密码），被 docker-compose 挂载为卷。
>   仓库提供 `config.example.json` 作为可复制范例；推荐启动后直接在面板"添加密钥"里管理。
> - 本项目不依赖 `.env` 文件，所有配置统一从 `config.json` 读取。
>   本地开发时仍可用 `npm start` + 环境变量（见下方"环境变量（可选）"）。
> - 容器以非 root 用户运行；若宿主机 config.json 权限过严导致保存失败，容器入口会自动尝试修正属主。

### 生产部署建议（安全）

服务默认使用**明文 HTTP**。若部署到公网，建议：

1. **前置 TLS 反向代理**（推荐 Caddy/Nginx）终止 HTTPS，再转发到本机 8080；
2. **开启 MCP 通道鉴权**（否则任何能访问 8080 的人都能调用搜索消耗你的 Tavily 额度）：
   - 面板「设置 → MCP 通道鉴权」打开开关并设置共享密钥，保存后**立即生效，无需重启**；
   - 开启后 MCP 客户端连接时需携带 `Authorization: Bearer <密钥>`；
   - 兼容旧方式：也可用环境变量 `MCP_API_KEY` 设置（config.json 未开启时兜底）；
3. 面板密码请在 config.json 中设置为强密码，不要在浏览器记住非本机使用的密码；
4. 数据库（config.json）含敏感凭据，确保宿主机文件权限仅本人可读。

## 更新镜像与容器

当仓库发布新版本后，按以下步骤升级（config.json 是卷挂载的，升级**不会丢失**密钥、额度快照、面板配置）：

```bash
# 1. 拉取最新代码
git pull

# 2. 重新构建镜像（自动编译后端 TypeScript + 前端 React）
docker compose build

# 3. 用新镜像重建容器并启动
docker compose up -d
```

> 说明：
> - `docker compose up -d` 检测到镜像变化时会自动用新镜像重建容器；若希望强制重建，加 `--force-recreate`。
> - 想完全不用构建缓存：`docker compose build --no-cache`。
> - 构建/启动排障：`docker compose logs -f tavily-cloud-mcp`；查看运行状态：`docker ps --filter "name=tavily-cloud-mcp"`。
> - 升级完成后打开管理面板确认登录正常、密钥仍在；首次升级旧版本时，`config.json` 缺失的新字段（如 `mcpAuth`、`researchEnabled`、`sessionSecret`）会在启动时自动补全，旧版本遗留的 `apiKeys[].accountToken` / `apiKeys[].accountInfo` 字段会在启动时自动清除。

## 环境变量（可选，本地开发用）

Docker 部署**不需要**环境变量文件，一切配置从 `config.json` 读取。以下环境变量仅在**本地直接运行**（`npm start`）时作为初始配置兜底使用：

| 变量 | 作用 |
|---|---|
| `PORT` | 服务端口，默认 8080 |
| `TAVILY_API_KEY` | 单个 Tavily API Key（兜底） |
| `TAVILY_API_KEYS` | 多 key 逗号分隔，启动时进入轮询池 |
| `TAVILY_INCLUDE_ANSWER` 等 | 面板管控参数的环境变量兜底（面板配置优先） |

**重要**：环境变量只作为"初始兜底"，且优先级**低于** `config.json`。启动后面板里的所有修改（增删密钥、改参数、改密码）都持久化到挂载的 `config.json`。

### 方式二：本地运行

```bash
npm install
cp .env.example .env
npm run build       # 编译后端
npm run build:web   # 构建管理面板前端
npm start           # 启动，默认端口 8080
```

## 配置说明

### 环境变量（`.env`）

以下环境变量仅作为本地直接运行（`npm start`）时的初始兜底，优先级**低于** `config.json`（面板里的修改始终持久化到 config.json）：

| 变量 | 说明 |
|---|---|
| `TAVILY_API_KEYS` | 逗号分隔的 Tavily API Key 列表（仅 config.json 无 apiKeys 时兜底） |
| `PORT` | 服务端口，默认 8080 |
| `CONFIG_FILE` | config.json 路径，默认项目根目录 |
| `MCP_API_KEY` | MCP 鉴权共享密钥（仅 config.json 的 mcpAuth.enabled 为 false 时兜底） |

### 密钥与额度

- **API Key**：`tvly-` 开头的 Tavily 密钥，多个 Key 自动轮询。设计前提是**一个账号一个 Key**：Tavily 的限流按账户共享，同一账户下增加 Key 不会提高请求上限；面板的账户用量合计按 Key 各自计为一条记录。
- **邮箱 / 备注（可选）**：官方 `/usage` 不返回邮箱，面板支持为每个 Key 手动填写邮箱或备注，仅用于展示与区分账号，不参与任何接口请求；卡片右上角编辑按钮可修改或清空，添加密钥时也可填写。首次升级时，旧版 config.json 中 `apiKeys[].accountInfo.email` 会自动迁移保留。
- **额度查询**：只使用官方 `GET https://api.tavily.com/usage`（Bearer API Key），返回该 Key 的用量上限、所属账户的套餐用量、PayGo 用量与分端点用量。**不需要**任何 Cookie、`appSession` Token，也不再请求官网内部接口。
- **自动刷新**：启动后异步预热，之后每 30 分钟刷新一次；面板点击「刷新额度」立即刷新。官方 `/usage` 的限流为每 10 分钟 10 次，当前节拍留有充足余量。
- **限流退避**：官方 `/usage` 返回 429 时，按响应头 `Retry-After`（缺省 60 秒）对该 Key 退避；冷却期内自动与手动刷新都跳过该 Key（保留上次用量数据、不影响正常搜索调用），冷却结束后自动恢复查询，面板会提示正在退避。
- **额度耗尽（432）后的恢复**：该 Key 会停用；之后每次额度刷新都会用官方 `/usage` 探测，一旦看到 `plan_usage < plan_limit`（且 Key 级限额与 PayGo 限额允许）就自动重新启用；也可在面板手动重新启用。官方免费额度在每个月的 1 号重置。
- 官方 `/usage` 不返回计费周期开始时间与重置周期，因此面板不展示重置信息。

### 面板管控参数

管理面板可统一配置（不对 AI 暴露，保存后立即生效）：

- **Search**：搜索深度（basic/advanced/fast/ultra-fast，积分 1/2/1/1）、附带 LLM 答案、原始内容、图片、站点图标、每来源片段数、国家加权、自动参数、安全搜索（过滤成人/不安全内容；fast 与 ultra-fast 搜索深度不支持，同时设置可能被官方拒绝）
- **Extract/Crawl**：提取深度、内容格式、图片、站点图标
- **工具开关**：可关闭高开销的深度研究工具（research_create / research_get_status，单次几十到上百积分）。关闭后 MCP 工具列表不再注册这两个工具；低开销工具（搜索/提取/爬取/地图）不受影响

`web_search` 还支持 AI 按每次查询传入的检索参数：`topic`、`time_range`、`start_date`/`end_date`、`exact_match`、`include_domains`/`exclude_domains`、`include_domains_mode`（restrict/prefer）、`language`、`filter_by_language`、`max_age_hours`（-1~720，0 总是实时抓取）、`include_published_date`、`filter_by_published_date`。其中 `include_domains_mode` 需同时提供 `include_domains`，`filter_by_language=true` 需同时提供 `language`，否则工具直接报错。Tavily 返回的 4xx/5xx 错误会把官方 `detail.error` 原文透出给调用方；434（实时抓取容量不足）会附带“稍后重试或去掉 max_age_hours”的提示。

`web_extract` 支持 `include_published_date`（每条结果返回发布日期）；`web_crawl` 支持 `chunks_per_source`（1-5，需同时提供 `instructions`，否则直接报错）；`research_create` 支持 `files` 附件（最多 5 个 `.txt`/`.md`/`.json` 文件，`data` 为 base64 内容）与 `output_schema`（要求结构化研究结果，必须包含 `properties`，可选 `required`）。

## 开发与测试

```bash
npm test        # 核心测试（集成/密钥池/边界/管理 API）
npm run test:tools  # 全工具真实调用测试
npm run test:hot    # 面板热修改测试
```

## 项目结构

```
├── src/               # 后端源码
│   ├── index.ts       # MCP Server + HTTP 路由 + 会话管理
│   ├── keyPool.ts     # 多密钥轮询池
│   ├── tavily.ts      # Tavily API 客户端 + 官方 /usage 额度查询
│   ├── adminApi.ts    # 管理面板 API + 登录鉴权 + 限流
│   ├── config.ts      # 面板参数读取/合并
│   └── configStore.ts # config.json 读写（原子写入 + scrypt 密码哈希）
├── web/               # 管理面板前端（React + AntD 暗色主题）
├── scripts/           # 测试与验证脚本
├── Dockerfile         # 三阶段构建
└── docker-compose.yml
```

## License

MIT
