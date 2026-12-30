const TAVILY_API_BASE_URL = "https://api.tavily.com";

/** Tavily API 请求客户端超时（毫秒），防止上游挂起导致调用永久阻塞 */
const TAVILY_REQUEST_TIMEOUT_MS = 30_000;

export type SearchDepth = "advanced" | "basic" | "fast" | "ultra-fast";
export type SearchTopic = "general" | "news" | "finance";
export type TimeRange = "day" | "week" | "month" | "year" | "d" | "w" | "m" | "y";

export interface TavilySearchParams {
  query: string;
  maxResults?: number;
  searchDepth?: SearchDepth;
  topic?: SearchTopic;
  timeRange?: TimeRange;
  startDate?: string;
  endDate?: string;
  exactMatch?: boolean;
  includeAnswer?: boolean | "basic" | "advanced";
  includeRawContent?: boolean | "markdown" | "text";
  includeImages?: boolean;
  includeImageDescriptions?: boolean;
  includeFavicon?: boolean;
  chunksPerSource?: number;
  includeDomains?: string[];
  excludeDomains?: string[];
  /** include_domains 的应用方式：restrict 仅列出的域名（默认），prefer 优先但不排除其他网站 */
  includeDomainsMode?: "restrict" | "prefer";
  /** 按语言加权搜索（ISO 639-1 码或英文语言名） */
  language?: string;
  /** 严格过滤与 language 不匹配的结果（需同时提供 language） */
  filterByLanguage?: boolean;
  /** 结果缓存最大年龄（小时）：1-720、0 总是实时抓取、-1 从不实时抓取 */
  maxAgeHours?: number;
  /** 每条结果返回 published_date（beta；topic=news 自动开启） */
  includePublishedDate?: boolean;
  /** 剔除无法识别发布日期或超出时间范围的结果（自动开启 includePublishedDate） */
  filterByPublishedDate?: boolean;
  /** 过滤成人/不安全内容；fast 与 ultra-fast 搜索深度不支持 */
  safeSearch?: boolean;
  country?: string;
  autoParameters?: boolean;
  /** 是否在响应中返回 usage（credits 消耗），供服务端审计记录使用 */
  includeUsage?: boolean;
}

export interface TavilyExtractParams {
  urls: string | string[];
  query?: string;
  chunksPerSource?: number;
  extractDepth?: "basic" | "advanced";
  includeImages?: boolean;
  includeFavicon?: boolean;
  /** 每条结果返回 published_date（beta） */
  includePublishedDate?: boolean;
  format?: "markdown" | "text";
  timeout?: number;
  includeUsage?: boolean;
}

export interface TavilyCrawlParams {
  url: string;
  instructions?: string;
  chunksPerSource?: number;
  maxDepth?: number;
  maxBreadth?: number;
  limit?: number;
  selectPaths?: string[];
  selectDomains?: string[];
  excludePaths?: string[];
  excludeDomains?: string[];
  allowExternal?: boolean;
  includeImages?: boolean;
  extractDepth?: "basic" | "advanced";
  format?: "markdown" | "text";
  includeFavicon?: boolean;
  timeout?: number;
  includeUsage?: boolean;
}

export interface TavilyMapParams {
  url: string;
  instructions?: string;
  maxDepth?: number;
  maxBreadth?: number;
  limit?: number;
  selectPaths?: string[];
  selectDomains?: string[];
  excludePaths?: string[];
  excludeDomains?: string[];
  allowExternal?: boolean;
  timeout?: number;
  includeUsage?: boolean;
}

export interface TavilyResearchParams {
  input: string;
  model?: "mini" | "pro" | "auto";
  outputSchema?: Record<string, unknown>;
  citationFormat?: "numbered" | "mla" | "apa" | "chicago";
  includeDomains?: string[];
  excludeDomains?: string[];
  outputLength?: "short" | "standard" | "long";
  /** 附件列表（最多 5 个 .txt/.md/.json 文件，data 为 base64 编码内容） */
  files?: TavilyResearchFile[];
}

/** 研究任务附件：文件名 + base64 内容 */
export interface TavilyResearchFile {
  name: string;
  data: string;
  type?: "base64";
}

export interface TavilyImage {
  url: string;
  description?: string;
}

export interface TavilySearchResult {
  title: string;
  url: string;
  content: string;
  score?: number;
  raw_content?: string;
  favicon?: string;
  images?: TavilyImage[];
  /** 仅 include_published_date 开启（或 topic=news）时返回；无法识别时为 null */
  published_date?: string | null;
  id?: string;
}

