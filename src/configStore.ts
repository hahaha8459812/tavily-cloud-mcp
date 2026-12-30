import { readFileSync, writeFileSync, renameSync, mkdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import type { TavilyUsageSnapshot } from "./tavily.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** 配置文件默认路径：项目根目录下的 config.json（可通过环境变量覆盖） */
export const CONFIG_FILE_PATH =
  process.env.CONFIG_FILE ?? path.resolve(__dirname, "..", "config.json");

/** config 文件缓存：mtime 变化时自动失效（L6），避免每次工具调用同步读盘 */
let configCache: { mtimeMs: number; config: AppConfig } | null = null;

/** 管理员账号凭据（password 存储为 scrypt 哈希，旧明文会在保存时自动迁移） */
export interface AdminCredentials {
  username: string;
  password: string;
}

/**
 * 池内密钥条目。
 * disableState 持久化停用状态（容器重启后恢复）；usage 持久化最近一次官方 /usage 查询快照
 * （重启后即可展示额度，无需等待首次刷新）。旧版本遗留的 accountToken/accountInfo 字段读取时忽略，
 * 并在启动后第一次落盘时自动清除。
 */
export interface ApiKeyEntry {
  key: string;
  /** 手动填写的邮箱/备注，仅用于面板区分账号（官方 /usage 不返回邮箱） */
  email?: string;
  disableState?: {
    reason: "rate_limited" | "quota_exhausted" | "disabled";
    until: number | null;
    note?: string;
  };
  usage?: TavilyUsageSnapshot;
}

/** config.json 的完整结构 */
export interface AppConfig {
  admin: AdminCredentials;
  /** 池内密钥列表（面板管理），可能为旧格式 string[]，读取时统一兼容 */
  apiKeys?: ApiKeyEntry[] | string[];
  /** MCP 通道鉴权配置（面板管理）；enabled 为 false 时等效未配置 */
  mcpAuth: {
    enabled: boolean;
    apiKey: string;
  };
  /** 是否启用高开销的深度研究工具（research_create/research_get_status）；
   * 关闭后 MCP 工具列表中不再注册这两个工具（面板开关控制） */
  researchEnabled: boolean;
  /** 面板登录 session 签名密钥（HMAC）；持久化到 config.json，重启后已发 token 仍有效 */
  sessionSecret?: string;
  /** 面板管控的 Search 参数（对应 config.ts 的 PanelSearchConfig 字段） */
  panelSearch: Record<string, unknown>;
  /** 面板管控的 Extract/Crawl 参数（对应 config.ts 的 PanelExtractCrawlConfig 字段） */
  panelExtractCrawl: Record<string, unknown>;
  /** 调用记录缓冲条数上限（持久化配置；记录本身仅存内存，重启清空） */
  callLogMaxEntries?: number;
}

/** scrypt 哈希前缀，用于识别新版密码格式 */
const SCRYPT_PREFIX = "scrypt$";
/** sha256 哈希长度（旧版格式，兼容校验用） */
const SHA256_HEX_LENGTH = 64;

const DEFAULT_CONFIG: AppConfig = {
  admin: {
    username: "admin",
    password: "admin123",
  },
  mcpAuth: {
    enabled: false,
    apiKey: "",
  },
  researchEnabled: true,
  panelSearch: {},
  panelExtractCrawl: {},
};

/**
 * 读取配置文件。
 * 保留 apiKeys 字段（H5 修复）：面板保存参数/改密走"读全量→改字段→写回"时不会丢密钥。
 * 文件不存在时返回默认配置（视为首次部署）；文件损坏时打告警日志并返回默认配置，
 * 避免静默以默认凭据对外服务而无人察觉（H2）。
 * 文件存在但缺少新版本必需字段时：自动补全并写回磁盘，保证 config.json 自愈为完整结构。
 */
export function loadConfig(): AppConfig {
  // 缓存命中（mtime 未变）直接返回，避免每次工具调用同步读盘（L6）
  if (configCache) {
    try {
      const currentMtime = statSync(CONFIG_FILE_PATH).mtimeMs;
      if (currentMtime === configCache.mtimeMs) {
        return configCache.config;
      }
    } catch {
      // statSync 失败（文件被删）则当作首次读取
    }
  }

  try {
    const raw = readFileSync(CONFIG_FILE_PATH, "utf8");
    const parsed = JSON.parse(raw) as Partial<AppConfig>;
    const config: AppConfig = {
      admin: parsed.admin ?? DEFAULT_CONFIG.admin,
      apiKeys: parsed.apiKeys,
      // 兼容旧版本 config.json：无 mcpAuth 字段时回退到关闭状态
      mcpAuth: parsed.mcpAuth ?? { enabled: false, apiKey: "" },
      // 兼容旧版本 config.json：无 researchEnabled 字段时默认启用（行为与之前一致）
      researchEnabled: parsed.researchEnabled ?? true,
      // 登录 session 签名密钥（可选，缺失时由 getOrCreateSessionSecret 生成）
      sessionSecret: parsed.sessionSecret,
      panelSearch: parsed.panelSearch ?? {},
      panelExtractCrawl: parsed.panelExtractCrawl ?? {},
      callLogMaxEntries: parsed.callLogMaxEntries,
    };
    // 文件存在但缺少必需字段时自动补全写回（旧版 config 升级为新结构，避免新旧字段混搭）；
    // 写回失败（如挂载卷只读）仅告警，不阻断本次读取，也不误报为配置文件损坏
    const missingRequiredField =
      parsed.admin === undefined ||
      parsed.mcpAuth === undefined ||
      parsed.researchEnabled === undefined ||
      parsed.panelSearch === undefined ||
      parsed.panelExtractCrawl === undefined;
    if (missingRequiredField) {
      try {
        saveConfig(config);
        // 写回后必须重新读盘：避免用写回前的旧 config 建立缓存（否则下次读仍是旧数据）
        const reread = JSON.parse(readFileSync(CONFIG_FILE_PATH, "utf8")) as Partial<AppConfig>;
        Object.assign(config, {
          admin: reread.admin ?? DEFAULT_CONFIG.admin,
          apiKeys: reread.apiKeys,
          mcpAuth: reread.mcpAuth ?? { enabled: false, apiKey: "" },
          researchEnabled: reread.researchEnabled ?? true,
          sessionSecret: reread.sessionSecret,
          panelSearch: reread.panelSearch ?? {},
          panelExtractCrawl: reread.panelExtractCrawl ?? {},
          callLogMaxEntries: reread.callLogMaxEntries,
        });
      } catch (error) {
        console.warn(
          `[配置] config.json 缺少字段自动补全写回失败：${error instanceof Error ? error.message : String(error)}，` +
            "本次仍在内存中使用默认值，下次读取将继续尝试补全",
        );
      }
    }
    try {
      configCache = { mtimeMs: statSync(CONFIG_FILE_PATH).mtimeMs, config };
    } catch {
      configCache = null;
    }
    return config;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") {
      // 文件不存在：首次部署，静默返回默认配置即可
      return { ...DEFAULT_CONFIG };
    }
    console.error(
      `[严重] 配置文件 ${CONFIG_FILE_PATH} 读取失败（${error instanceof Error ? error.message : String(error)}），` +
        "已回退到默认配置。若使用了默认密码 admin123 请立即修改，并检查配置文件权限与内容。",
    );
    return { ...DEFAULT_CONFIG };
  }
}

