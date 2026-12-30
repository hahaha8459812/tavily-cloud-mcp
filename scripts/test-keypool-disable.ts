import { TavilyKeyPool } from "../src/keyPool.js";
import { CallLog } from "../src/callLog.js";

/**
 * 密钥池统一禁用模型与官方 /usage 额度查询的行为测试。
 * 所有 Tavily HTTP 请求都用 fetch stub 拦截，不发起真实网络请求、不消耗额度。
 * 覆盖：
 * 1. 持久化停用状态在构造时恢复（到期自动变健康、未到期保留、永久停用保留）
 * 2. 官方 /usage 字段映射到概览（每 Key 用量、账户用量、剩余）
 * 3. 两个账户数据完全相同也不被合并（一号一 Key，不做账户去重）
 * 4. 432 停用后，/usage 仍耗尽则保持停用，/usage 显示恢复后自动重新启用
 * 5. Key 级限额仍用满时不自动启用；Key 级限额恢复后才启用
 * 6. /usage 返回 401 时永久停用该 Key
 */
function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`断言失败：${message}`);
  }
}

const KEY_A = "tvly-dev-pure-logic-test-key-0001";
const KEY_B = "tvly-dev-pure-logic-test-key-0002";

interface UsageOverrides {
  keyUsage?: number;
  keyLimit?: number | null;
  planUsage?: number;
  planLimit?: number;
  paygoUsage?: number;
  paygoLimit?: number | null;
  planName?: string;
}