export interface TavilySearchResponse {
  query: string;
  answer?: string;
  images?: TavilyImage[];
  results: TavilySearchResult[];
  usage?: { credits: number };
  request_id?: string;
}

export interface TavilyExtractItem {
  url: string;
  title?: string;
  raw_content: string;
  images?: string[];
  favicon?: string;
  /** 仅 include_published_date 开启时返回；无法识别时为 null */
  published_date?: string | null;
}

export interface TavilyExtractResponse {
  results: TavilyExtractItem[];
  failed_results: { url: string; error: string }[];
  response_time?: number;
  usage?: { credits: number };
  request_id?: string;
}

export interface TavilyCrawlResponse {
  base_url: string;
  results: { url: string; raw_content: string; favicon?: string }[];
  response_time?: number;
  usage?: { credits: number };
  request_id?: string;
}

export interface TavilyMapResponse {
  base_url: string;
  results: string[];
  response_time?: number;
  usage?: { credits: number };
  request_id?: string;
}

export interface TavilyResearchCreatedResponse {
  request_id: string;
  created_at: string;
  status: string;
  input: string;
  model: string;
  response_time?: number;
}

export interface TavilyResearchStatusResponse {
  request_id: string;
  created_at?: string;
  status: string;
  content?: string | Record<string, unknown>;
  sources?: { title: string; url: string; favicon?: string }[];
  response_time?: number;
  /** 仅查询时带 include_usage=true 才返回 */
  usage?: { credits: number };
}

/** 官方 GET /usage 返回的单 Key 用量 */
export interface TavilyKeyUsage {
  /** 该 Key 本计费周期已用 credits */
  usage: number;
  /** 该 Key 的额度上限；null 表示该 Key 不单独限额（走所属账户的套餐额度） */
  limit: number | null;
  searchUsage: number;
  extractUsage: number;
  crawlUsage: number;
  mapUsage: number;
  researchUsage: number;
}

/** 官方 GET /usage 返回的所属账户用量 */
export interface TavilyAccountUsage {
  planName: string;
  planUsage: number;
  planLimit: number;
  paygoUsage: number;
  paygoLimit: number | null;
  searchUsage: number;
  extractUsage: number;
  crawlUsage: number;
  mapUsage: number;
  researchUsage: number;
}

/** 官方 /usage 查询结果快照（同时用于 config.json 缓存） */
export interface TavilyUsageSnapshot {
  key: TavilyKeyUsage;
  account: TavilyAccountUsage;
}

function asCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function asNullableLimit(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * 将官方 /usage 响应（或 config.json 中持久化的快照）规范化为 TavilyUsageSnapshot。
 * 缺少 key 或 account 对象时返回 null，由调用方决定报错或忽略。
 */
export function normalizeUsageSnapshot(raw: unknown): TavilyUsageSnapshot | null {
  if (typeof raw !== "object" || raw === null) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  const keyRaw = record.key;
  const accountRaw = record.account;
  if (
    typeof keyRaw !== "object" ||
    keyRaw === null ||
    typeof accountRaw !== "object" ||
    accountRaw === null
  ) {
    return null;
  }
  const k = keyRaw as Record<string, unknown>;
  const a = accountRaw as Record<string, unknown>;
  return {
    key: {
      usage: asCount(k.usage),
      limit: asNullableLimit(k.limit),
      searchUsage: asCount(k.search_usage),
      extractUsage: asCount(k.extract_usage),
      crawlUsage: asCount(k.crawl_usage),
      mapUsage: asCount(k.map_usage),
      researchUsage: asCount(k.research_usage),
    },
    account: {
      planName:
        typeof a.current_plan === "string" && a.current_plan.length > 0 ? a.current_plan : "unknown",
      planUsage: asCount(a.plan_usage),
      planLimit: asCount(a.plan_limit),
      paygoUsage: asCount(a.paygo_usage),
      paygoLimit: asNullableLimit(a.paygo_limit),
      searchUsage: asCount(a.search_usage),
      extractUsage: asCount(a.extract_usage),
      crawlUsage: asCount(a.crawl_usage),
      mapUsage: asCount(a.map_usage),
      researchUsage: asCount(a.research_usage),
    },
  };
}

export class TavilyClientError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number | null,
    public readonly body?: string,
    /** 429 限流响应的 retry-after 秒数；无该响应头时为 null */
    public readonly retryAfterMs: number | null = null,
  ) {
    super(message);
    this.name = "TavilyClientError";
  }
}

