import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import process from "node:process";

function getText(result: any): string {
  const content = result?.content;
  if (Array.isArray(content) && content.length > 0) {
    const firstItem = content[0];
    return firstItem?.type === "text" && typeof firstItem.text === "string" ? firstItem.text : "";
  }
  return "";
}

async function main() {
  const transport = new StdioClientTransport({
    command: "npx",
    args: ["tsx", "src/index.ts"],
    cwd: process.cwd(),
    stderr: "overlapped",
    env: {
      CT_GRAPHQL_ENDPOINT: process.env.CT_GRAPHQL_ENDPOINT || "https://api.coursetable.com/ferry/v1/graphql",
      USE_MOCK_DATA: process.env.USE_MOCK_DATA || "false", // Use real data by default
      CT_AUTH_COOKIE: process.env.CT_AUTH_COOKIE || "",
      CT_AUTH_TOKEN: process.env.CT_AUTH_TOKEN || "",
    },
  });

  const client = new Client({ name: "verify-fetch", version: "0.1.0" });
  await client.connect(transport, { timeout: 20000 });

  const tools = await client.listTools();
  console.log("Registered tools:", tools.tools.map((t) => t.name));

  const seasonsRes = await client.callTool({ name: "list_seasons" });
  const seasonsJson = getText(seasonsRes) || "{}";
  let seasons = [] as string[];
  try { seasons = JSON.parse(seasonsJson).seasons as string[]; } catch {}
  const fallbackSeasons = ["202503", "202502", "202501", "202403", "202402", "202401"];
  if (!Array.isArray(seasons) || seasons.length === 0) {
    seasons = fallbackSeasons;
    console.log("list_seasons returned none; using fallbacks:", seasons);
  } else {
    console.log("Seasons (first 5):", seasons.slice(0, 5));
  }

  const season = seasons[0];
  const searchRes = await client.callTool({
    name: "search_courses",
    arguments: { season, limit: 5 },
  });
  const searchJson = getText(searchRes) || "{}";
  const searchData = JSON.parse(searchJson) as { courses: any[] };
  console.log(`Found ${searchData.courses?.length ?? 0} courses in ${season}`);
  for (const c of searchData.courses ?? []) {
    console.log("-", c.id, c.title, "| instructors:", c.instructors?.join(", "));
  }

  if (searchData.courses && searchData.courses.length > 0) {
    const first = searchData.courses[0];
    const firstCrn = first.listings?.[0]?.crn;
    if (firstCrn) {
      const getRes = await client.callTool({ 
        name: "get_course_by_crn", 
        arguments: { crn: firstCrn, season: season } 
      });
      const getJson = getText(getRes) || "{}";
      const getData = JSON.parse(getJson);
      console.log("get_course_by_crn sample title:", getData.course?.title);
    }
  }

  await client.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});


