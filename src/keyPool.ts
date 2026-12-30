import {
  TavilyClient,
  TavilyClientError,
  normalizeUsageSnapshot,
  type TavilyExtractParams,
  type TavilyExtractResponse,
  type TavilyCrawlParams,
  type TavilyCrawlResponse,
  type TavilyMapParams,
  type TavilyMapResponse,
  type TavilyResearchParams,
  type TavilyResearchCreatedResponse,
  type TavilyResearchStatusResponse,
  type TavilySearchParams,
  type TavilySearchResponse,
  type TavilyUsageSnapshot,
} from "./tavily.js";
import { createHash } from "node:crypto";
import type { ApiKeyEntry } from "./configStore.js";

/** 密钥停用原因（统一禁用模型：面板据此区分展示） */
export type DisableReason = "rate_limited" | "quota_exhausted" | "disabled";

/** 密钥的停用状态；null 表示健康可用 */
export interface KeyDisableState {
  reason: DisableReason;
  /** 自动恢复时间戳（毫秒）；为 null 表示不会按时间放行（永久停用需手动重新启用，额度耗尽需 /usage 确认恢复） */
  until: number | null;
  /** 面板展示说明（如"额度耗尽，等待官方 /usage 显示额度恢复后自动重新启用"） */
  note?: string;
}

/** 密钥健康状态（面板展示语义） */
export type KeyHealth = "healthy" | DisableReason;

/** 429 限流未返回 retry-after 响应头时的兜底停用时长 */
const RATE_LIMIT_FALLBACK_MS = 60_000;
/** 官方 /usage 返回 429 且无 Retry-After 响应头时的兜底退避时长 */
const USAGE_RATE_LIMIT_FALLBACK_MS = 60_000;
/** refreshUsage 节流窗口：get_key_usage 等非强制刷新在此窗口内复用最近结果，减少官网请求 */
const USAGE_REFRESH_THROTTLE_MS = 5 * 60 * 1000;
/** 密钥指纹长度（sha256 前 N 位 hex），用于面板安全引用 */
const KEY_ID_LENGTH = 16;
/** 脱敏展示：保留前缀长度 */
const KEY_MASK_PREFIX_LENGTH = 8;
/** 脱敏展示：保留后缀长度 */
const KEY_MASK_SUFFIX_LENGTH = 4;

interface PooledKey {
  apiKey: string;
  client: TavilyClient;
  /** 手动填写的邮箱/备注，仅用于面板区分账号；null 表示未填写 */
  email: string | null;
  /** 停用状态；null 表示健康 */
  disableState: KeyDisableState | null;
  /** 最近一次官方 /usage 查询快照；null 表示尚未成功查询 */
  usage: TavilyUsageSnapshot | null;
  /** /usage 429 后的退避截止时间戳（毫秒）；0 表示未退避。仅内存，不持久化 */
  usageBackoffUntil: number;
}