/** 解析 429 限流响应头 retry-after（秒数或 HTTP 日期），解析失败返回 null */
function parseRetryAfterMs(retryAfter: string | null): number | null {
  if (!retryAfter) {
    return null;
  }
  const seconds = Number(retryAfter);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return seconds * 1000;
  }
  const dateMs = Date.parse(retryAfter);
  return Number.isFinite(dateMs) ? Math.max(dateMs - Date.now(), 0) : null;
}

/**
 * 从 Tavily 错误响应体中提取可读说明。
 * 兼容官方常见结构：{detail:{error:string}}、{detail:string}、{error:string}，
 * 以及 422 校验错误的 detail 数组（[{loc, msg}]）。解析失败时退回截断后的纯文本。
 */
function extractErrorDetail(body: string): string | null {
  if (!body) {
    return null;
  }
  try {
    const parsed = JSON.parse(body) as { detail?: unknown; error?: unknown };
    const detail = parsed.detail;
    if (typeof detail === "string" && detail.trim().length > 0) {
      return detail.trim();
    }
    if (Array.isArray(detail)) {
      const messages = detail
        .map((item) => {
          if (typeof item !== "object" || item === null) {
            return null;
          }
          const record = item as { msg?: unknown; loc?: unknown };
          if (typeof record.msg !== "string") {
            return null;
          }
          const where = Array.isArray(record.loc) ? record.loc.join(".") : "";
          return where ? `${where}: ${record.msg}` : record.msg;
        })
        .filter((item): item is string => item !== null);
      if (messages.length > 0) {
        return messages.join("; ");
      }
    }
    if (detail && typeof detail === "object") {
      const nested = (detail as { error?: unknown }).error;
      if (typeof nested === "string" && nested.trim().length > 0) {
        return nested.trim();
      }
    }
    if (typeof parsed.error === "string" && parsed.error.trim().length > 0) {
      return parsed.error.trim();
    }
  } catch {
    // 非 JSON 响应体：退回纯文本说明
  }
  const text = body.trim();
  return text.length > 0 ? text.slice(0, 300) : null;
}

/** 统一构造带官方错误说明的异常文案；434 附加中文处理提示 */
function buildApiErrorMessage(prefix: string, status: number, body: string): string {
  const detail = extractErrorDetail(body);
  const hint =
    status === 434
      ? "（官方实时抓取容量不足：请稍后重试，或暂时去掉 max_age_hours 改用缓存）"
      : "";
  return `${prefix}：HTTP ${status}${detail ? `：${detail}` : ""}${hint}`;
}

export class TavilyClient {
  constructor(private readonly apiKey: string) {
    if (!apiKey) {
      throw new Error("Tavily API Key 不能为空");
    }
  }

  private async requestJson(
    path: string,
    options: { method?: string; body?: unknown } = {},
  ): Promise<unknown> {
    const response = await fetch(`${TAVILY_API_BASE_URL}${path}`, {
      method: options.method ?? "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: AbortSignal.timeout(TAVILY_REQUEST_TIMEOUT_MS),
    });

    const responseBody = await response.text();

    if (!response.ok) {
      throw new TavilyClientError(
        buildApiErrorMessage("Tavily API 请求失败", response.status, responseBody),
        response.status,
        responseBody,
        parseRetryAfterMs(response.headers.get("retry-after")),
      );
    }

    return responseBody ? JSON.parse(responseBody) : null;
  }

  async search(params: TavilySearchParams): Promise<TavilySearchResponse> {
    return (await this.requestJson("/search", {
      body: {
        query: params.query,
        // 兜底默认值：工具层的 zod schema 已定义默认值，
        // 此处保留默认以兼容不经工具层直接调用本客户端的情况
        max_results: params.maxResults ?? 5,
        search_depth: params.searchDepth ?? "basic",
        topic: params.topic,
        time_range: params.timeRange,
        start_date: params.startDate,
        end_date: params.endDate,
        exact_match: params.exactMatch,
        include_answer: params.includeAnswer,
        include_raw_content: params.includeRawContent,
        include_images: params.includeImages,
        include_image_descriptions: params.includeImageDescriptions,
        include_favicon: params.includeFavicon,
        chunks_per_source: params.chunksPerSource,
        include_domains: params.includeDomains,
        exclude_domains: params.excludeDomains,
        include_domains_mode: params.includeDomainsMode,
        language: params.language,
        filter_by_language: params.filterByLanguage,
        max_age_hours: params.maxAgeHours,
        include_published_date: params.includePublishedDate,
        filter_by_published_date: params.filterByPublishedDate,
        safe_search: params.safeSearch,
        country: params.country,
        auto_parameters: params.autoParameters,
        include_usage: params.includeUsage,
      },
    })) as TavilySearchResponse;
  }