/** 读取配置中的密钥列表，兼容旧格式（纯字符串数组）与新格式（{key, disableState, usage} 对象） */
export function loadApiKeyEntries(): ApiKeyEntry[] {
  const appConfig = loadConfig();
  const rawEntries = appConfig.apiKeys ?? [];
  return rawEntries.map((entry) => {
    if (typeof entry === "string") {
      return { key: entry };
    }
    // 兼容旧版本：accountInfo.email 是之前官网内部接口返回的邮箱，
    // 迁移为手动邮箱保留（旧 accountToken/accountInfo 其余字段忽略并清除）
    const legacyEmail = (entry as unknown as { accountInfo?: { email?: unknown } }).accountInfo?.email;
    const email =
      typeof entry.email === "string"
        ? entry.email
        : typeof legacyEmail === "string"
          ? legacyEmail
          : undefined;
    return {
      key: entry.key,
      ...(email ? { email } : {}),
      disableState: entry.disableState,
      usage: entry.usage,
    };
  });
}

/**
 * 将配置写入文件（尝试原子写入 + 私有权限）。
 * 先写临时文件再 rename；若目标为 Docker 挂载卷等 rename 不原子的环境，
 * rename 失败时回退为直接写目标文件，保证功能可用（H4/M7）。
 */
export function saveConfig(config: AppConfig): void {
  mkdirSync(path.dirname(CONFIG_FILE_PATH), { recursive: true });
  const content = JSON.stringify(config, null, 2);
  try {
    const tmpPath = `${CONFIG_FILE_PATH}.tmp`;
    writeFileSync(tmpPath, content, { encoding: "utf8", mode: 0o600 });
    renameSync(tmpPath, CONFIG_FILE_PATH);
  } catch (error) {
    // 挂载卷/文件系统不支持原子 rename 时回退为直接写入
    console.warn(
      `原子写入 config.json 失败（${error instanceof Error ? error.message : String(error)}），回退为直接写入`,
    );
    writeFileSync(CONFIG_FILE_PATH, content, { encoding: "utf8", mode: 0o600 });
  }
  // 写入后使缓存失效，保证下次 loadConfig 读到最新值（L6）
  configCache = null;
}

