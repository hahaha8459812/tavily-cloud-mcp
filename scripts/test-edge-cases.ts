import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  delay,
  waitForServer,
  startServerProcess,
  stopServerProcess,
} from "./test-utils.js";

/**
 * 验证审计修复的边界行为：
 * 1. 未知 sessionId 的 POST 返回 404
 * 2. 超大请求体被拒绝
 * 3. 非法 JSON body 返回 400（而非 500）
 */
async function main() {
  const serverProcess = startServerProcess();
  let client: Client | null = null;

  try {
    const healthUrl = "http://127.0.0.1:8080/health";
    if (!(await waitForServer(healthUrl, 15000))) {
      throw new Error("服务器未就绪");
    }

    const baseUrl = "http://127.0.0.1:8080/mcp";

    // 测试 1：未知 sessionId 的 POST 应返回 404
    console.log("[测试 1] 未知 sessionId 的 POST 应返回 404...");
    const res404 = await fetch(baseUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "Mcp-Session-Id": "non-existent-session",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    if (res404.status !== 404) {
      throw new Error(`期望 404，实际 ${res404.status}`);
    }
    console.log(`[OK] 未知 sessionId 返回 404`);

    // 测试 2：非法 JSON body 应返回 400
    console.log("[测试 2] 非法 JSON body 应返回 400...");
    const res400 = await fetch(baseUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{invalid json",
    });
    if (res400.status !== 400) {
      throw new Error(`期望 400，实际 ${res400.status}`);
    }
    console.log(`[OK] 非法 JSON 返回 400`);

    // 测试 3：超大请求体应被拒绝（不返回 500）
    console.log("[测试 3] 超大请求体应被拒绝...");
    const hugeBody = JSON.stringify({ data: "x".repeat(2 * 1024 * 1024) });
    const resHuge = await fetch(baseUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: hugeBody,
    });
    if (resHuge.status === 500) {
      throw new Error("超大请求体不应返回 500");
    }
    console.log(`[OK] 超大请求体被拒绝，状态码 ${resHuge.status}`);

    // 测试 4：正常 MCP 链路仍然工作（回归确认）
    console.log("[测试 4] 正常 MCP 连接仍然工作...");
    const transport = new StreamableHTTPClientTransport(new URL(baseUrl));
    client = new Client(
      { name: "tavily-edge-test", version: "0.0.1" },
      { capabilities: {} },
    );
    await client.connect(transport);
    const toolsResult = await client.listTools();
    console.log(`[OK] 正常连接成功，tools/list 返回 ${toolsResult.tools.length} 个工具`);

    // 测试 5：web_search 已暴露 P1 新增查询参数
    console.log("[测试 5] web_search 输入 schema 包含新增查询参数...");
    const searchTool = toolsResult.tools.find((tool) => tool.name === "web_search");
    if (!searchTool) {
      throw new Error("未找到 web_search 工具");
    }
    const schemaProps = Object.keys(
      (searchTool.inputSchema as { properties?: Record<string, unknown> }).properties ?? {},
    );
    for (const key of [
      "include_domains_mode",
      "language",
      "filter_by_language",
      "max_age_hours",
      "include_published_date",
      "filter_by_published_date",
    ]) {
      if (!schemaProps.includes(key)) {
        throw new Error(`web_search 输入 schema 缺少 ${key}`);
      }
    }
    console.log("[OK] web_search 已暴露 6 个新增查询参数");

    // 测试 6：缺少前置参数时直接返回错误（不发起 Tavily 请求、不消耗额度）
    console.log("[测试 6] 缺少前置参数时直接报错...");
    const invalidCalls: Array<{ args: Record<string, unknown>; expected: string }> = [
      {
        args: { query: "test", include_domains_mode: "prefer" },
        expected: "include_domains_mode 需要同时提供 include_domains",
      },
      {
        args: { query: "test", filter_by_language: true },
        expected: "filter_by_language 需要同时提供 language",
      },
    ];
    for (const item of invalidCalls) {
      const result = await client.callTool({ name: "web_search", arguments: item.args });
      const text = result.content
        .filter((c) => c.type === "text")
        .map((c) => (c as { text: string }).text)
        .join("\n");
      if (!result.isError || !text.includes(item.expected)) {
        throw new Error(`期望直接报错「${item.expected}」，实际 isError=${String(result.isError)} text=${text}`);
      }
    }
    console.log("[OK] 前置校验生效，未发起 Tavily 请求");

    // 测试 7：Extract / Crawl / Research 已暴露本轮新增参数
    console.log("[测试 7] Extract/Crawl/Research 新增参数已暴露...");
    const extractTool = toolsResult.tools.find((tool) => tool.name === "web_extract");
    const crawlTool = toolsResult.tools.find((tool) => tool.name === "web_crawl");
    const researchTool = toolsResult.tools.find((tool) => tool.name === "research_create");
    if (!extractTool || !crawlTool || !researchTool) {
      throw new Error("未找到 web_extract / web_crawl / research_create 工具");
    }
    const toolProps = (tool: typeof extractTool): string[] =>
      Object.keys(
        (tool.inputSchema as { properties?: Record<string, unknown> }).properties ?? {},
      );
    if (!toolProps(extractTool).includes("include_published_date")) {
      throw new Error("web_extract 输入 schema 缺少 include_published_date");
    }
    if (!toolProps(crawlTool).includes("chunks_per_source")) {
      throw new Error("web_crawl 输入 schema 缺少 chunks_per_source");
    }
    if (
      !toolProps(researchTool).includes("files") ||
      !toolProps(researchTool).includes("output_schema")
    ) {
      throw new Error("research_create 输入 schema 缺少 files 或 output_schema");
    }
    console.log("[OK] 三个工具的新增参数均已暴露");

    // 测试 8：Crawl / Research 新增参数的前置校验（不发起 Tavily 请求）
    console.log("[测试 8] 新参数前置校验生效...");
    const crawlInvalid = await client.callTool({
      name: "web_crawl",
      arguments: { url: "https://example.com", chunks_per_source: 2 },
    });
    const crawlInvalidText = crawlInvalid.content
      .filter((c) => c.type === "text")
      .map((c) => (c as { text: string }).text)
      .join("\n");
    if (
      !crawlInvalid.isError ||
      !crawlInvalidText.includes("chunks_per_source 需要同时提供 instructions")
    ) {
      throw new Error(
        `期望 chunks_per_source 缺 instructions 时直接报错，实际 isError=${String(crawlInvalid.isError)} text=${crawlInvalidText}`,
      );
    }
    const researchInvalid = await client.callTool({
      name: "research_create",
      arguments: {
        input: "test",
        files: [{ name: "payload.exe", data: "aGVsbG8=" }],
      },
    });
    const researchInvalidText = researchInvalid.content
      .filter((c) => c.type === "text")
      .map((c) => (c as { text: string }).text)
      .join("\n");
    if (
      !researchInvalid.isError ||
      !researchInvalidText.includes("仅支持 .txt / .md / .json")
    ) {
      throw new Error(
        `期望不支持的附件扩展名直接报错，实际 isError=${String(researchInvalid.isError)} text=${researchInvalidText}`,
      );
    }
    console.log("[OK] 前置校验生效，未发起 Tavily 请求");

    console.log("[通过] 边界行为测试全部通过");
  } catch (error) {
    console.error("[FAIL]", error);
    process.exitCode = 1;
  } finally {
    if (client) {
      await client.close().catch(() => {
        /* 忽略 */
      });
    }
    await stopServerProcess(serverProcess);
    await delay(500);
  }
}

void main();
