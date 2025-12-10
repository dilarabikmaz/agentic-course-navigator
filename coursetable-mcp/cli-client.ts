#!/usr/bin/env npx tsx
/*
Simple CLI client for CourseTable MCP Server
Usage: npx tsx cli-client.ts [command] [args]
*/
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

function getText(result: any): string {
  const content = result?.content;
  if (Array.isArray(content) && content.length > 0) {
    const firstItem = content[0];
    return firstItem?.type === "text" && typeof firstItem.text === "string" ? firstItem.text : "";
  }
  return "";
}

async function main() {
  const args = process.argv.slice(2);
  const command = args[0];

  const transport = new StdioClientTransport({
    command: "npx",
    args: ["tsx", "src/index.ts"],
    cwd: process.cwd(),
    stderr: "overlapped",
    env: {
      CT_GRAPHQL_ENDPOINT: process.env.CT_GRAPHQL_ENDPOINT || "https://api.coursetable.com/ferry/v1/graphql",
      USE_MOCK_DATA: process.env.USE_MOCK_DATA || "false",
      CT_AUTH_COOKIE: process.env.CT_AUTH_COOKIE || "",
      CT_AUTH_TOKEN: process.env.CT_AUTH_TOKEN || "",
    },
  });

  const client = new Client({ name: "cli-client", version: "0.1.0" });
  await client.connect(transport, { timeout: 20000 });

  try {
    switch (command) {
      case 'health':
        const healthRes = await client.callTool({ name: "ct_health" });
        console.log("Health check:", getText(healthRes));
        break;

      case 'seasons':
        const seasonsRes = await client.callTool({ name: "list_seasons" });
        const seasonsData = JSON.parse(getText(seasonsRes));
        console.log("Available seasons:", seasonsData.seasons);
        break;

      case 'search':
        const season = args[1] || '202503';
        const deptPrefix = args[2];
        const limit = args[3] ? parseInt(args[3]) : 10;
        
        const searchRes = await client.callTool({
          name: "search_courses",
          arguments: { season, deptPrefix, limit },
        });
        
        const searchData = JSON.parse(getText(searchRes));
        console.log(`Found ${searchData.courses?.length || 0} courses in ${season}:`);
        searchData.courses?.forEach((course: any, index: number) => {
          const listing = course.listings?.[0];
          console.log(`${index + 1}. ${course.title} (${listing?.code || 'N/A'})`);
        });
        break;

      case 'course':
        const crn = args[1];
        const courseSeason = args[2] || '202503';
        
        if (!crn) {
          console.log("Usage: npx tsx cli-client.ts course <crn> [season]");
          process.exit(1);
        }
        
        const courseRes = await client.callTool({
          name: "get_course_by_crn",
          arguments: { crn: parseInt(crn), season: courseSeason },
        });
        
        const courseData = JSON.parse(getText(courseRes));
        if (courseData.course) {
          console.log("Course details:", JSON.stringify(courseData.course, null, 2));
        } else {
          console.log("Course not found");
        }
        break;

      default:
        console.log(`
🎓 CourseTable CLI Client

Usage:
  npx tsx cli-client.ts health                    - Test connection
  npx tsx cli-client.ts seasons                   - List available semesters
  npx tsx cli-client.ts search [season] [dept] [limit] - Search courses
  npx tsx cli-client.ts course <crn> [season]     - Get course by CRN

Examples:
  npx tsx cli-client.ts search 202503 CPSC% 5    - Find 5 CS courses in Fall 2025
  npx tsx cli-client.ts course 21180 202503       - Get course details for CRN 21180
        `);
    }
  } catch (error) {
    console.error("Error:", error.message);
  } finally {
    await client.close();
  }
}

main().catch(console.error);