/**
 * 获取面板登录 session 签名密钥：不存在时生成随机密钥并持久化到 config.json。
 * 密钥随配置文件持久化（挂载卷），重启后已签发的登录 token 依然有效，避免频繁重新登录。
 */
export function getOrCreateSessionSecret(): string {
  const config = loadConfig();
  if (config.sessionSecret && config.sessionSecret.length >= 32) {
    return config.sessionSecret;
  }
  const secret = crypto.randomBytes(32).toString("hex");
  config.sessionSecret = secret;
  saveConfig(config);
  return secret;
}

/**
 * 对密码生成 scrypt 哈希（随机盐 + 工作因子）。
 * 格式：scrypt$<salt_hex>$<hash_hex>
 */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 32).toString("hex");
  return `${SCRYPT_PREFIX}${salt}$${hash}`;
}

/**
 * 校验密码与存储值是否匹配。
 * 兼容三种存储格式：
 * - 新版 scrypt 哈希（优先）
 * - 旧版无盐 sha256（64 位 hex）
 * - 明文（历史遗留，初次保存时会自动迁移为 scrypt）
 */
export function verifyPassword(password: string, stored: string): boolean {
  if (stored.startsWith(SCRYPT_PREFIX)) {
    const parts = stored.slice(SCRYPT_PREFIX.length).split("$");
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      return false;
    }
    const [salt, expectedHash] = parts;
    const actualHash = crypto.scryptSync(password, salt, 32).toString("hex");
    return crypto.timingSafeEqual(Buffer.from(actualHash, "hex"), Buffer.from(expectedHash, "hex"));
  }
  if (stored.length === SHA256_HEX_LENGTH && /^[0-9a-f]{64}$/i.test(stored)) {
    const actualHash = crypto.createHash("sha256").update(password).digest("hex");
    return crypto.timingSafeEqual(Buffer.from(actualHash, "hex"), Buffer.from(stored, "hex"));
  }
  // 明文（历史遗留）
  return stored === password;
}

/** 判断存储的密码是否需要迁移为 scrypt（旧明文/sha256 时为 true） */
export function isPasswordOutdated(stored: string): boolean {
  return !stored.startsWith(SCRYPT_PREFIX);
}

/** 示例配置的占位密码：未修改时服务拒绝启动，强制用户先改密码 */
export const PLACEHOLDER_PASSWORD = "CHANGE_ME";

/** 检测存储的密码是否为示例占位密码（兼容明文/scrypt/sha256 三种存储形式） */
export function isPlaceholderPassword(stored: string): boolean {
  return stored === PLACEHOLDER_PASSWORD || verifyPassword(PLACEHOLDER_PASSWORD, stored);
}