  async extract(params: TavilyExtractParams): Promise<TavilyExtractResponse> {
    return (await this.requestJson("/extract", {
      body: {
        urls: params.urls,
        query: params.query,
        chunks_per_source: params.chunksPerSource,
        extract_depth: params.extractDepth ?? "basic",
        include_images: params.includeImages,
        include_favicon: params.includeFavicon,
        include_published_date: params.includePublishedDate,
        format: params.format ?? "markdown",
        timeout: params.timeout,
        include_usage: params.includeUsage,
      },
    })) as TavilyExtractResponse;
  }

  async crawl(params: TavilyCrawlParams): Promise<TavilyCrawlResponse> {
    return (await this.requestJson("/crawl", {
      body: {
        url: params.url,
        instructions: params.instructions,
        chunks_per_source: params.chunksPerSource,
        max_depth: params.maxDepth,
        max_breadth: params.maxBreadth,
        limit: params.limit,
        select_paths: params.selectPaths,
        select_domains: params.selectDomains,
        exclude_paths: params.excludePaths,
        exclude_domains: params.excludeDomains,
        allow_external: params.allowExternal,
        include_images: params.includeImages,
        extract_depth: params.extractDepth,
        format: params.format,
        include_favicon: params.includeFavicon,
        timeout: params.timeout,
        include_usage: params.includeUsage,
      },
    })) as TavilyCrawlResponse;
  }

  async map(params: TavilyMapParams): Promise<TavilyMapResponse> {
    return (await this.requestJson("/map", {
      body: {
        url: params.url,
        instructions: params.instructions,
        max_depth: params.maxDepth,
        max_breadth: params.maxBreadth,
        limit: params.limit,
        select_paths: params.selectPaths,
        select_domains: params.selectDomains,
        exclude_paths: params.excludePaths,
        exclude_domains: params.excludeDomains,
        allow_external: params.allowExternal,
        timeout: params.timeout,
        include_usage: params.includeUsage,
      },
    })) as TavilyMapResponse;
  }

  /** 查询官方 /usage：当前 Key 及其所属账户的本计费周期用量（不消耗 credits） */
  async getUsage(): Promise<TavilyUsageSnapshot> {
    const body = await this.requestJson("/usage", { method: "GET" });
    const snapshot = normalizeUsageSnapshot(body);
    if (!snapshot) {
      throw new Error("官方 /usage 响应格式异常");
    }
    return snapshot;
  }

  /** 创建研究任务，返回 request_id（异步，需轮询状态） */
  async createResearch(params: TavilyResearchParams): Promise<TavilyResearchCreatedResponse> {
    return (await this.requestJson("/research", {
      body: {
        input: params.input,
        model: params.model,
        output_schema: params.outputSchema,
        citation_format: params.citationFormat,
        include_domains: params.includeDomains,
        exclude_domains: params.excludeDomains,
        output_length: params.outputLength,
        files: params.files,
      },
    })) as TavilyResearchCreatedResponse;
  }

  /** 查询研究任务状态：200=完成/失败，202=处理中 */
  async getResearchStatus(requestId: string): Promise<TavilyResearchStatusResponse> {
    const response = await fetch(
      `${TAVILY_API_BASE_URL}/research/${encodeURIComponent(requestId)}?include_usage=true`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
        },
        signal: AbortSignal.timeout(TAVILY_REQUEST_TIMEOUT_MS),
      },
    );

    const responseBody = await response.text();

    if (!response.ok && response.status !== 202) {
      throw new TavilyClientError(
        buildApiErrorMessage("Tavily 研究任务查询失败", response.status, responseBody),
        response.status,
        responseBody,
        parseRetryAfterMs(response.headers.get("retry-after")),
      );
    }

    return JSON.parse(responseBody) as TavilyResearchStatusResponse;
  }
}
