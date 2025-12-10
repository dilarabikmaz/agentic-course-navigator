// optimizer-mcp.ts (ESM)
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { spawn } from "node:child_process";
import { z } from "zod";
import { fileURLToPath } from "url";
import { dirname, join } from "path";

const mcp = new McpServer({ name: "optimizer-mcp", version: "0.1.0" });

// define input schema with Zod
const OptimizeInput = z.object({
  solverTimeLimitSec: z.number().optional(),
  maxSchedules: z.number().optional(),
  courses: z.array(z.any()),
  hard: z.object({
    min_credits: z.number(),
    max_credits: z.number(),
    target_count: z.number().optional(),
    blocked: z.array(z.any()).optional(),
    department_constraints: z
      .array(
        z.object({
          departments: z.array(z.string()),
          min_courses: z.number().optional(),
          max_courses: z.number().optional()
        })
      )
      .optional()
  })
});

type OptimizeInputType = z.infer<typeof OptimizeInput>;

mcp.registerTool(
  "optimize_schedule",
  {
    description: "Run OR-Tools optimizer. Input: normalized courses + constraints. Params: solverTimeLimitSec (number), maxSchedules (number), courses (array), hard (object: min_credits, max_credits, blocked[], target_count).",
    inputSchema: OptimizeInput.shape,
  },
  async (raw: any) => {
    console.error("=== DEBUG START ===");
    console.error("raw:", JSON.stringify(raw, null, 2).slice(0, 1000));
    console.error("=== DEBUG END ===");

    // parse and validate input
    let args: OptimizeInputType;
    try {
      // handle stringified fields (Claude sometimes sends them as strings)
      const parsed = { ...raw };
      if (typeof raw.courses === "string") {
        parsed.courses = JSON.parse(raw.courses);
      }
      if (typeof raw.hard === "string") {
        parsed.hard = JSON.parse(raw.hard);
      }
      if (typeof raw.maxSchedules === "string") {
        parsed.maxSchedules = Number(raw.maxSchedules);
      }
      if (typeof raw.solverTimeLimitSec === "string") {
        parsed.solverTimeLimitSec = Number(raw.solverTimeLimitSec);
      }
      
      args = OptimizeInput.parse(parsed);
    } catch (e: any) {
      return { 
        content: [{ type: "text", text: `Validation error: ${e.message}` }] 
      } as any;
    }

    // normalize optional fields
    const normalized = {
      ...args,
      hard: {
        ...args.hard,
        blocked: args.hard.blocked ?? [],
        department_constraints: args.hard.department_constraints ?? []
      }
    };

    // bridge to Python

    const __filename = fileURLToPath(import.meta.url);
    const __dirname = dirname(__filename);
    const optimizerPath = join(__dirname, "optimizer.py");

    const p = spawn("python3", [optimizerPath], { stdio: ["pipe", "pipe", "pipe"] });

    p.stdin.write(JSON.stringify(normalized));
    p.stdin.end();

    const chunks: Buffer[] = [];
    const errs: Buffer[] = [];
    p.stdout.on("data", c => chunks.push(c));
    p.stderr.on("data", e => errs.push(e));

    const code: number = await new Promise(res => p.on("close", res));
    if (code !== 0) {
      return { 
        content: [{ type: "text", text: `optimizer.py failed:\n${Buffer.concat(errs).toString().slice(0, 1500)}` }] 
      } as any;
    }

    const out = Buffer.concat(chunks).toString();
    let result: any;
    try {
      result = JSON.parse(out);
    } catch {
      return { 
        content: [{ type: "text", text: `Optimizer returned invalid JSON:\n${out}` }] 
      } as any;
    }

    if (!result?.schedules?.length) {
      return { 
        content: [{ type: "text", text: `No feasible schedules found. Status: ${result?.status ?? "UNKNOWN"}` }] 
      } as any;
    }

    // pretty summary
    const formatted = result.schedules.map((schedule: any, i: number) => {
      const courses = schedule.sections.map((crn: number) => {
        const course = args.courses.find((c: any) => c.listings?.some((l: any) => l.crn === crn));
        const listing = course?.listings?.find((l: any) => l.crn === crn);
        return { 
          crn, 
          title: course?.title ?? "Unknown Course", 
          code: listing?.code ?? "Unknown", 
          section: listing?.section ?? "Unknown" 
        };
      });
      return { 
        scheduleNumber: i + 1, 
        totalCredits: schedule.credits, 
        courses, 
        weeklySchedule: schedule.byDay 
      };
    });

    const text = `# Course Schedule Optimization Results
**Status:** ${result.status}
**Schedules Found:** ${result.found}

${formatted.map((s: any) => `## Schedule ${s.scheduleNumber} (${s.totalCredits} credits)

**Courses:**
${s.courses.map((c: any) => `- ${c.code} ${c.section}: ${c.title} (CRN: ${c.crn})`).join("\n")}

**Weekly Schedule:**
${Object.entries(s.weeklySchedule)
  .filter(([, cls]: any) => Array.isArray(cls) && cls.length > 0)
  .map(([day, cls]: any) => `**${day}:** ${cls.map((c: any) => `${c.title} (${c.start}-${c.end})`).join(", ")}`)
  .join("\n")}
`).join("\n---\n\n")}`;

    return { 
      content: [{ type: "text", text }] 
    } as any;
  }
);

const transport = new StdioServerTransport();
await mcp.connect(transport);