/** 规范化手动邮箱/备注：去首尾空白，空值视为未填写 */
function normalizeEmail(email: string | null | undefined): string | null {
  const trimmed = email?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * 多密钥轮询池。
 * - 按 round-robin 顺序选择健康密钥
 * - 错误触发停用（统一模型）：
 *   - 429 限流 → 按 retry-after 倒计时短期停用（无响应头兜底 60 秒）
 *   - 432 套餐额度耗尽 → 停用；由定时/手动刷新官方 /usage 探测到额度恢复后自动启用
 *   - 433 PayGo 超限 / 401 密钥无效 → 永久停用（仅手动重新启用）
 *   - 额度恢复（refreshUsage 探测到官方 /usage 中额度可用）自动解除停用
 * - 停用状态与最近一次官方 /usage 快照持久化到 config.json，容器重启后恢复
 * - refreshUsage 按 Key 调用官方 /usage（按“一号一 Key”设计，不做账户去重）
 */
export class TavilyKeyPool {
  private keys: PooledKey[];
  private nextIndex = 0;
  /** 进行中的全量额度刷新（并发调用合并为一次） */
  private refreshInFlight: Promise<void> | null = null;
  /** 最近一次成功刷新完成时间（节流用） */
  private lastRefreshAt = 0;
  /** 状态变化后的持久化回调（由 index.ts 接到 persistKeys） */
  private onPersist: (() => void) | null = null;
  /** 调用记录内存缓冲（可选注入；由 index.ts 提供，供面板"调用记录"页展示） */
  private callLog: import("./callLog.js").CallLog | null = null;

  /** 注入调用记录缓冲（仅内存，不持久化） */
  setCallLog(callLog: import("./callLog.js").CallLog): void {
    this.callLog = callLog;
  }

  constructor(apiKeyEntries: Array<ApiKeyEntry | string>) {
    this.keys = [];
    for (const entry of apiKeyEntries) {
      const apiKey = typeof entry === "string" ? entry : entry.key;
      const email = typeof entry === "string" ? null : normalizeEmail(entry.email);
      const disableState = typeof entry === "string" ? null : (entry.disableState ?? null);
      const usage = typeof entry === "string" ? null : normalizeUsageSnapshot(entry.usage);
      this.addKey(apiKey, disableState, usage, email);
    }
  }

  /** 池内密钥数量 */
  get size(): number {
    return this.keys.length;
  }

  /** 注册持久化回调：状态变化（停用/恢复/用量快照更新）时触发，用于落盘 config.json */
  setPersistCallback(callback: () => void): void {
    this.onPersist = callback;
  }

  /** 状态变更后触发持久化（异步安全：只负责通知，写入失败由调用方兜底） */
  private requestPersist(): void {
    this.onPersist?.();
  }

  /**
   * 新增一个密钥到池中。
   * 支持传入持久化的停用状态与官方 /usage 快照（用于重启恢复）。
   * 返回是否成功（重复或格式不合法不添加）。
   */
  addKey(
    apiKey: string,
    disableState: KeyDisableState | null = null,
    usage: TavilyUsageSnapshot | null = null,
    email: string | null = null,
  ): boolean {
    const trimmed = apiKey.trim();
    // Tavily API Key 以 tvly- 开头；格式校验失败时面板会收到明确错误
    if (!trimmed.startsWith("tvly-") || trimmed.length < 12) {
      return false;
    }
    if (this.keys.some((key) => key.apiKey === trimmed)) {
      return false;
    }
    // 重启恢复的停用状态若已过期则自动视为健康；until 为 null 的永久停用保留
    const restoredState = this.isStateExpired(disableState) ? null : disableState;
    this.keys.push({
      apiKey: trimmed,
      client: new TavilyClient(trimmed),
      email: normalizeEmail(email),
      disableState: restoredState,
      usage,
      usageBackoffUntil: 0,
    });
    return true;
  }

  /** 判断停用状态是否已过期（until 为 null 的永久停用永不过期） */
  private isStateExpired(state: KeyDisableState | null): boolean {
    return state !== null && state.until !== null && Date.now() >= state.until;
  }

  /** 获取全部密钥条目（含停用状态与官方 /usage 快照，供持久化到 config.json，注意敏感） */
  getRawKeyEntries(): Array<{
    key: string;
    email: string | null;
    disableState: KeyDisableState | null;
    usage: TavilyUsageSnapshot | null;
  }> {
    return this.keys.map((key) => ({
      key: key.apiKey,
      email: key.email,
      disableState: key.disableState,
      usage: key.usage,
    }));
  }

  /** 设置或清除指定密钥的手动邮箱/备注（空值表示清除），返回是否成功 */
  updateKeyEmail(keyId: string, email: string | null): boolean {
    const key = this.keys.find((item) => this.keyId(item.apiKey) === keyId);
    if (!key) {
      return false;
    }
    key.email = normalizeEmail(email);
    return true;
  }

  /** 判断密钥是否可用：无停用状态（健康）或停用已到期 */
  private isUsable(key: PooledKey): boolean {
    return key.disableState === null || this.isStateExpired(key.disableState);
  }

  /**
   * 按 round-robin 选择下一个可用密钥。
   * 从当前游标开始扫描一轮，跳过处于禁用期的密钥。
   * 若全部不可用则返回 null。
   */
  private pickNextUsableKey(): PooledKey | null {
    const total = this.keys.length;
    for (let offset = 0; offset < total; offset++) {
      const index = (this.nextIndex + offset) % total;
      const key = this.keys[index]!;
      if (this.isUsable(key)) {
        this.nextIndex = (index + 1) % total;
        return key;
      }
    }
    return null;
  }

  /**
   * 停用密钥（唯一停用入口）。
   * reason 决定面板展示与恢复方式；until 为 null 表示永久停用仅手动恢复。
   * 状态变化后触发持久化，保证重启不丢。
   */
  private setKeyDisabled(key: PooledKey, state: KeyDisableState): void {
    key.disableState = state;
    this.requestPersist();
  }

  /** 恢复密钥为健康状态（唯一恢复入口），状态变化后触发持久化 */
  private resetKeyHealth(key: PooledKey): void {
    if (key.disableState === null) {
      return;
    }
    key.disableState = null;
    this.requestPersist();
  }

  /** 429 限流：按 retry-after 倒计时短期停用 */
  private disableForRateLimit(key: PooledKey, retryAfterMs: number | null): void {
    const durationMs = retryAfterMs ?? RATE_LIMIT_FALLBACK_MS;
    const until = Date.now() + Math.max(durationMs, 1000);
    const seconds = Math.ceil((until - Date.now()) / 1000);
    this.setKeyDisabled(key, {
      reason: "rate_limited",
      until,
      note: `限流中，约 ${seconds} 秒后恢复`,
    });
    console.warn(`密钥 ${this.maskKey(key.apiKey)} 触发限流(429)，停用 ${seconds} 秒`);
  }

  /**
   * 432 套餐额度耗尽：停用并等待额度恢复。
   * 不再计算重置时间，由 refreshUsage 查询官方 /usage 发现额度可用后自动重新启用。
   * until 为 null 表示不会按时间自动放行（必须经由 /usage 确认恢复）。
   */
  private disableForQuotaExhausted(key: PooledKey): void {
    this.setKeyDisabled(key, {
      reason: "quota_exhausted",
      until: null,
      note: "额度耗尽，等待官方 /usage 显示额度恢复后自动重新启用",
    });
    console.warn(`密钥 ${this.maskKey(key.apiKey)} 套餐额度耗尽(432)，已停用并等待官方用量恢复`);
  }

  /** 433 PayGo 超限 / 401 密钥无效：永久停用，仅手动重新启用 */
  private disablePermanently(key: PooledKey, statusCode: number): void {
    const note = statusCode === 433 ? "PayGo 额度超限，调整上限后可手动重新启用" : "密钥无效，请更换密钥或手动重新启用";
    this.setKeyDisabled(key, {
      reason: "disabled",
      until: null,
      note,
    });
    console.warn(`密钥 ${this.maskKey(key.apiKey)} ${statusCode === 433 ? "PayGo 超限(433)" : "鉴权失败(401)"}，永久停用`);
  }

  /** 判断错误是否可转移（触发停用后切换到下一个密钥） */
  private isFailoverableError(error: unknown): boolean {
    if (!(error instanceof TavilyClientError)) {
      return false;
    }
    // 401 鉴权失败、429 限流、432 密钥额度超限、433 PayGo 超限
    return (
      error.statusCode === 401 ||
      error.statusCode === 429 ||
      error.statusCode === 432 ||
      error.statusCode === 433
    );
  }

  /** 按错误状态码执行对应的停用策略，返回错误是否已作为可转移错误处理 */
  private applyDisablePolicy(key: PooledKey, error: unknown): boolean {
    if (!(error instanceof TavilyClientError)) {
      return false;
    }
    switch (error.statusCode) {
      case 429:
        this.disableForRateLimit(key, error.retryAfterMs);
        return true;
      case 432:
        this.disableForQuotaExhausted(key);
        return true;
      case 433:
      case 401:
        this.disablePermanently(key, error.statusCode);
        return true;
      default:
        return false;
    }
  }

  /**
   * 在密钥池上执行一次带故障转移的 Tavily 调用。
   * 成功/最终失败都会输出一条审计日志（时间、工具、耗时、key 指纹、消耗 credits），
   * 用于追踪额度消耗来源与各 key 使用分布。
   * @param operation 针对某个 TavilyClient 执行的实际请求
   * @returns 请求结果
   * @throws 所有密钥都不可用或全部失败时抛出最后一个错误
   */
  private async executeWithFailover<T>(
    operation: (client: TavilyClient) => Promise<T>,
    operationName: string,
  ): Promise<T> {
    const attempted = new Set<PooledKey>();
    let lastError: Error | null = null;
    let lastKey: PooledKey | null = null;
    const startedAt = Date.now();

    for (let round = 0; round < this.keys.length; round++) {
      const key = this.pickNextUsableKey();
      if (!key) {
        break;
      }
      if (attempted.has(key)) {
        continue;
      }
      attempted.add(key);
      lastKey = key;

      try {
        const result = await operation(key.client);
        this.resetKeyHealth(key);
        this.logCallAudit(operationName, key, startedAt, result, null);
        return result;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (this.isFailoverableError(error)) {
          console.warn(
            `密钥 ${this.maskKey(key.apiKey)} ${operationName}返回可转移错误：${lastError.message}，切换到下一个密钥`,
          );
          this.applyDisablePolicy(key, error);
          continue;
        }
        throw error;
      }
    }

    this.logCallAudit(operationName, lastKey, startedAt, null, lastError);
    const message = lastError
      ? `所有密钥均不可用：${lastError.message}`
      : "密钥池中无可用密钥";
    throw new Error(message);
  }

  /** 输出一条 MCP 调用审计日志：时间/工具/耗时/key 指纹/消耗 credits（成功或失败）。
   *  若已注入 CallLog，则同步写入内存缓冲（供面板"调用记录"页展示，不持久化）。 */
  private logCallAudit(
    operationName: string,
    key: PooledKey | null,
    startedAt: number,
    result: unknown,
    error: Error | null,
  ): void {
    const keyMasked = key ? this.maskKey(key.apiKey) : "无可用密钥";
    const costMs = Date.now() - startedAt;
    if (error) {
      console.error(`[审计] ${operationName} 失败 | key=${keyMasked} | 耗时=${costMs}ms | 原因=${error.message}`);
      this.callLog?.add({
        tool: operationName,
        keyMasked,
        costMs,
        credits: null,
        success: false,
        error: error.message,
      });
      return;
    }
    const credits = extractCreditsFromResponse(result);
    const creditsText = credits !== null ? `${credits} credits` : "credits 未知";
    console.log(`[审计] ${operationName} 成功 | key=${keyMasked} | 耗时=${costMs}ms | 消耗=${creditsText}`);
    this.callLog?.add({
      tool: operationName,
      keyMasked,
      costMs,
      credits,
      success: true,
      error: null,
    });
  }

  async search(params: TavilySearchParams): Promise<TavilySearchResponse> {
    return this.executeWithFailover(
      (client) => client.search({ ...params, includeUsage: true }),
      "搜索",
    );
  }

  async extract(params: TavilyExtractParams): Promise<TavilyExtractResponse> {
    return this.executeWithFailover(
      (client) => client.extract({ ...params, includeUsage: true }),
      "提取",
    );
  }

  async crawl(params: TavilyCrawlParams): Promise<TavilyCrawlResponse> {
    return this.executeWithFailover(
      (client) => client.crawl({ ...params, includeUsage: true }),
      "爬取",
    );
  }

  async map(params: TavilyMapParams): Promise<TavilyMapResponse> {
    return this.executeWithFailover(
      (client) => client.map({ ...params, includeUsage: true }),
      "站点地图",
    );
  }

  async createResearch(
    params: TavilyResearchParams,
  ): Promise<TavilyResearchCreatedResponse> {
    return this.executeWithFailover(
      (client) => client.createResearch(params),
      "创建研究任务",
    );
  }

  async getResearchStatus(requestId: string): Promise<TavilyResearchStatusResponse> {
    return this.executeWithFailover(
      (client) => client.getResearchStatus(requestId),
      "查询研究任务",
    );
  }

  /**
   * 刷新所有密钥的官方 /usage 用量（节流：force 为 false 且最近刷新过则复用结果）。
   * - 每把 Key 各查一次官方 /usage（按“一号一 Key”设计，不做账户去重）
   * - 432 停用的密钥在检测到额度恢复后自动重新启用
   * - 已停用的密钥也会查询，用于探测额度是否恢复
   * 并发调用会合并为一次刷新，避免重复请求官方接口。
   */
  async refreshUsage(force = false): Promise<void> {
    if (this.refreshInFlight) {
      return this.refreshInFlight;
    }
    if (!force && this.lastRefreshAt > 0 && Date.now() - this.lastRefreshAt < USAGE_REFRESH_THROTTLE_MS) {
      return;
    }
    this.refreshInFlight = this.doRefreshUsage().finally(() => {
      this.refreshInFlight = null;
    });
    return this.refreshInFlight;
  }

  private async doRefreshUsage(): Promise<void> {
    // 至少一次查询成功才更新节流时间：全部失败时不冻结刷新窗口，避免额度长期停留在失败前状态
    let anySucceeded = false;
    await Promise.all(
      this.keys.map(async (key) => {
        // /usage 429 退避冷却中：自动与手动（force）刷新都跳过，避免继续触发官方限流
        if (Date.now() < key.usageBackoffUntil) {
          return;
        }
        try {
          const usage = await key.client.getUsage();
          anySucceeded = true;
          key.usage = usage;
          key.usageBackoffUntil = 0;
          // 额度恢复检测：仅额度耗尽（quota_exhausted）在探测到额度恢复后自动解除；
          // 限流是短时 RPM 问题与额度无关；401/433 永久停用需面板手动重新启用（密钥无效/超限不会自愈）
          if (
            key.disableState !== null &&
            key.disableState.reason === "quota_exhausted" &&
            this.hasQuotaRecovered(usage)
          ) {
            console.warn(`密钥 ${this.maskKey(key.apiKey)} 额度已恢复，自动重新启用`);
            this.resetKeyHealth(key);
          }
        } catch (error) {
          // /usage 返回 401 说明 Key 已无效：与业务请求一致，永久停用
          if (error instanceof TavilyClientError && error.statusCode === 401) {
            this.disablePermanently(key, 401);
            console.warn(
              `密钥 ${this.maskKey(key.apiKey)} 官方用量查询失败：`,
              error instanceof Error ? error.message : error,
            );
          } else if (error instanceof TavilyClientError && error.statusCode === 429) {
            // 官方 /usage 有独立限流（10 次/10 分钟）：按 Retry-After 退避，缺省 60 秒
            const backoffMs = Math.max(
              error.retryAfterMs ?? USAGE_RATE_LIMIT_FALLBACK_MS,
              1000,
            );
            key.usageBackoffUntil = Date.now() + backoffMs;
            console.warn(
              `密钥 ${this.maskKey(key.apiKey)} 官方 /usage 触发限流(429)，退避 ${Math.ceil(backoffMs / 1000)} 秒`,
            );
          } else {
            console.warn(
              `密钥 ${this.maskKey(key.apiKey)} 官方用量查询失败：`,
              error instanceof Error ? error.message : error,
            );
          }
        }
      }),
    );
    if (anySucceeded) {
      this.lastRefreshAt = Date.now();
    }
    // 用量快照更新后落盘，重启后首屏可展示上次结果
    this.requestPersist();
  }

  /**
   * 判断官方 /usage 数据是否显示额度可用。
   * 任一已生效的限额仍被用满（Key 级 / 套餐 / PayGo）都视为未恢复；
   * 限额为 null 或 <= 0 按“不限制”处理。
   */
  private hasQuotaRecovered(usage: TavilyUsageSnapshot): boolean {
    const { key, account } = usage;
    const keyHasRoom = key.limit === null || key.limit <= 0 || key.usage < key.limit;
    const planHasRoom = account.planLimit <= 0 || account.planUsage < account.planLimit;
    const paygoHasRoom =
      account.paygoLimit === null ||
      account.paygoLimit <= 0 ||
      account.paygoUsage < account.paygoLimit;
    return keyHasRoom && planHasRoom && paygoHasRoom;
  }

  /** 手动重新启用密钥（面板操作），返回是否成功 */
  reenableKeyById(keyId: string): boolean {
    const key = this.keys.find((item) => this.keyId(item.apiKey) === keyId);
    if (!key) {
      return false;
    }
    this.resetKeyHealth(key);
    return true;
  }

  /**
   * 获取密钥池额度概览（脱敏，数据来自官方 /usage）。
   * - keys：逐密钥使用情况，id 为密钥指纹用于安全删除。
   *   额度字段来自该 Key 最近一次官方 /usage 快照；尚未成功查询过时为 null。
   * - accounts：按密钥维度返回各自的账户套餐额度。按“一号一 Key”设计，不做同账户去重
   *   （数值完全相同的两个账户也会各占一条）。
   */
  getUsageOverview(): {
    accounts: Array<{ planName: string; planUsage: number; planLimit: number }>;
    keys: Array<{
      id: string;
      apiKeyMasked: string;
      email: string | null;
      keyUsage: number | null;
      keyLimit: number | null;
      keyRemaining: number | null;
      planUsage: number | null;
      planLimit: number | null;
      health: KeyHealth;
      disabledNote: string | null;
      disabledUntil: number | null;
      /** /usage 429 退避截止时间；未在退避则为 null（仅内存状态） */
      usageCooldownUntil: number | null;
    }>;
  } {
    const accounts: Array<{ planName: string; planUsage: number; planLimit: number }> = [];
    const keys = this.keys.map((key) => {
      const snapshot = key.usage;
      const account = snapshot?.account ?? null;
      if (snapshot && account) {
        accounts.push({
          planName: account.planName,
          planUsage: account.planUsage,
          planLimit: account.planLimit,
        });
      }
      // 展示层归一：停用状态已过期时（isUsable 已放行）按健康展示，避免面板状态滞后
      const displayState = this.isStateExpired(key.disableState) ? null : key.disableState;
      // 账户剩余：套餐上限 <= 0 视为无限/未知，剩余显示 null
      const remaining =
        account && account.planLimit > 0
          ? Math.max(account.planLimit - account.planUsage, 0)
          : null;
      return {
        id: this.keyId(key.apiKey),
        apiKeyMasked: this.maskKey(key.apiKey),
        email: key.email,
        keyUsage: snapshot ? snapshot.key.usage : null,
        keyLimit: snapshot ? snapshot.key.limit : null,
        keyRemaining: remaining,
        planUsage: account ? account.planUsage : null,
        planLimit: account ? account.planLimit : null,
        health: (displayState?.reason ?? "healthy") as KeyHealth,
        disabledNote: displayState?.note ?? null,
        disabledUntil: displayState?.until ?? null,
        usageCooldownUntil:
          key.usageBackoffUntil > Date.now() ? key.usageBackoffUntil : null,
      };
    });
    return { accounts, keys };
  }

  /** 按密钥指纹删除密钥，返回是否成功 */
  removeKeyById(keyId: string): boolean {
    const index = this.keys.findIndex((key) => this.keyId(key.apiKey) === keyId);
    if (index === -1) {
      return false;
    }
    this.keys.splice(index, 1);
    return true;
  }

  /** 计算密钥指纹（sha256 前 16 位），用于面板安全引用 */
  private keyId(apiKey: string): string {
    return createHash("sha256").update(apiKey).digest("hex").slice(0, KEY_ID_LENGTH);
  }

  /** 脱敏展示：保留前后缀，其余用星号隐藏 */
  private maskKey(apiKey: string): string {
    const prefix = apiKey.slice(0, KEY_MASK_PREFIX_LENGTH);
    const suffix = apiKey.slice(-KEY_MASK_SUFFIX_LENGTH);
    return `${prefix}****${suffix}`;
  }
}

/**
 * 从 Tavily 响应中安全提取消耗的 credits（响应体通常为 { usage: { credits: number }, ... }）。
 * 提取失败（结构不符）返回 null，不抛错，避免审计日志干扰正常调用。
 */
function extractCreditsFromResponse(result: unknown): number | null {
  if (typeof result !== "object" || result === null) {
    return null;
  }
  const usage = (result as { usage?: unknown }).usage;
  if (typeof usage !== "object" || usage === null) {
    return null;
  }
  const credits = (usage as { credits?: unknown }).credits;
  return typeof credits === "number" && Number.isFinite(credits) ? credits : null;
}