/** 构造官方 GET /usage 的响应体 */
function usageBody(overrides: UsageOverrides = {}): Record<string, unknown> {
  const {
    keyUsage = 100,
    keyLimit = null,
    planUsage = 100,
    planLimit = 1000,
    paygoUsage = 0,
    paygoLimit = null,
    planName = "Researcher",
  } = overrides;
  return {
    key: {
      usage: keyUsage,
      limit: keyLimit,
      search_usage: 60,
      extract_usage: 30,
      crawl_usage: 0,
      map_usage: 10,
      research_usage: 0,
    },
    account: {
      current_plan: planName,
      plan_usage: planUsage,
      plan_limit: planLimit,
      search_usage: 60,
      extract_usage: 30,
      crawl_usage: 0,
      map_usage: 10,
      research_usage: 0,
      paygo_usage: paygoUsage,
      paygo_limit: paygoLimit,
    },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

interface RecordedRequest {
  url: string;
  method: string;
  authorization: string | null;
  body: string | null;
}

type FetchHandler = (request: RecordedRequest) => Response;

/** 临时替换全局 fetch 为 stub，结束后恢复 */
async function withFetchStub<T>(handler: FetchHandler, run: (requests: RecordedRequest[]) => Promise<T>): Promise<T> {
  const originalFetch = globalThis.fetch;
  const requests: RecordedRequest[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const request: RecordedRequest = {
      url,
      method: init?.method ?? "GET",
      authorization: new Headers(init?.headers).get("authorization"),
      body: typeof init?.body === "string" ? init.body : null,
    };
    requests.push(request);
    return handler(request);
  }) as typeof fetch;
  try {
    return await run(requests);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function assertRejects(run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
  } catch {
    return;
  }
  throw new Error("断言失败：期望调用抛出错误");
}

async function main(): Promise<void> {
  console.log("[测试 1] 停用状态在构造时恢复...");
  const now = Date.now();
  const expiredPool = new TavilyKeyPool([
    {
      key: KEY_A,
      disableState: { reason: "rate_limited", until: now - 1000, note: "已过期" },
    },
  ]);
  const expiredOverview = expiredPool.getUsageOverview().keys[0]!;
  assert(expiredOverview.health === "healthy", `已到期的停用应恢复健康，实际=${expiredOverview.health}`);

  const futureMs = now + 60_000;
  const quotaPool = new TavilyKeyPool([
    {
      key: KEY_A,
      disableState: { reason: "quota_exhausted", until: futureMs, note: "额度耗尽" },
    },
  ]);
  const quotaOverview = quotaPool.getUsageOverview().keys[0]!;
  assert(quotaOverview.health === "quota_exhausted", "未到期 quota_exhausted 应保留");
  assert(quotaOverview.disabledNote === "额度耗尽", "disabledNote 应透出");
  assert(quotaOverview.disabledUntil === futureMs, "disabledUntil 应透出");

  const disabledPool = new TavilyKeyPool([
    { key: KEY_A, disableState: { reason: "disabled", until: null, note: "PayGo 超限" } },
  ]);
  const disabledOverview = disabledPool.getUsageOverview().keys[0]!;
  assert(disabledOverview.health === "disabled", "永久停用应保留");
  assert(disabledOverview.disabledUntil === null, "永久停用 until 应为 null");
  console.log("[OK] 停用状态恢复逻辑通过");

  console.log("[测试 2] 官方 /usage 字段映射到概览...");
  await withFetchStub(
    (request) => {
      if (request.url.endsWith("/usage")) {
        return jsonResponse(usageBody());
      }
      throw new Error(`未预期的请求：${request.method} ${request.url}`);
    },
    async (requests) => {
      const pool = new TavilyKeyPool([KEY_A]);
      await pool.refreshUsage(true);
      const overview = pool.getUsageOverview();
      const item = overview.keys[0]!;
      assert(item.keyUsage === 100, `keyUsage 应为 100，实际=${item.keyUsage}`);
      assert(item.keyLimit === null, `keyLimit 应为 null，实际=${item.keyLimit}`);
      assert(item.keyRemaining === 900, `keyRemaining 应为 900，实际=${item.keyRemaining}`);
      assert(item.planUsage === 100, `planUsage 应为 100，实际=${item.planUsage}`);
      assert(item.planLimit === 1000, `planLimit 应为 1000，实际=${item.planLimit}`);
      assert(item.health === "healthy", "新密钥应健康");
      assert(item.disabledUntil === null && item.disabledNote === null, "健康密钥无停用说明");
      assert(overview.accounts.length === 1, "accounts 应有 1 条");
      assert(
        overview.accounts[0]!.planName === "Researcher" &&
          overview.accounts[0]!.planUsage === 100 &&
          overview.accounts[0]!.planLimit === 1000,
        `accounts 映射错误：${JSON.stringify(overview.accounts)}`,
      );
      const usageHit = requests.find((r) => r.url.endsWith("/usage"));
      assert(usageHit !== undefined, "应请求官方 /usage");
      assert(usageHit!.url === "https://api.tavily.com/usage", `URL 错误：${usageHit!.url}`);
      assert(usageHit!.method === "GET", `方法应为 GET，实际=${usageHit!.method}`);
      assert(usageHit!.authorization === `Bearer ${KEY_A}`, "应携带该 Key 的 Bearer 鉴权");
      assert(
        !requests.some((r) => r.url.includes("app.tavily.com")),
        "不应再请求官网内部 /api/account",
      );
      // 概览不再包含已移除的旧字段；邮箱字段保留但默认未填写
      assert(!("hasAccountToken" in item) && !("quotaResetAt" in item), "概览不应包含 Token/重置时间字段");
      assert(item.email === null, `未填写邮箱时 email 应为 null，实际=${item.email}`);
    },
  );
  console.log("[OK] 官方 /usage 映射通过");

  console.log("[测试 3] 相同账户数据的两个 Key 各占一条 accounts...");
  await withFetchStub(
    (request) => {
      if (request.url.endsWith("/usage")) {
        return jsonResponse(usageBody({ planUsage: 500, planLimit: 1000 }));
      }
      throw new Error(`未预期的请求：${request.method} ${request.url}`);
    },
    async () => {
      const pool = new TavilyKeyPool([KEY_A, KEY_B]);
      await pool.refreshUsage(true);
      const overview = pool.getUsageOverview();
      assert(overview.keys.length === 2, "应有两把 Key");
      assert(overview.accounts.length === 2, `两把 Key 应各占一条 accounts，实际=${overview.accounts.length}`);
      assert(
        overview.keys.every((k) => k.keyRemaining === 500),
        "两把 Key 的账户剩余都应为 500",
      );
    },
  );
  console.log("[OK] accounts 不折叠通过");

  console.log("[测试 4] 432 停用 → /usage 耗尽保持 → /usage 恢复自动启用...");
  await withFetchStub(
    (request) => {
      if (request.url.endsWith("/usage")) {
        return jsonResponse(usageBody({ planUsage: 1000, planLimit: 1000 }));
      }
      if (request.url.endsWith("/search")) {
        return jsonResponse({ detail: { error: "plan limit exceeded" } }, 432);
      }
      throw new Error(`未预期的请求：${request.method} ${request.url}`);
    },
    async () => {
      const pool = new TavilyKeyPool([KEY_A]);
      await pool.refreshUsage(true);
      await assertRejects(() => pool.search({ query: "quota test" }));
      let item = pool.getUsageOverview().keys[0]!;
      assert(item.health === "quota_exhausted", `432 后应额度耗尽，实际=${item.health}`);
      assert(item.disabledUntil === null, "不再按时间自动放行（until 为 null）");
      assert(
        item.disabledNote !== null && item.disabledNote.includes("官方 /usage"),
        `停用说明应提示等待官方用量恢复：${item.disabledNote}`,
      );
      // 仍然耗尽：保持停用
      await pool.refreshUsage(true);
      item = pool.getUsageOverview().keys[0]!;
      assert(item.health === "quota_exhausted", "用量未恢复时应保持停用");
    },
  );
  // 恢复阶段：/usage 显示 plan_usage 归零，手动刷新后自动重新启用
  let searchCalls = 0;
  let searchExhausted = false;
  await withFetchStub(
    (request) => {
      if (request.url.endsWith("/usage")) {
        return jsonResponse(
          searchExhausted
            ? usageBody({ planUsage: 1000, planLimit: 1000 })
            : usageBody({ planUsage: 0, planLimit: 1000 }),
        );
      }
      if (request.url.endsWith("/search")) {
        searchCalls++;
        if (searchExhausted) {
          return jsonResponse({ detail: { error: "plan limit exceeded" } }, 432);
        }
        return jsonResponse({ query: "recovered", results: [] });
      }
      throw new Error(`未预期的请求：${request.method} ${request.url}`);
    },
    async () => {
      const pool = new TavilyKeyPool([KEY_A]);
      searchExhausted = true;
      await assertRejects(() => pool.search({ query: "quota test" }));
      await pool.refreshUsage(true);
      assert(pool.getUsageOverview().keys[0]!.health === "quota_exhausted", "耗尽时应保持停用");
      // 模拟官方数据在重置后恢复
      searchExhausted = false;
      await pool.refreshUsage(true);
      assert(pool.getUsageOverview().keys[0]!.health === "healthy", "官方用量恢复后应自动重新启用");
      const result = await pool.search({ query: "after reset" });
      assert(result.results.length === 0, "恢复后搜索应成功返回");
      assert(searchCalls === 2, `搜索应只发起 2 次（前一次 432、后一次成功），实际=${searchCalls}`);
    },
  );
  console.log("[OK] 432 停用与恢复通过");

  console.log("[测试 5] Key 级限额仍用满时不自动启用...");
  let keyUsage = 100;
  await withFetchStub(
    (request) => {
      if (request.url.endsWith("/usage")) {
        return jsonResponse(
          usageBody({ keyUsage, keyLimit: 100, planUsage: 0, planLimit: 1000 }),
        );
      }
      if (request.url.endsWith("/search")) {
        return jsonResponse({ detail: { error: "key limit exceeded" } }, 432);
      }
      throw new Error(`未预期的请求：${request.method} ${request.url}`);
    },
    async () => {
      const pool = new TavilyKeyPool([KEY_A]);
      await assertRejects(() => pool.search({ query: "key limit test" }));
      await pool.refreshUsage(true);
      assert(
        pool.getUsageOverview().keys[0]!.health === "quota_exhausted",
        "Key 级限额仍用满时不应启用",
      );
      keyUsage = 50;
      await pool.refreshUsage(true);
      assert(
        pool.getUsageOverview().keys[0]!.health === "healthy",
        "Key 级限额恢复后应重新启用",
      );
    },
  );
  console.log("[OK] Key 级限额判断通过");

  console.log("[测试 6] /usage 返回 401 时永久停用...");
  await withFetchStub(
    (request) => {
      if (request.url.endsWith("/usage")) {
        return jsonResponse({ detail: { error: "Unauthorized" } }, 401);
      }
      throw new Error(`未预期的请求：${request.method} ${request.url}`);
    },
    async () => {
      const pool = new TavilyKeyPool([KEY_A]);
      await pool.refreshUsage(true);
      const item = pool.getUsageOverview().keys[0]!;
      assert(item.health === "disabled", `/usage 401 应永久停用，实际=${item.health}`);
      assert(item.keyUsage === null, "未成功查询时额度字段应为 null");
    },
  );
  console.log("[OK] /usage 401 处理通过");

  console.log("[测试 7] reenableKeyById / 默认健康态...");
  const rePool = new TavilyKeyPool([]);
  assert(rePool.addKey(KEY_A) === true, "添加密钥应成功");
  const keyId = rePool.getUsageOverview().keys[0]!.id;
  assert(rePool.getUsageOverview().keys[0]!.health === "healthy", "新密钥默认 healthy");
  assert(rePool.reenableKeyById(keyId) === true, "重新启用应返回 true");
  assert(rePool.reenableKeyById("nonexistent-id") === false, "不存在的密钥应返回 false");
  console.log("[OK] 重新启用与默认态通过");

  console.log("[测试 8] 手动邮箱/备注：设置、清除、构造恢复与持久化条目...");
  const emailPool = new TavilyKeyPool([]);
  assert(emailPool.addKey(KEY_A, null, null, "  owner@example.com ") === true, "带邮箱添加密钥应成功");
  let emailItem = emailPool.getUsageOverview().keys[0]!;
  assert(emailItem.email === "owner@example.com", `邮箱应去首尾空白，实际=${emailItem.email}`);
  assert(
    emailPool.getRawKeyEntries()[0]!.email === "owner@example.com",
    "持久化条目应包含邮箱",
  );
  assert(emailPool.updateKeyEmail(emailItem.id, "   ") === true, "清除邮箱应成功");
  emailItem = emailPool.getUsageOverview().keys[0]!;
  assert(emailItem.email === null, `空邮箱应清除，实际=${emailItem.email}`);
  assert(emailPool.updateKeyEmail(emailItem.id, "ops@example.com") === true, "设置邮箱应成功");
  assert(
    emailPool.getRawKeyEntries()[0]!.email === "ops@example.com",
    "更新后的邮箱应进入持久化条目",
  );
  assert(emailPool.updateKeyEmail("nonexistent-id", "x@example.com") === false, "不存在的密钥应返回 false");
  const emailRestored = new TavilyKeyPool([{ key: KEY_A, email: "legacy@example.com" }]);
  assert(
    emailRestored.getUsageOverview().keys[0]!.email === "legacy@example.com",
    "构造时应恢复已保存的邮箱",
  );
  console.log("[OK] 手动邮箱/备注通过");

  console.log("[测试 9] /usage 429 退避：冷却期内强制刷新跳过，冷却后恢复...");
  let usageCalls = 0;
  let usageLimited = true;
  await withFetchStub(
    (request) => {
      if (request.url.endsWith("/usage")) {
        usageCalls++;
        if (usageLimited) {
          return new Response(JSON.stringify({ detail: { error: "rate limited" } }), {
            status: 429,
            headers: { "Content-Type": "application/json", "Retry-After": "1" },
          });
        }
        return jsonResponse(usageBody({ planUsage: 250, planLimit: 1000 }));
      }
      throw new Error(`未预期的请求：${request.method} ${request.url}`);
    },
    async () => {
      const pool = new TavilyKeyPool([KEY_A]);
      await pool.refreshUsage(true);
      assert(usageCalls === 1, `首次刷新应请求一次 /usage，实际=${usageCalls}`);
      let item = pool.getUsageOverview().keys[0]!;
      assert(item.health === "healthy", "/usage 429 不应停用该 Key（不影响搜索调用）");
      assert(item.keyUsage === null, "首次 429 尚无用量数据");
      assert(
        item.usageCooldownUntil !== null && item.usageCooldownUntil > Date.now(),
        "429 后应记录退避截止时间",
      );
      // 冷却期内再次手动强制刷新：应跳过，不再请求 /usage
      await pool.refreshUsage(true);
      assert(usageCalls === 1, `冷却期内强制刷新不应再次请求 /usage，实际=${usageCalls}`);
      await new Promise((resolve) => setTimeout(resolve, 1100));
      usageLimited = false;
      await pool.refreshUsage(true);
      assert(usageCalls === 2, `冷却结束后应恢复请求，实际=${usageCalls}`);
      item = pool.getUsageOverview().keys[0]!;
      assert(item.keyUsage === 100, "退避结束后应写入最新 keyUsage");
      assert(item.planUsage === 250, "退避结束后应写入最新 planUsage");
      assert(item.usageCooldownUntil === null, "成功后应清除退避状态");
    },
  );
  console.log("[OK] /usage 429 退避通过");

  console.log("[测试 10] Search 新增参数透传到官方 /search...");
  await withFetchStub(
    (request) => {
      if (request.url.endsWith("/search")) {
        return jsonResponse({ query: "fresh ai news", results: [] });
      }
      throw new Error(`未预期的请求：${request.method} ${request.url}`);
    },
    async (requests) => {
      const pool = new TavilyKeyPool([KEY_A]);
      await pool.search({
        query: "fresh ai news",
        includeDomains: ["example.com"],
        includeDomainsMode: "prefer",
        language: "zh-cn",
        filterByLanguage: true,
        maxAgeHours: 24,
        includePublishedDate: true,
        filterByPublishedDate: true,
        safeSearch: true,
      });
      const searchRequest = requests.find((r) => r.url.endsWith("/search"));
      assert(
        searchRequest !== undefined && searchRequest.body !== null,
        "应发出带请求体的 /search",
      );
      const body = JSON.parse(searchRequest!.body!) as Record<string, unknown>;
      const expected: Record<string, unknown> = {
        include_domains_mode: "prefer",
        language: "zh-cn",
        filter_by_language: true,
        max_age_hours: 24,
        include_published_date: true,
        filter_by_published_date: true,
        safe_search: true,
      };
      for (const [key, value] of Object.entries(expected)) {
        assert(body[key] === value, `${key} 应透传为 ${JSON.stringify(value)}，实际=${JSON.stringify(body[key])}`);
      }
    },
  );
  console.log("[OK] Search 新增参数透传通过");

  console.log("[测试 11] 研究状态查询带 include_usage=true，credits 进入调用记录...");
  await withFetchStub(
    (request) => {
      if (request.url === "https://api.tavily.com/research/req-123?include_usage=true") {
        return jsonResponse({
          request_id: "req-123",
          status: "completed",
          content: "report",
          sources: [],
          usage: { credits: 16 },
        });
      }
      throw new Error(`未预期的请求：${request.method} ${request.url}`);
    },
    async (requests) => {
      const log = new CallLog(50);
      const pool = new TavilyKeyPool([KEY_A]);
      pool.setCallLog(log);
      const result = await pool.getResearchStatus("req-123");
      assert(result.usage?.credits === 16, "返回结果应包含 usage.credits");
      assert(
        requests.length === 1 &&
          requests[0]!.url === "https://api.tavily.com/research/req-123?include_usage=true",
        `查询状态应请求 /research/{id}?include_usage=true，实际=${requests[0]?.url}`,
      );
      const recent = log.getRecent();
      assert(recent.length === 1, "调用记录应有一条");
      assert(recent[0]!.credits === 16, `调用记录应记录 credits=16，实际=${recent[0]!.credits}`);
      assert(
        recent[0]!.success === true && recent[0]!.tool === "查询研究任务",
        `调用记录工具名或成功状态异常：${JSON.stringify(recent[0])}`,
      );
    },
  );
  console.log("[OK] 研究状态 include_usage 与审计 credits 通过");

  console.log("[测试 12] 错误详情透出与 434 提示，且不会误停用 Key...");
  await withFetchStub(
    (request) => {
      if (request.url.endsWith("/search")) {
        const body = request.body ? (JSON.parse(request.body) as { query?: string }) : {};
        if (body.query === "flex") {
          return jsonResponse(
            {
              detail: {
                error: "Live content fetching is temporarily unavailable on your plan due to high demand.",
              },
            },
            434,
          );
        }
        return jsonResponse({ detail: { error: "Invalid language value." } }, 400);
      }
      throw new Error(`未预期的请求：${request.method} ${request.url}`);
    },
    async () => {
      const pool = new TavilyKeyPool([KEY_A]);
      let flexMessage = "";
      try {
        await pool.search({ query: "flex", maxAgeHours: 0 });
      } catch (error) {
        flexMessage = error instanceof Error ? error.message : String(error);
      }
      assert(flexMessage.includes("HTTP 434"), `434 错误应保留状态码：${flexMessage}`);
      assert(
        flexMessage.includes("Live content fetching is temporarily unavailable"),
        `应透出官方 detail.error：${flexMessage}`,
      );
      assert(flexMessage.includes("max_age_hours"), `434 应提示可去掉 max_age_hours：${flexMessage}`);
      let badMessage = "";
      try {
        await pool.search({ query: "bad" });
      } catch (error) {
        badMessage = error instanceof Error ? error.message : String(error);
      }
      assert(
        badMessage.includes("HTTP 400") && badMessage.includes("Invalid language value."),
        `400 应透出官方详情：${badMessage}`,
      );
      assert(pool.getUsageOverview().keys[0]!.health === "healthy", "400/434 不应停用密钥");
    },
  );
  console.log("[OK] 错误详情与 434 提示通过");

  console.log("[测试 13] Extract include_published_date 透传...");
  await withFetchStub(
    (request) => {
      if (request.url.endsWith("/extract")) {
        return jsonResponse({ results: [], failed_results: [] });
      }
      throw new Error(`未预期的请求：${request.method} ${request.url}`);
    },
    async (requests) => {
      const pool = new TavilyKeyPool([KEY_A]);
      await pool.extract({ urls: ["https://example.com"], includePublishedDate: true });
      const body = JSON.parse(requests[0]!.body!) as Record<string, unknown>;
      assert(
        body.include_published_date === true,
        `include_published_date 应透传为 true，实际=${JSON.stringify(body.include_published_date)}`,
      );
      assert(body.include_usage === true, "include_usage 应保持为 true");
    },
  );
  console.log("[OK] Extract include_published_date 通过");

  console.log("[测试 14] Crawl chunks_per_source 透传...");
  await withFetchStub(
    (request) => {
      if (request.url.endsWith("/crawl")) {
        return jsonResponse({ base_url: "https://example.com", results: [] });
      }
      throw new Error(`未预期的请求：${request.method} ${request.url}`);
    },
    async (requests) => {
      const pool = new TavilyKeyPool([KEY_A]);
      await pool.crawl({
        url: "https://example.com",
        instructions: "find docs",
        chunksPerSource: 3,
      });
      const body = JSON.parse(requests[0]!.body!) as Record<string, unknown>;
      assert(
        body.chunks_per_source === 3,
        `chunks_per_source 应透传为 3，实际=${JSON.stringify(body.chunks_per_source)}`,
      );
    },
  );
  console.log("[OK] Crawl chunks_per_source 通过");

  console.log("[测试 15] Research files 与 output_schema 透传...");
  await withFetchStub(
    (request) => {
      if (request.url.endsWith("/research")) {
        return jsonResponse(
          {
            request_id: "req-456",
            created_at: "2026-12-30T00:00:00Z",
            status: "pending",
            input: "analyze",
            model: "mini",
          },
          201,
        );
      }
      throw new Error(`未预期的请求：${request.method} ${request.url}`);
    },
    async (requests) => {
      const pool = new TavilyKeyPool([KEY_A]);
      await pool.createResearch({
        input: "analyze",
        files: [{ name: "notes.md", data: "aGVsbG8=", type: "base64" }],
        outputSchema: {
          properties: { company: { type: "string", description: "name" } },
          required: ["company"],
        },
      });
      const body = JSON.parse(requests[0]!.body!) as {
        files?: Array<{ name?: string; data?: string; type?: string }>;
        output_schema?: { properties?: Record<string, unknown>; required?: string[] };
      };
      assert(
        body.files?.[0]?.name === "notes.md" &&
          body.files[0].data === "aGVsbG8=" &&
          body.files[0].type === "base64",
        `files 应透传，实际=${JSON.stringify(body.files)}`,
      );
      assert(
        body.output_schema?.properties?.company !== undefined &&
          body.output_schema.required?.[0] === "company",
        `output_schema 应透传，实际=${JSON.stringify(body.output_schema)}`,
      );
    },
  );
  console.log("[OK] Research files 与 output_schema 通过");

  console.log("[通过] 密钥池禁用模型与官方 /usage 测试全部通过");
}

void main().catch((error) => {
  console.error("[FAIL]", error);
  process.exit(1);
});
