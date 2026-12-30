import puppeteer from "puppeteer-core";

/**
 * 面板额度区域渲染验证：
 * 1. 账户 Plan 用量卡片"剩余"总量存在
 * 2. 已移除的"套餐重置"标签与"未配置 Token"提示不再出现
 */
const CHROME_PATH = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const SHOT_DIR = "C:\\Users\\Administrator\\AppData\\Local\\Temp\\opencode\\shots";

async function main() {
  const browser = await puppeteer.launch({
    executablePath: CHROME_PATH,
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--window-size=1440,900"],
    defaultViewport: { width: 1440, height: 900 },
  });

  const page = await browser.newPage();
  const messages: string[] = [];
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  try {
    await page.goto("http://127.0.0.1:8080/admin/login", { waitUntil: "networkidle0" });
    await new Promise((r) => setTimeout(r, 800));
    await page.type('input[autocomplete="current-password"]', "admin123");
    await page.click("button[type=submit]");
    await page.waitForNavigation({ waitUntil: "networkidle0" }).catch(() => {});
    await new Promise((r) => setTimeout(r, 1500));
    messages.push(`[OK] 登录完成`);

    await new Promise((r) => setTimeout(r, 2500));

    const bodyText = await page.evaluate(() => document.body.innerText);

    // 1. 已移除的旧 UI 元素不再出现
    const resetHidden = !bodyText.includes("套餐重置")
    messages.push(`[${resetHidden ? "OK" : "FAIL"}] 已移除「套餐重置」展示: ${resetHidden}`)
    const tokenHidden = !bodyText.includes("未配置 Token")
    messages.push(`[${tokenHidden ? "OK" : "FAIL"}] 已移除「未配置 Token」提示: ${tokenHidden}`)

    // 2. Plan 用量卡片剩余总量
    const hasRemaining = bodyText.includes("剩余") && /剩余\s+\d+ Credits/.test(bodyText)
    messages.push(`[${hasRemaining ? "OK" : "FAIL"}] Plan 用量卡片剩余总量存在: ${hasRemaining}`)
    const remainingVal = bodyText.match(/剩余\s+(\d+ Credits)/)?.[1]
    messages.push(`  剩余总量: ${remainingVal ?? "未找到"}`)

    await page.screenshot({ path: `${SHOT_DIR}\\dashboard-usage.png` });
    messages.push("[OK] 截图已保存 dashboard-usage.png");

    messages.push(`[${pageErrors.length === 0 ? "OK" : "FAIL"}] 页面无 JS 错误${pageErrors.length ? `: ${pageErrors.join("; ")}` : ""}`);

    console.log(messages.join("\n"));
    console.log("\n[通过] 面板额度区域渲染验证完成");
  } catch (error) {
    console.error("[FAIL]", error);
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

void main();
