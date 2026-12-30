import "dotenv/config";
import { TavilyKeyPool } from "../src/keyPool.js";

/**
 * 验证密钥池故障转移与官方 /usage 额度查询（会发起真实 Tavily 搜索请求并消耗少量额度）：
 * 1. 无效 key（401）+ 有效 key，搜索应自动切到有效 key
 * 2. 无效 key 触发立即永久停用（401），池内无可用密钥时全部调用失败
 * 3. 官方 /usage 额度查询概览（脱敏，不再需要 Token/Cookie）
 * 4. 官方用量快照随 getRawKeyEntries 持久化并可恢复
 */
async function main() {
  const validKeys = (process.env.TAVILY_API_KEYS ?? "").split(",").filter(Boolean);
  if (validKeys.length === 0) {
    throw new Error("未配置 TAVILY_API_KEYS");
  }

  console.log("[测试 1] 无效 key + 有效 key，故障转移...");
  const pool = new TavilyKeyPool(["tvly-invalid-key-for-test", ...validKeys]);
  const result = await pool.search({ query: "latest AI news", maxResults: 1 });
  if (result.results.length === 0) {
    throw new Error("搜索成功但无结果");
  }
  console.log(`[OK] 搜索成功，返回 ${result.results.length} 条，已自动切换到有效密钥`);
  console.log(`[OK] 密钥池大小: ${pool.size}`);

  console.log("[测试 2] 无效 key 立即永久停用（401）...");
  const badPool = new TavilyKeyPool(["tvly-invalid-key-for-test"]);
  let failedCount = 0;
  for (let i = 0; i < 5; i++) {
    try {
      await badPool.search({ query: "test" });
    } catch (error) {
      failedCount++;
      console.log(`  [i=${i}] 搜索失败: ${error instanceof Error ? error.message : error}`);
    }
  }
  if (failedCount !== 5) {
    throw new Error(`期望全部 5 次均失败，实际失败 ${failedCount} 次`);
  }
  console.log(`[OK] 全部 5 次均失败（${failedCount}），密钥池最终抛出无可用密钥错误`);

  console.log("[测试 3] 官方 /usage 额度查询概览（脱敏）...");
  const usagePool = new TavilyKeyPool(validKeys);
  await usagePool.refreshUsage(true);
  const overview = usagePool.getUsageOverview();
  console.log(`[OK] 概览: ${JSON.stringify(overview)}`);
  if (!Array.isArray(overview.keys) || !Array.isArray(overview.accounts)) {
    throw new Error(`概览结构异常，应包含 keys 与 accounts 数组：${JSON.stringify(overview)}`);
  }
  overview.keys.forEach((item, index) => {
    const raw = validKeys[index]!;
    const expectedPrefix = raw.slice(0, 8);
    const expectedSuffix = raw.slice(-4);
    if (!item.apiKeyMasked.startsWith(expectedPrefix) || !item.apiKeyMasked.endsWith(expectedSuffix)) {
      throw new Error(`脱敏格式异常：${item.apiKeyMasked}`);
    }
    console.log(`[OK] 密钥已脱敏: ${item.apiKeyMasked}`);
    if (item.keyUsage === null || item.planLimit === null) {
      throw new Error(`官方 /usage 未返回该 Key 的额度数据：${JSON.stringify(item)}`);
    }
  });
  if (overview.accounts.length !== validKeys.length) {
    throw new Error(
      `一号一 Key 时 accounts 应等于密钥数 ${validKeys.length}，实际 ${overview.accounts.length}`,
    );
  }
  console.log("[OK] 所有密钥均返回官方用量与套餐额度（无需 Token）");

  console.log("[测试 4] 官方用量快照持久化与恢复...");
  const entries = usagePool.getRawKeyEntries();
  const serialized = JSON.stringify(entries);
  if (serialized.includes("accountToken") || serialized.includes("accountInfo")) {
    throw new Error(`持久化条目不应再包含 Token/旧账户缓存字段：${serialized}`);
  }
  if (entries.some((entry) => entry.usage === null)) {
    throw new Error("刷新后持久化条目应包含 official usage 快照");
  }
  const restoredPool = new TavilyKeyPool(entries);
  const restoredOverview = restoredPool.getUsageOverview();
  if (restoredOverview.keys[0]?.keyUsage !== overview.keys[0]?.keyUsage) {
    throw new Error("从持久化条目恢复后 keyUsage 应一致");
  }
  console.log("[OK] 官方用量快照持久化并可恢复");

  console.log("[通过] 密钥池全部测试通过");
}

main().catch((error) => {
  console.error("[FAIL]", error);
  process.exit(1);
});
